//! L'appel dans la fenêtre de Trame : la fenêtre Teams où il se déroule devient une fenêtre
//! enfant de la fenêtre principale (`SetParent`), à la place que l'interface lui donne, puis
//! redevient une fenêtre à part entière quand on la détache ou que l'appel est fini.
//!
//! La page n'est jamais rechargée : c'est ce qui permet de passer d'une disposition à l'autre
//! pendant un appel sans le couper. Tant qu'une fenêtre est ancrée, on ne lui parle que par
//! Win32 : tao recalcule le style d'après ses propres drapeaux et lui ôterait `WS_CHILD`.
use std::collections::HashMap;
use std::sync::Mutex;

use tauri::{AppHandle, Manager, WebviewWindow};

/// Style d'origine (style, style étendu) de chaque fenêtre ancrée, par label.
#[derive(Default)]
pub(crate) struct Docked(Mutex<HashMap<String, (isize, isize)>>);

/// Une place dans la fenêtre principale, en pixels de l'écran.
#[derive(serde::Deserialize, Clone, Copy)]
pub(crate) struct Rect {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

pub(crate) fn is_docked(w: &WebviewWindow) -> bool {
    w.state::<Docked>().0.lock().map(|d| d.contains_key(w.label())).unwrap_or(false)
}

/// Fenêtre détruite : son style d'origine ne vaut plus rien pour la prochaine du même nom.
pub(crate) fn forget(app: &AppHandle, label: &str) {
    if let Ok(mut d) = app.state::<Docked>().0.lock() {
        d.remove(label);
    }
}

#[cfg(windows)]
pub(crate) fn place(main: &WebviewWindow, w: &WebviewWindow, rect: Option<Rect>) -> Result<(), String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::*;

    let err = |e: windows::core::Error| e.to_string();
    let parent = HWND(main.hwnd().map_err(|e| e.to_string())?.0);
    let hwnd = HWND(w.hwnd().map_err(|e| e.to_string())?.0);
    if !is_docked(w) {
        // Par tao, avant l'ancrage : une fenêtre réduite n'a pas de taille utile.
        let _ = w.unminimize();
        let _ = w.set_skip_taskbar(true);
        unsafe {
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let _ = ShowWindow(hwnd, SW_HIDE);
            let frame = (WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_POPUP | WS_VISIBLE | WS_MAXIMIZE).0;
            let child = (style as u32 & !frame) | WS_CHILD.0 | WS_CLIPSIBLINGS.0 | WS_CLIPCHILDREN.0;
            let edge = (WS_EX_WINDOWEDGE | WS_EX_CLIENTEDGE | WS_EX_DLGMODALFRAME | WS_EX_APPWINDOW).0;
            SetWindowLongPtrW(hwnd, GWL_STYLE, child as isize);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, (ex as u32 & !edge) as isize);
            if let Err(e) = SetParent(hwnd, Some(parent)) {
                SetWindowLongPtrW(hwnd, GWL_STYLE, style);
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex);
                return Err(err(e));
            }
            w.state::<Docked>().0.lock().map_err(|e| e.to_string())?.insert(w.label().into(), (style, ex));
        }
    }
    unsafe {
        match rect {
            Some(r) if r.width > 0 && r.height > 0 => SetWindowPos(
                hwnd,
                Some(HWND_TOP),
                r.x,
                r.y,
                r.width,
                r.height,
                SWP_FRAMECHANGED | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            )
            .map_err(err),
            // Hors de la vue, jamais SW_HIDE : une page que Chromium croit cachée est gelée.
            _ => SetWindowPos(hwnd, None, -32000, -32000, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW).map_err(err),
        }
    }
}

/// Rend la fenêtre à elle-même, avec sa bordure, hors écran ; à l'appelant de lui donner sa
/// place. Sans effet si elle n'est pas ancrée.
#[cfg(windows)]
pub(crate) fn undock(w: &WebviewWindow) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::*;

    let Some((style, ex)) = w.state::<Docked>().0.lock().ok().and_then(|mut d| d.remove(w.label())) else { return };
    let Ok(h) = w.hwnd() else { return };
    let hwnd = HWND(h.0);
    unsafe {
        let _ = ShowWindow(hwnd, SW_HIDE);
        let _ = SetParent(hwnd, None);
        SetWindowLongPtrW(hwnd, GWL_STYLE, (style as u32 & !WS_VISIBLE.0) as isize);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex);
        // Montrée ici : tao la croit parfois déjà visible, et son show() ne ferait alors rien.
        let flags = SWP_FRAMECHANGED | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW;
        let _ = SetWindowPos(hwnd, None, -32000, -32000, 0, 0, flags);
    }
    // Ancrée, elle avait la taille de sa place dans Trame.
    let _ = w.set_size(tauri::LogicalSize::new(1100.0, 760.0));
}

#[cfg(not(windows))]
pub(crate) fn place(_main: &WebviewWindow, _w: &WebviewWindow, _rect: Option<Rect>) -> Result<(), String> {
    Err("l'appel s'ouvre dans sa propre fenêtre sur ce système".into())
}

#[cfg(not(windows))]
pub(crate) fn undock(_w: &WebviewWindow) {}
