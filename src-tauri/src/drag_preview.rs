use base64::{Engine, engine::general_purpose::STANDARD};
use std::io::Cursor;
use windows::{
    Win32::{
        Foundation::{COLORREF, HWND, POINT, RECT, SIZE},
        Graphics::Gdi::{
            AC_SRC_ALPHA, AC_SRC_OVER, AlphaBlend, BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER,
            BLENDFUNCTION, CreateCompatibleDC, CreateDIBSection, CreateFontIndirectW,
            DIB_RGB_COLORS, DT_CENTER, DT_END_ELLIPSIS, DT_NOPREFIX, DT_SINGLELINE, DT_VCENTER,
            DeleteDC, DeleteObject, DrawTextW, GdiFlush, GetObjectW, GetTextExtentPoint32W, HDC,
            HGDIOBJ, LOGFONTW, SelectObject, SetBkMode, SetTextColor, TRANSPARENT,
        },
        System::Com::CoTaskMemFree,
        UI::{
            Shell::{IShellItem, IShellItemImageFactory, SIGDN_NORMALDISPLAY, SIIGBF_ICONONLY},
            WindowsAndMessaging::{
                CreateWindowExW, DestroyWindow, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOSIZE,
                SWP_SHOWWINDOW, SetWindowPos, ULW_ALPHA, UpdateLayeredWindow, WS_EX_LAYERED,
                WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT, WS_POPUP,
            },
        },
    },
    core::{Interface, w},
};

struct GdiObject(HGDIOBJ);
impl Drop for GdiObject {
    fn drop(&mut self) {
        let _ = unsafe { DeleteObject(self.0) };
    }
}

struct Context(HDC);
impl Context {
    fn new() -> Option<Self> {
        let dc = unsafe { CreateCompatibleDC(None) };
        (!dc.is_invalid()).then_some(Self(dc))
    }
}
impl Drop for Context {
    fn drop(&mut self) {
        let _ = unsafe { DeleteDC(self.0) };
    }
}

fn alpha(opacity: u8) -> BLENDFUNCTION {
    BLENDFUNCTION {
        BlendOp: AC_SRC_OVER as u8,
        BlendFlags: 0,
        SourceConstantAlpha: opacity,
        AlphaFormat: AC_SRC_ALPHA as u8,
    }
}

#[derive(serde::Deserialize)]
pub struct DragAnchor {
    label: bool,
    ratio: [f64; 2],
}

impl DragAnchor {
    fn offset(self, area: RECT) -> POINT {
        let [x, y] = self.ratio.map(|n| n.clamp(0.0, 1.0));
        POINT {
            x: area.left + (x * (area.right - area.left - 1) as f64).round() as i32,
            y: area.top + (y * (area.bottom - area.top - 1) as f64).round() as i32,
        }
    }
}

#[derive(serde::Deserialize)]
pub struct GroupPreview {
    png: String,
    hotspot: [i32; 2],
}

pub struct DragPreview {
    window: HWND,
    hotspot: POINT,
}

impl DragPreview {
    pub fn new(
        item: &IShellItem,
        size: i32,
        mut label: Vec<u16>,
        anchor: DragAnchor,
    ) -> Option<Self> {
        unsafe {
            if let Ok(display) = item.GetDisplayName(SIGDN_NORMALDISPLAY) {
                let name = display.as_wide();
                if !name.is_empty() {
                    label = name.to_vec();
                }
                CoTaskMemFree(Some(display.0.cast()));
            }
            let factory = item.cast::<IShellItemImageFactory>().ok()?;
            let image = GdiObject(
                factory
                    .GetImage(SIZE { cx: size, cy: size }, SIIGBF_ICONONLY)
                    .ok()?
                    .into(),
            );
            let mut shape = BITMAP::default();
            if GetObjectW(
                image.0,
                size_of::<BITMAP>() as i32,
                Some((&mut shape as *mut BITMAP).cast()),
            ) == 0
                || !(1..=512).contains(&shape.bmWidth)
                || !(1..=512).contains(&shape.bmHeight)
            {
                return None;
            }
            let font_px = (size / 4).clamp(12, 36);
            let mut face = LOGFONTW {
                lfHeight: -font_px,
                ..Default::default()
            };
            for (ch, slot) in "Segoe UI".encode_utf16().zip(&mut face.lfFaceName) {
                *slot = ch;
            }
            let font = GdiObject(CreateFontIndirectW(&face).into());
            let text_dc = Context::new()?;
            let source = Context::new()?;
            SelectObject(source.0, image.0);
            SelectObject(text_dc.0, font.0);
            let mut text = SIZE::default();
            let _ = GetTextExtentPoint32W(text_dc.0, &label, &mut text);
            let pad = (size / 8).max(4);
            let label_width = (text.cx + 2 * pad).clamp(2 * pad + 1, size.clamp(48, 144) * 4);
            let width = label_width.max(shape.bmWidth);
            let top = shape.bmHeight + pad / 2;
            let height = top + text.cy.max(font_px) + pad;
            let dib = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: width,
                    biHeight: -height,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bits = std::ptr::null_mut();
            let surface = GdiObject(
                CreateDIBSection(None, &dib, DIB_RGB_COLORS, &mut bits, None, 0)
                    .ok()?
                    .into(),
            );
            if bits.is_null() {
                return None;
            }
            let target = Context::new()?;
            SelectObject(target.0, surface.0);
            SelectObject(target.0, font.0);
            let pixels =
                std::slice::from_raw_parts_mut(bits.cast::<u32>(), (width * height) as usize);
            pixels.fill(0);
            let left = (width - label_width) / 2;
            let right = left + label_width;
            for row in pixels.chunks_exact_mut(width as usize).skip(top as usize) {
                row[left as usize..right as usize].fill(0xff243648);
            }
            let icon_left = (width - shape.bmWidth) / 2;
            AlphaBlend(
                target.0,
                icon_left,
                0,
                shape.bmWidth,
                shape.bmHeight,
                source.0,
                0,
                0,
                shape.bmWidth,
                shape.bmHeight,
                alpha(255),
            )
            .ok()
            .ok()?;
            SetBkMode(target.0, TRANSPARENT);
            SetTextColor(target.0, COLORREF(0x00ffffff));
            DrawTextW(
                target.0,
                &mut label,
                &mut RECT {
                    left: left + pad,
                    top,
                    right: right - pad,
                    bottom: height,
                },
                DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX,
            );
            let _ = GdiFlush();
            // GDI text affects RGB only; keep the label opaque in the layered bitmap.
            let pixels =
                std::slice::from_raw_parts_mut(bits.cast::<u32>(), (width * height) as usize);
            for row in pixels.chunks_exact_mut(width as usize).skip(top as usize) {
                for pixel in &mut row[left as usize..right as usize] {
                    *pixel |= 0xff000000;
                }
            }
            let hotspot_area = if anchor.label {
                RECT {
                    left,
                    top,
                    right,
                    bottom: height,
                }
            } else {
                RECT {
                    left: icon_left,
                    top: 0,
                    right: icon_left + shape.bmWidth,
                    bottom: shape.bmHeight,
                }
            };
            Self::layer(target.0, width, height, anchor.offset(hotspot_area), 230)
        }
    }

    pub fn group(group: GroupPreview) -> Option<Self> {
        if group.png.len() > 64 * 1024 * 1024 {
            return None;
        }
        let png = STANDARD.decode(group.png).ok()?;
        let decoder = png::Decoder::new(Cursor::new(png));
        let mut reader = decoder.read_info().ok()?;
        let size = reader.output_buffer_size()?;
        if size > 128 * 1024 * 1024
            || reader.info().color_type != png::ColorType::Rgba
            || reader.info().bit_depth != png::BitDepth::Eight
        {
            return None;
        }
        let mut rgba = vec![0; size];
        let info = reader.next_frame(&mut rgba).ok()?;
        let (width, height) = (
            i32::try_from(info.width).ok()?,
            i32::try_from(info.height).ok()?,
        );
        let [x, y] = group.hotspot;
        let hotspot = POINT {
            x: x.clamp(0, width),
            y: y.clamp(0, height),
        };
        let dib = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        unsafe {
            let mut bits = std::ptr::null_mut();
            let surface = GdiObject(
                CreateDIBSection(None, &dib, DIB_RGB_COLORS, &mut bits, None, 0)
                    .ok()?
                    .into(),
            );
            if bits.is_null() {
                return None;
            }
            let target = Context::new()?;
            SelectObject(target.0, surface.0);
            let pixels = std::slice::from_raw_parts_mut(
                bits.cast::<u32>(),
                width as usize * height as usize,
            );
            for (pixel, color) in pixels.iter_mut().zip(rgba.chunks_exact(4)) {
                let a = u32::from(color[3]);
                let channel = |v: u8| (u32::from(v) * a + 127) / 255;
                *pixel = (a << 24)
                    | (channel(color[0]) << 16)
                    | (channel(color[1]) << 8)
                    | channel(color[2]);
            }
            Self::layer(target.0, width, height, hotspot, 255)
        }
    }

    fn layer(dc: HDC, width: i32, height: i32, hotspot: POINT, opacity: u8) -> Option<Self> {
        unsafe {
            let preview = Self {
                hotspot,
                window: CreateWindowExW(
                    WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                    w!("Static"),
                    None,
                    WS_POPUP,
                    0,
                    0,
                    width,
                    height,
                    None,
                    None,
                    None,
                    None,
                )
                .ok()?,
            };
            UpdateLayeredWindow(
                preview.window,
                None,
                None,
                Some(&SIZE {
                    cx: width,
                    cy: height,
                }),
                Some(dc),
                Some(&POINT::default()),
                Default::default(),
                Some(&alpha(opacity)),
                ULW_ALPHA,
            )
            .ok()?;
            Some(preview)
        }
    }

    pub fn update(&self, cursor: POINT) {
        unsafe {
            let _ = SetWindowPos(
                self.window,
                Some(HWND_TOPMOST),
                cursor.x - self.hotspot.x,
                cursor.y - self.hotspot.y,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOSIZE | SWP_SHOWWINDOW,
            );
        }
    }
}

impl Drop for DragPreview {
    fn drop(&mut self) {
        let _ = unsafe { DestroyWindow(self.window) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hotspot_tracks_the_grab_and_stays_inside_the_preview_part() {
        let area = RECT {
            left: 16,
            top: 54,
            right: 65,
            bottom: 75,
        };
        let point = DragAnchor {
            label: true,
            ratio: [0.25, 0.75],
        }
        .offset(area);
        assert_eq!((point.x, point.y), (28, 69));
        let point = DragAnchor {
            label: true,
            ratio: [-1.0, 2.0],
        }
        .offset(area);
        assert_eq!((point.x, point.y), (16, 74));
    }
}
