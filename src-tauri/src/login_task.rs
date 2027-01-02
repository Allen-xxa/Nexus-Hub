use std::{
    io,
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    ptr::null_mut,
};
use windows::{
    Win32::{
        Foundation::VARIANT_BOOL,
        System::{
            Com::{
                CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
                CoUninitialize,
            },
            TaskScheduler::{
                IExecAction, ILogonTrigger, IRegisteredTask, ITaskFolder, ITaskService,
                TASK_ACTION_EXEC, TASK_CREATE_OR_UPDATE, TASK_INSTANCES_IGNORE_NEW,
                TASK_LOGON_INTERACTIVE_TOKEN, TASK_RUNLEVEL_LUA, TASK_TRIGGER_LOGON, TaskScheduler,
            },
            Variant::VARIANT,
        },
    },
    core::{BSTR, Interface},
};
use windows_sys::Win32::{
    Foundation::{ERROR_FILE_NOT_FOUND, LocalFree},
    Security::{
        Authorization::ConvertSidToStringSidW, GetTokenInformation, TOKEN_QUERY, TOKEN_USER,
        TokenUser,
    },
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};

pub const LOGIN_FLAG: &str = "--login-startup";
pub const SCHEDULER_FLAG: &str = "--task-scheduler";
const ARGUMENTS: &str = "--login-startup --task-scheduler";
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn current_user_sid() -> io::Result<String> {
    // Aligned space for TOKEN_USER and the maximum Windows SID (68 bytes).
    let mut buffer = [0usize; 32];
    let mut size = 0;
    let mut text = null_mut();
    unsafe {
        let mut raw = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw) == 0 {
            return Err(io::Error::last_os_error());
        }
        let token = OwnedHandle::from_raw_handle(raw);
        if GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            buffer.as_mut_ptr().cast(),
            size_of_val(&buffer) as u32,
            &mut size,
        ) == 0
            || ConvertSidToStringSidW((*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid, &mut text)
                == 0
        {
            return Err(io::Error::last_os_error());
        }
        let sid = windows::core::PCWSTR(text).to_string();
        LocalFree(text.cast());
        sid.map_err(io::Error::other)
    }
}

struct Com;
impl Drop for Com {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn with_task<T>(
    f: impl FnOnce(&ITaskFolder, &BSTR, &ITaskService, &BSTR) -> Result<T>,
) -> Result<T> {
    let sid = current_user_sid()?;
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
        let _com = Com;
        let service: ITaskService = CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER)?;
        let empty = VARIANT::default();
        service.Connect(&empty, &empty, &empty, &empty)?;
        let folder = service.GetFolder(&BSTR::from("\\"))?;
        f(
            &folder,
            &BSTR::from(format!("NexusHub-Logon-{sid}")),
            &service,
            &BSTR::from(sid),
        )
    }
}

fn task_for(folder: &ITaskFolder, name: &BSTR, exe: &Path) -> Result<Option<IRegisteredTask>> {
    unsafe {
        let task = match folder.GetTask(name) {
            Ok(task) => task,
            Err(e) if e.code() == windows::core::HRESULT::from_win32(ERROR_FILE_NOT_FOUND) => {
                return Ok(None);
            }
            Err(e) => return Err(e.into()),
        };
        let actions = task.Definition()?.Actions()?;
        let mut count = 0;
        actions.Count(&mut count)?;
        if count != 1 {
            return Ok(None);
        }
        let Ok(action) = actions.get_Item(1)?.cast::<IExecAction>() else {
            return Ok(None);
        };
        let mut path = BSTR::new();
        let mut arguments = BSTR::new();
        action.Path(&mut path)?;
        action.Arguments(&mut arguments)?;
        Ok(
            (path.iter().copied().eq(exe.as_os_str().encode_wide()) && arguments == ARGUMENTS)
                .then_some(task),
        )
    }
}

fn register(
    folder: &ITaskFolder,
    name: &BSTR,
    service: &ITaskService,
    user: &BSTR,
    exe: &Path,
) -> Result<()> {
    let path: Vec<u16> = exe.as_os_str().encode_wide().collect();
    if path.contains(&(b'%' as u16)) {
        return Err("应用路径含有任务计划程序会展开的百分号。".into());
    }
    unsafe {
        let definition = service.NewTask(0)?;
        let principal = definition.Principal()?;
        principal.SetUserId(user)?;
        principal.SetLogonType(TASK_LOGON_INTERACTIVE_TOKEN)?;
        principal.SetRunLevel(TASK_RUNLEVEL_LUA)?;
        let trigger: ILogonTrigger = definition.Triggers()?.Create(TASK_TRIGGER_LOGON)?.cast()?;
        trigger.SetUserId(user)?;
        let settings = definition.Settings()?;
        settings.SetExecutionTimeLimit(&BSTR::from("PT0S"))?;
        settings.SetDisallowStartIfOnBatteries(VARIANT_BOOL(0))?;
        settings.SetStopIfGoingOnBatteries(VARIANT_BOOL(0))?;
        settings.SetMultipleInstances(TASK_INSTANCES_IGNORE_NEW)?;
        let action: IExecAction = definition.Actions()?.Create(TASK_ACTION_EXEC)?.cast()?;
        action.SetPath(&BSTR::from_wide(&path))?;
        action.SetArguments(&BSTR::from(ARGUMENTS))?;
        let empty = VARIANT::default();
        folder.RegisterTaskDefinition(
            name,
            &definition,
            TASK_CREATE_OR_UPDATE.0,
            &empty,
            &empty,
            TASK_LOGON_INTERACTIVE_TOKEN,
            &empty,
        )?;
        Ok(())
    }
}

pub fn enabled(exe: &Path) -> Result<bool> {
    with_task(|folder, name, _, _| {
        Ok(match task_for(folder, name, exe)? {
            Some(task) => unsafe { task.Enabled()? }.0 != 0,
            None => false,
        })
    })
}

pub fn set_enabled(exe: &Path, enabled: bool) -> Result<()> {
    with_task(|folder, name, service, user| {
        if enabled {
            register(folder, name, service, user, exe)?;
        } else if task_for(folder, name, exe)?.is_some() {
            // Deleting the task definition does not stop the running workbench.
            unsafe {
                folder.DeleteTask(name, 0)?;
            }
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "registers a temporary Windows scheduled task"]
    fn scheduler_registers_and_matches_only_the_configured_exe() {
        with_task(|folder, name, service, user| {
            let name = BSTR::from(format!("{name}-Test-{}", std::process::id()));
            let exe = std::env::current_exe()?;
            assert!(task_for(folder, &name, &exe)?.is_none());
            register(folder, &name, service, user, &exe)?;
            let checked = (|| -> Result<()> {
                let task = task_for(folder, &name, &exe)?.ok_or("registered EXE did not match")?;
                unsafe {
                    assert_ne!(task.Enabled()?.0, 0);
                }
                assert!(task_for(folder, &name, &exe.with_file_name("another.exe"))?.is_none());
                Ok(())
            })();
            unsafe {
                folder.DeleteTask(&name, 0)?;
            }
            checked
        })
        .unwrap();
    }
}
