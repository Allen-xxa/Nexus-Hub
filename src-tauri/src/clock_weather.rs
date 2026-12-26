use serde::Deserialize;
use std::{
    ffi::c_void,
    ptr::{null, null_mut},
};
use tauri::WebviewWindow;
use windows_sys::{Win32::Networking::WinHttp::*, w};

struct Handle(*mut c_void);
impl Handle {
    fn new(value: *mut c_void) -> Result<Self, String> {
        if value.is_null() {
            Err(network_error())
        } else {
            Ok(Self(value))
        }
    }
}
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            WinHttpCloseHandle(self.0);
        }
    }
}

fn network_error() -> String {
    if std::io::Error::last_os_error().raw_os_error() == Some(12002) {
        "请求超时，请检查网络后重试。".into()
    } else {
        "无法连接天气服务，请检查网络和 API Host。".into()
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn qweather_host(host: &str) -> bool {
    host.len() <= 253
        && host.strip_suffix(".qweatherapi.com").is_some_and(|prefix| {
            prefix.split('.').all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'-')
            })
        })
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum Query {
    Search { name: String },
    Daily { latitude: f64, longitude: f64 },
    Alerts { latitude: f64, longitude: f64 },
    Indices { latitude: f64, longitude: f64 },
}
#[derive(Deserialize)]
pub(crate) struct QWeather {
    host: String,
    key: String,
}

fn coordinates_valid(latitude: f64, longitude: f64) -> bool {
    (-90.0..=90.0).contains(&latitude) && (-180.0..=180.0).contains(&longitude)
}

fn request(query: Query, qweather: Option<QWeather>) -> Result<String, String> {
    if let Some(config) = &qweather {
        if !qweather_host(&config.host) {
            return Err("请输入和风控制台中的 qweatherapi.com 专属 API Host。".into());
        }
        if config.key.is_empty()
            || config.key.len() > 128
            || !config
                .key
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
        {
            return Err("请输入有效的和风天气 API Key。".into());
        }
    }
    let (open_host, path) = match query {
        Query::Search { name } if !name.trim().is_empty() && name.len() <= 192 => {
            let encoded: String = name.trim().bytes().map(|b| format!("%{b:02X}")).collect();
            if qweather.is_some() {
                (
                    "",
                    format!("/geo/v2/city/lookup?location={encoded}&range=cn&number=8"),
                )
            } else {
                (
                    "geocoding-api.open-meteo.com",
                    format!("/v1/search?name={encoded}&count=8&language=zh&countryCode=CN"),
                )
            }
        }
        Query::Daily {
            latitude,
            longitude,
        } if coordinates_valid(latitude, longitude) => {
            if qweather.is_some() {
                (
                    "",
                    format!(
                        "/weather/v1/daily/{latitude:.2}/{longitude:.2}?days=2&localTime=true&lang=zh"
                    ),
                )
            } else {
                (
                    "api.open-meteo.com",
                    format!(
                        "/v1/forecast?latitude={latitude}&longitude={longitude}&daily=weather_code,temperature_2m_min,temperature_2m_max&timezone=Asia%2FShanghai&forecast_days=2"
                    ),
                )
            }
        }
        Query::Alerts {
            latitude,
            longitude,
        } if qweather.is_some() && coordinates_valid(latitude, longitude) => (
            "",
            format!("/weatheralert/v1/current/{latitude:.2}/{longitude:.2}?lang=zh&localTime=true"),
        ),
        Query::Indices {
            latitude,
            longitude,
        } if qweather.is_some() && coordinates_valid(latitude, longitude) => (
            "",
            format!("/v7/indices/1d?type=1,3,5&location={longitude:.2},{latitude:.2}&lang=zh"),
        ),
        _ => return Err("地区参数无效。".into()),
    };
    let host = qweather.as_ref().map_or(open_host, |config| &config.host);
    let header = qweather
        .as_ref()
        .map(|config| wide(&format!("X-QW-Api-Key: {}", config.key)));
    unsafe {
        let session = Handle::new(WinHttpOpen(
            w!("Nexus Hub"),
            WINHTTP_ACCESS_TYPE_NO_PROXY,
            null(),
            null(),
            0,
        ))?;
        if WinHttpSetTimeouts(session.0, 3000, 5000, 5000, 5000) == 0 {
            return Err(network_error());
        }
        let connection = Handle::new(WinHttpConnect(session.0, wide(host).as_ptr(), 443, 0))?;
        let req = Handle::new(WinHttpOpenRequest(
            connection.0,
            w!("GET"),
            wide(&path).as_ptr(),
            null(),
            null(),
            null(),
            WINHTTP_FLAG_SECURE,
        ))?;
        for (option, flags) in [
            (WINHTTP_OPTION_DISABLE_FEATURE, WINHTTP_DISABLE_REDIRECTS),
            (
                WINHTTP_OPTION_DECOMPRESSION,
                WINHTTP_DECOMPRESSION_FLAG_GZIP,
            ),
        ] {
            if WinHttpSetOption(req.0, option, (&flags as *const u32).cast(), 4) == 0 {
                return Err(network_error());
            }
        }
        let (headers, len) = header.as_ref().map_or((null(), 0), |value| {
            (value.as_ptr(), value.len() as u32 - 1)
        });
        if WinHttpSendRequest(req.0, headers, len, null(), 0, 0, 0) == 0
            || WinHttpReceiveResponse(req.0, null_mut()) == 0
        {
            return Err(network_error());
        }
        let mut status = 0_u32;
        let mut size = 4;
        if WinHttpQueryHeaders(
            req.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            null(),
            (&mut status as *mut u32).cast(),
            &mut size,
            null_mut(),
        ) == 0
        {
            return Err(network_error());
        }
        match status {
            200 => (),
            401 | 403 if qweather.is_some() => {
                return Err("和风天气认证失败，请检查 API Host、API Key 和项目权限。".into());
            }
            429 => return Err("请求过多或额度已用完，请稍后重试。".into()),
            _ => return Err(format!("天气服务请求失败（HTTP {status}）。")),
        }
        let mut body = Vec::new();
        let mut chunk = [0_u8; 8192];
        loop {
            let mut count = 0;
            if WinHttpReadData(
                req.0,
                chunk.as_mut_ptr().cast(),
                chunk.len() as u32,
                &mut count,
            ) == 0
            {
                return Err(network_error());
            }
            if count == 0 {
                break;
            }
            if body.len() + count as usize > 256 * 1024 {
                return Err("天气数据超出大小限制。".into());
            }
            body.extend_from_slice(&chunk[..count as usize]);
        }
        String::from_utf8(body).map_err(|_| "天气服务返回了无法读取的数据。".into())
    }
}

#[tauri::command]
pub(crate) async fn clock_weather(
    window: WebviewWindow,
    query: Query,
    qweather: Option<QWeather>,
) -> Result<String, String> {
    if window.label() != "main" {
        return Err("不能在此窗口请求天气。".into());
    }
    tauri::async_runtime::spawn_blocking(move || request(query, qweather))
        .await
        .map_err(|_| "天气请求未完成。".to_string())?
}

#[tauri::command]
pub(crate) fn open_clock_weather_guide(guide: String) -> Result<(), String> {
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let url = match guide.as_str() {
        "console" => w!("https://console.qweather.com/"),
        "key" => w!("https://dev.qweather.com/docs/configuration/authentication/#api-key"),
        "host" => w!("https://dev.qweather.com/docs/configuration/api-host/"),
        "open-meteo" => w!("https://open-meteo.com/"),
        "qweather" => w!("https://developer.qweather.com/attribution.html"),
        _ => return Err("无效的天气帮助链接。".into()),
    };
    if unsafe { ShellExecuteW(null_mut(), w!("open"), url, null(), null(), SW_SHOWNORMAL) } as isize
        <= 32
    {
        return Err("无法打开浏览器。".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keys_can_only_be_sent_to_qweather_project_hosts() {
        assert!(qweather_host("example.xy.qweatherapi.com"));
        for bad in [
            "qweatherapi.com",
            "badqweatherapi.com",
            "example.qweatherapi.com.evil.com",
            "evil.com/x.qweatherapi.com",
            "evil.com@x.qweatherapi.com",
            "x:443.qweatherapi.com",
            ".qweatherapi.com",
        ] {
            assert!(!qweather_host(bad), "{bad}");
        }
    }
}
