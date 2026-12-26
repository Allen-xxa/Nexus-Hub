//! Local, least-privilege fallback when the launcher's job forbids breakaway.
use crate::{desktop, startup_log};
use std::{
    env,
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::{self, BufRead, BufReader, Read, Write},
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::OpenOptionsExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{self, Child, Command, Stdio},
    ptr::null_mut,
    thread,
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::VARIANT_BOOL,
        System::{
            Com::{
                CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateGuid, CoCreateInstance,
                CoInitializeEx, CoUninitialize,
            },
            TaskScheduler::{
                IExecAction, ITaskService, TASK_ACTION_EXEC, TASK_CREATE,
                TASK_LOGON_INTERACTIVE_TOKEN, TASK_RUN_USE_SESSION_ID, TASK_RUNLEVEL_LUA,
                TaskScheduler,
            },
            Variant::VARIANT,
        },
    },
    core::{BSTR, Interface},
};
use windows_sys::Win32::{
    Foundation::{
        ERROR_ACCESS_DENIED, ERROR_PIPE_CONNECTED, ERROR_PIPE_LISTENING, HANDLE,
        INVALID_HANDLE_VALUE, LocalFree, WAIT_OBJECT_0,
    },
    Security::{
        Authorization::ConvertStringSecurityDescriptorToSecurityDescriptorW, SECURITY_ATTRIBUTES,
    },
    Storage::FileSystem::{
        FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX, SECURITY_IDENTIFICATION,
        SECURITY_SQOS_PRESENT,
    },
    System::{
        JobObjects::IsProcessInJob,
        Pipes::{
            ConnectNamedPipe, CreateNamedPipeW, GetNamedPipeClientProcessId,
            GetNamedPipeServerProcessId, PIPE_NOWAIT, PIPE_REJECT_REMOTE_CLIENTS, PeekNamedPipe,
        },
        RemoteDesktop::ProcessIdToSessionId,
        Threading::{
            CREATE_BREAKAWAY_FROM_JOB, DETACHED_PROCESS, GetCurrentProcess, GetExitCodeProcess,
            OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
            QueryFullProcessImageNameW, WaitForSingleObject,
        },
    },
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const START: &[u8] = b"1";
const READY_TIMEOUT: Duration = Duration::from_secs(10);

pub enum Watcher {
    Direct(Child),
    Scheduled { pipe: File, process: OwnedHandle },
}

impl Watcher {
    pub fn start(hwnd: usize, reset: bool) -> std::result::Result<(Self, String), String> {
        let exe = env::current_exe().map_err(|e| e.to_string())?;
        let session = startup_log::session_name();
        let pid = process::id();
        let mut command = Command::new(&exe);
        command.args([
            "--restore-desktop-icons",
            &pid.to_string(),
            &hwnd.to_string(),
        ]);
        if reset {
            command.arg("--reset");
        }
        command.env_remove(startup_log::SESSION_ENV);
        if let Some(session) = session {
            command.env(startup_log::SESSION_ENV, session);
        }
        match command
            // Closing the launcher must not kill the process responsible for restoring icons.
            .creation_flags(DETACHED_PROCESS | CREATE_BREAKAWAY_FROM_JOB)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
        {
            Ok(mut child) => {
                let mut line = String::new();
                let read =
                    BufReader::new(child.stdout.take().expect("piped stdout")).read_line(&mut line);
                if read.is_err() {
                    line.clear();
                }
                Ok((Self::Direct(child), line))
            }
            Err(error) => {
                let mut in_job = 0;
                let parent_in_job =
                    if unsafe { IsProcessInJob(GetCurrentProcess(), null_mut(), &mut in_job) } == 0
                    {
                        Err(io::Error::last_os_error())
                    } else {
                        Ok(in_job != 0)
                    };
                let os_error = error.raw_os_error();
                startup_log::record(
                    "takeover.spawn.error",
                    format_args!(
                        "os_error={os_error:?} parent_in_job={parent_in_job:?} reset={reset}"
                    ),
                );
                if use_scheduler(os_error, parent_in_job.ok()) {
                    startup_log::record("takeover.scheduler", "starting a separate recovery task");
                    return Self::scheduled(
                        &exe,
                        pid,
                        hwnd,
                        reset,
                        session.and_then(|s| s.to_str()).unwrap_or("-"),
                    )
                    .map_err(|error| {
                        startup_log::record("takeover.scheduler.error", &error);
                        format!("无法通过备用方式启动图标恢复进程，原生图标保持不变：{error}")
                    });
                }
                Err(format!(
                    "无法独立启动图标恢复进程，原生图标保持不变：{error}"
                ))
            }
        }
    }

    fn scheduled(
        exe: &Path,
        pid: u32,
        hwnd: usize,
        reset: bool,
        log_session: &str,
    ) -> Result<(Self, String)> {
        let token = format!("{:032x}", unsafe { CoCreateGuid()? }.to_u128());
        let mut pipe = create_pipe(&token)?;
        let client = launch_task(
            exe,
            &token,
            &format!(
                "--scheduled-desktop-recovery {pid} {hwnd} {} {token} {log_session}",
                u8::from(reset)
            ),
            || {
                connect(&pipe)?;
                let mut client_pid = 0;
                checked(unsafe {
                    GetNamedPipeClientProcessId(pipe.as_raw_handle(), &mut client_pid)
                })?;
                same_executable(client_pid, exe)
            },
        )?;
        // No desktop changes are permitted until the client is checked and the task is deleted.
        pipe.write_all(START)?;
        let line = read_status(&mut pipe).unwrap_or_else(|error| {
            startup_log::record("takeover.scheduler.error", error);
            String::new()
        });
        Ok((
            Self::Scheduled {
                pipe,
                process: client,
            },
            line,
        ))
    }

    pub fn restore(self) -> bool {
        match self {
            Self::Direct(mut child) => {
                drop(child.stdin.take());
                child.wait().is_ok_and(|status| status.success())
            }
            Self::Scheduled { pipe, process } => {
                drop(pipe);
                let handle = process.as_raw_handle();
                let mut code = 1;
                unsafe {
                    WaitForSingleObject(handle, READY_TIMEOUT.as_millis() as u32) == WAIT_OBJECT_0
                        && GetExitCodeProcess(handle, &mut code) != 0
                        && code == 0
                }
            }
        }
    }
}

fn use_scheduler(error: Option<i32>, in_job: Option<bool>) -> bool {
    error == Some(ERROR_ACCESS_DENIED as i32) && in_job == Some(true)
}

struct Com;
impl Drop for Com {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn launch_task<T>(
    exe: &Path,
    token: &str,
    args: &str,
    connect_client: impl FnOnce() -> Result<T>,
) -> Result<T> {
    let path: Vec<u16> = exe.as_os_str().encode_wide().collect();
    if path.contains(&(b'%' as u16)) {
        return Err("应用路径含有任务计划程序会展开的百分号。".into());
    }
    let mut session = 0;
    checked(unsafe { ProcessIdToSessionId(process::id(), &mut session) })?;
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
    }
    let _com = Com;
    let name = BSTR::from(format!("NexusHub-Recovery-{token}"));
    let empty = VARIANT::default();
    unsafe {
        let service: ITaskService = CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER)?;
        service.Connect(&empty, &empty, &empty, &empty)?;
        let folder = service.GetFolder(&BSTR::from("\\"))?;
        let definition = service.NewTask(0)?;
        let principal = definition.Principal()?;
        principal.SetUserId(&BSTR::from(format!(
            "{}\\{}",
            service.ConnectedDomain()?,
            service.ConnectedUser()?
        )))?;
        principal.SetLogonType(TASK_LOGON_INTERACTIVE_TOKEN)?;
        principal.SetRunLevel(TASK_RUNLEVEL_LUA)?;
        let settings = definition.Settings()?;
        settings.SetExecutionTimeLimit(&BSTR::from("PT0S"))?;
        settings.SetDisallowStartIfOnBatteries(VARIANT_BOOL(0))?;
        settings.SetStopIfGoingOnBatteries(VARIANT_BOOL(0))?;
        let action: IExecAction = definition.Actions()?.Create(TASK_ACTION_EXEC)?.cast()?;
        action.SetPath(&BSTR::from_wide(&path))?;
        action.SetArguments(&BSTR::from(args))?;
        // No triggers: even an interrupted registration cannot start this task later on its own.
        let task = folder.RegisterTaskDefinition(
            &name,
            &definition,
            TASK_CREATE.0,
            &empty,
            &empty,
            TASK_LOGON_INTERACTIVE_TOKEN,
            &empty,
        )?;
        let result = (|| {
            task.RunEx(
                &empty,
                TASK_RUN_USE_SESSION_ID.0,
                session as i32,
                &BSTR::new(),
            )?;
            connect_client()
        })();
        // Removing a definition does not stop its running instance.
        let deleted = folder.DeleteTask(&name, 0);
        if let Err(error) = &deleted {
            startup_log::record("takeover.scheduler.cleanup.error", error);
        }
        let client = result?;
        deleted?;
        Ok(client)
    }
}

fn pipe_name(token: &str) -> String {
    format!(r"\\.\pipe\NexusHub-Recovery-{token}")
}

fn create_pipe(token: &str) -> io::Result<File> {
    let name: Vec<u16> = pipe_name(token).encode_utf16().chain([0]).collect();
    let mut descriptor = null_mut();
    // Only the owner and SYSTEM may open the local control channel.
    checked(unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            windows_sys::w!("D:P(A;;GA;;;OW)(A;;GA;;;SY)"),
            1,
            &mut descriptor,
            null_mut(),
        )
    })?;
    let security = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor,
        bInheritHandle: 0,
    };
    let raw = unsafe {
        CreateNamedPipeW(
            name.as_ptr(),
            PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_NOWAIT | PIPE_REJECT_REMOTE_CLIENTS,
            1,
            1024,
            1024,
            0,
            &security,
        )
    };
    let result = if raw == INVALID_HANDLE_VALUE {
        Err(io::Error::last_os_error())
    } else {
        Ok(unsafe { File::from_raw_handle(raw) })
    };
    unsafe { LocalFree(descriptor) };
    result
}

fn connect(pipe: &File) -> io::Result<()> {
    let deadline = Instant::now() + READY_TIMEOUT;
    loop {
        if unsafe { ConnectNamedPipe(pipe.as_raw_handle(), null_mut()) } != 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        match error.raw_os_error().map(|code| code as u32) {
            Some(ERROR_PIPE_CONNECTED) => return Ok(()),
            Some(ERROR_PIPE_LISTENING) => poll_until(deadline)?,
            _ => return Err(error),
        }
    }
}

fn read_status(pipe: &mut File) -> io::Result<String> {
    let deadline = Instant::now() + READY_TIMEOUT;
    let mut status = Vec::new();
    loop {
        let mut available = 0;
        checked(unsafe {
            PeekNamedPipe(
                pipe.as_raw_handle(),
                null_mut(),
                0,
                null_mut(),
                &mut available,
                null_mut(),
            )
        })?;
        if available == 0 {
            poll_until(deadline)?;
            continue;
        }
        let mut buf = [0; 1024];
        let limit = buf.len().min(available as usize);
        let count = pipe.read(&mut buf[..limit])?;
        if count == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        status.extend_from_slice(&buf[..count]);
        if let Some(end) = status.iter().position(|&b| b == b'\n') {
            return String::from_utf8(status[..end].to_vec()).map_err(io::Error::other);
        }
        if status.len() >= 1024 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        poll_until(deadline)?;
    }
}

fn poll_until(deadline: Instant) -> io::Result<()> {
    if Instant::now() >= deadline {
        return Err(io::ErrorKind::TimedOut.into());
    }
    thread::sleep(Duration::from_millis(15));
    Ok(())
}

fn checked(ok: i32) -> io::Result<()> {
    if ok != 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

fn same_executable(pid: u32, exe: &Path) -> Result<OwnedHandle> {
    let raw: HANDLE = unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            0,
            pid,
        )
    };
    if raw.is_null() {
        return Err(io::Error::last_os_error().into());
    }
    let process = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut path = vec![0u16; 32768];
    let mut len = path.len() as u32;
    checked(unsafe {
        QueryFullProcessImageNameW(process.as_raw_handle(), 0, path.as_mut_ptr(), &mut len)
    })?;
    if fs::canonicalize(PathBuf::from(OsString::from_wide(&path[..len as usize])))?
        != fs::canonicalize(exe)?
    {
        return Err("恢复进程与工作台不是同一个程序。".into());
    }
    Ok(process)
}

pub fn scheduled_worker(pid: u32, hwnd: usize, reset: bool, token: &str) -> Result<i32> {
    if token.len() != 32 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(io::Error::from(io::ErrorKind::InvalidInput).into());
    }
    let pipe = OpenOptions::new()
        .read(true)
        .write(true)
        .security_qos_flags(SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION)
        .open(pipe_name(token))?;
    let mut server = 0;
    checked(unsafe { GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut server) })?;
    if pid != server {
        return Err("恢复通道不属于工作台进程。".into());
    }
    let _workbench = same_executable(server, &env::current_exe()?)?;
    let mut start = [0];
    (&pipe).read_exact(&mut start)?;
    if start != START {
        return Err(io::Error::from(io::ErrorKind::InvalidData).into());
    }
    startup_log::record("recovery", "started from scheduled task");
    Ok(desktop::watch(pid, hwnd, reset, &pipe, &pipe))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scheduler_is_only_used_for_access_denied_inside_a_job() {
        assert!(use_scheduler(Some(5), Some(true)));
        assert!(!use_scheduler(Some(5), Some(false)));
        assert!(!use_scheduler(Some(5), None));
        assert!(!use_scheduler(Some(2), Some(true)));
    }

    #[test]
    fn worker_rejects_an_unverified_start_before_accessing_the_desktop() {
        let token = format!("{:032x}", unsafe { CoCreateGuid().unwrap() }.to_u128());
        let mut pipe = create_pipe(&token).unwrap();
        let worker = thread::spawn(move || {
            let error = scheduled_worker(process::id(), 0, false, &token).unwrap_err();
            assert_eq!(
                error.downcast::<io::Error>().unwrap().kind(),
                io::ErrorKind::InvalidData
            );
        });
        connect(&pipe).unwrap();
        pipe.write_all(b"0").unwrap();
        worker.join().unwrap();
    }

    #[test]
    fn recovery_pipe_reports_readiness_and_detects_parent_close() {
        let token = format!("{:032x}", unsafe { CoCreateGuid().unwrap() }.to_u128());
        let mut pipe = create_pipe(&token).unwrap();
        let worker = thread::spawn(move || {
            let mut client = OpenOptions::new()
                .read(true)
                .write(true)
                .open(pipe_name(&token))
                .unwrap();
            let mut start = [0];
            client.read_exact(&mut start).unwrap();
            assert_eq!(start, START);
            client.write_all(b"ready\n").unwrap();
            assert_eq!(client.read(&mut start).unwrap(), 0);
        });
        connect(&pipe).unwrap();
        pipe.write_all(START).unwrap();
        assert_eq!(read_status(&mut pipe).unwrap(), "ready");
        drop(pipe);
        worker.join().unwrap();
    }
}
