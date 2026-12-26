use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use windows_sys::Win32::{Foundation::POINT, Graphics::Gdi::ClientToScreen};

const PREFIX: &str = "note-card-";

#[derive(serde::Deserialize)]
pub struct CardRect {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

fn card_label(id: &str) -> Result<String, String> {
    if id.len() != 36
        || !id.bytes().enumerate().all(|(i, byte)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
    {
        return Err("便笺卡片标识无效。".into());
    }
    Ok(format!("{PREFIX}{id}"))
}

#[tauri::command]
pub fn pinned_note_cards(window: WebviewWindow, app: AppHandle) -> Vec<String> {
    if window.label() != "main" {
        return Vec::new();
    }
    app.webview_windows()
        .keys()
        .filter_map(|label| label.strip_prefix(PREFIX).map(str::to_owned))
        .collect()
}

#[tauri::command]
pub async fn set_note_card_pin(
    window: WebviewWindow,
    app: AppHandle,
    id: String,
    rect: Option<CardRect>,
) -> Result<(), String> {
    let label = card_label(&id)?;
    let Some(rect) = rect else {
        if window.label() != "main" && window.label() != label {
            return Err("只能取消当前卡片的置顶。".into());
        }
        if let Some(card) = app.get_webview_window(&label) {
            card.destroy().map_err(|error| error.to_string())?;
        }
        return Ok(());
    };
    if window.label() != "main" || !super::is_desktop_child(&window) {
        return Err("只能从桌面工作台置顶便笺卡片。".into());
    }
    if app.get_webview_window(&label).is_some() {
        return Ok(());
    }
    let bounds = window.inner_size().map_err(|error| error.to_string())?;
    let scale = window.scale_factor().map_err(|error| error.to_string())?;
    if rect.width < 212
        || rect.height < 132
        || f64::from(rect.x) * scale >= f64::from(bounds.width)
        || f64::from(rect.y) * scale >= f64::from(bounds.height)
        || f64::from(rect.width) * scale > f64::from(bounds.width) + 1.0
        || f64::from(rect.height) * scale > f64::from(bounds.height) + 1.0
    {
        return Err("便笺卡片超出桌面工作区。".into());
    }
    let hwnd = window.hwnd().map_err(|error| error.to_string())?;
    let mut position = POINT {
        x: (f64::from(rect.x) * scale).round() as i32,
        y: (f64::from(rect.y) * scale).round() as i32,
    };
    if unsafe { ClientToScreen(hwnd.0, &mut position) } == 0 {
        return Err("无法定位桌面便笺。".into());
    }
    let card = WebviewWindowBuilder::new(&app, &label, WebviewUrl::default())
        .data_directory(app.state::<crate::portable::Store>().webview_dir.clone())
        .title("便笺 · 万象工作台")
        .inner_size(f64::from(rect.width), f64::from(rect.height))
        .min_inner_size(212.0, 132.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .disable_drag_drop_handler()
        .visible(false)
        .build()
        .map_err(|error| error.to_string())?;
    card.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            let _ = app.emit_to(
                tauri::EventTarget::webview_window("main"),
                "note-window-closed",
                &id,
            );
        }
    });
    if let Err(error) = card
        .set_position(PhysicalPosition::new(position.x, position.y))
        .and_then(|_| card.show())
    {
        let _ = card.destroy();
        return Err(error.to_string());
    }
    let _ = card.set_focus();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn floating_card_labels_are_independent_and_cannot_target_main() {
        assert!(card_label("main").is_err());
        let first = card_label("29fa18ca-1514-4d0b-ab48-4bf0adc96975").unwrap();
        let second = card_label("29fa18ca-1514-4d0b-ab48-4bf0adc96976").unwrap();
        assert_ne!(first, second);
        assert!(first.starts_with(PREFIX));
    }
}
