//! Icône et menu de la zone de notification, à la manière de Teams : son statut
//! (pastille colorée sur l'icône et sous-menu pour le changer), l'aide, quitter.
//!
//! Le menu ne change rien lui-même : il émet `tray-set-status` vers l'interface, qui
//! passe par le moteur (le statut n'est montré qu'une fois vérifié dans Teams), puis
//! renvoie l'état connu par `set_tray_status`.

use std::sync::Mutex;

use tauri::image::Image;
use tauri::menu::{IconMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Wry};

const REPO: &str = "https://github.com/DamienBattistella/trame";

/// Le menu de statut de Teams, dans le même ordre et avec les mêmes mots.
const CHOICES: [(&str, &str); 6] = [
    ("available", "Disponible"),
    ("busy", "Occupé(e)"),
    ("dnd", "Ne pas déranger"),
    ("brb", "De retour bientôt"),
    ("away", "Apparaître absent"),
    ("offline", "Apparaître hors ligne"),
];

/// Libellé d'un statut lu dans Teams (y compris ceux qu'on ne choisit pas : en réunion…).
fn label(presence: &str) -> &'static str {
    match presence {
        "available" => "Disponible",
        "busy" => "Occupé(e)",
        "in_call" => "En appel",
        "in_meeting" => "En réunion",
        "presenting" => "En présentation",
        "dnd" => "Ne pas déranger",
        "brb" => "De retour bientôt",
        "away" => "Absent(e)",
        "ooo" => "Absent(e) du bureau",
        "offline" => "Hors ligne",
        _ => "Statut inconnu",
    }
}

struct TrayInner {
    /// Icône sans pastille (variante essai comprise), d'où l'on repart à chaque changement.
    base: Option<Image<'static>>,
    count: u32,
    presence: Option<String>,
    /// Faux tant que le moteur n'est pas joint ou que Teams ne permet pas de changer son statut.
    can_set: bool,
    status: Option<Submenu<Wry>>,
}

pub struct Tray(Mutex<TrayInner>);

impl Tray {
    pub fn new() -> Self {
        Tray(Mutex::new(TrayInner { base: None, count: 0, presence: None, can_set: false, status: None }))
    }
}

// ---------- dessin ----------

#[derive(Clone, Copy)]
struct Rgb(f32, f32, f32);

const WHITE: Rgb = Rgb(1.0, 1.0, 1.0);
const GREEN: Rgb = Rgb(0.42, 0.72, 0.0);
const RED: Rgb = Rgb(0.77, 0.19, 0.29);
const AMBER: Rgb = Rgb(0.99, 0.67, 0.27);
const PURPLE: Rgb = Rgb(0.71, 0.0, 0.62);
const GREY: Rgb = Rgb(0.54, 0.54, 0.54);

fn seg_dist(px: f32, py: f32, (ax, ay): (f32, f32), (bx, by): (f32, f32)) -> f32 {
    let (dx, dy) = (bx - ax, by - ay);
    let t = (((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
    ((px - ax - t * dx).powi(2) + (py - ay - t * dy).powi(2)).sqrt()
}

/// Trait blanc (ou gris) d'une pastille : segment de A à B.
type Seg = ((f32, f32), (f32, f32));

/// Couleur (non prémultipliée) et opacité d'un point (u, v) de la pastille, en
/// coordonnées unitaires (centre 0,5 ; rayon 0,5). Mêmes signes que Teams : coche,
/// barre, horloge, croix.
fn glyph(presence: Option<&str>, u: f32, v: f32) -> Option<(Rgb, f32)> {
    let d = ((u - 0.5).powi(2) + (v - 0.5).powi(2)).sqrt();
    if d > 0.5 {
        return None;
    }
    let mark = |segs: &[Seg], w: f32| segs.iter().any(|&(a, b)| seg_dist(u, v, a, b) < w / 2.0);
    let disc = |fill: Rgb, segs: &[Seg], w: f32| {
        Some((if mark(segs, w) { WHITE } else { fill }, 1.0))
    };
    match presence {
        Some("available") => disc(GREEN, &[((0.28, 0.52), (0.44, 0.67)), ((0.44, 0.67), (0.73, 0.36))], 0.12),
        Some("busy" | "in_call" | "in_meeting" | "presenting") => disc(RED, &[], 0.0),
        Some("dnd") => disc(RED, &[((0.28, 0.5), (0.72, 0.5))], 0.13),
        Some("brb" | "away") => disc(AMBER, &[((0.5, 0.26), (0.5, 0.52)), ((0.5, 0.52), (0.67, 0.63))], 0.11),
        Some("ooo") => disc(PURPLE, &[((0.3, 0.5), (0.7, 0.5)), ((0.3, 0.5), (0.47, 0.34)), ((0.3, 0.5), (0.47, 0.66))], 0.11),
        // Hors ligne ou inconnu : cercle gris (croix pour hors ligne), fond transparent.
        _ => {
            let ring = d > 0.37;
            let cross = presence == Some("offline")
                && mark(&[((0.35, 0.35), (0.65, 0.65)), ((0.65, 0.35), (0.35, 0.65))], 0.11);
            (ring || cross).then_some((GREY, 1.0))
        }
    }
}

/// Couverture lissée d'un pixel de la pastille (sur-échantillonnage 4×4).
fn sample(presence: Option<&str>, x0: f32, y0: f32, size: f32) -> (Rgb, f32) {
    let (mut r, mut g, mut b, mut a) = (0.0, 0.0, 0.0, 0.0);
    for sy in 0..4 {
        for sx in 0..4 {
            let u = (x0 + (sx as f32 + 0.5) / 4.0) / size;
            let v = (y0 + (sy as f32 + 0.5) / 4.0) / size;
            if let Some((c, al)) = glyph(presence, u, v) {
                r += c.0 * al;
                g += c.1 * al;
                b += c.2 * al;
                a += al;
            }
        }
    }
    if a == 0.0 {
        return (Rgb(0.0, 0.0, 0.0), 0.0);
    }
    (Rgb(r / a, g / a, b / a), a / 16.0)
}

/// Pastille seule, pour les entrées du menu.
fn dot(presence: Option<&str>) -> Image<'static> {
    const S: u32 = 32;
    let mut rgba = Vec::with_capacity((S * S * 4) as usize);
    for y in 0..S {
        for x in 0..S {
            let (c, a) = sample(presence, x as f32, y as f32, S as f32);
            rgba.extend_from_slice(&[(c.0 * 255.0) as u8, (c.1 * 255.0) as u8, (c.2 * 255.0) as u8, (a * 255.0) as u8]);
        }
    }
    Image::new_owned(rgba, S, S)
}

/// Compose une pastille de diamètre `size` en (`left`, `top`) par-dessus l'icône,
/// après avoir effacé un liseré autour pour qu'elle se détache sur toute barre des tâches.
fn stamp(rgba: &mut [u8], w: usize, h: usize, left: f32, top: f32, size: f32, paint: impl Fn(f32, f32) -> (Rgb, f32)) {
    let (cx, cy, r) = (left + size / 2.0, top + size / 2.0, size / 2.0);
    let ring = (w.min(h) as f32 * 0.06).max(1.0);
    for y in 0..h {
        for x in 0..w {
            let d = ((x as f32 + 0.5 - cx).powi(2) + (y as f32 + 0.5 - cy).powi(2)).sqrt();
            let px = &mut rgba[(y * w + x) * 4..(y * w + x) * 4 + 4];
            let clear = (r + ring + 0.5 - d).clamp(0.0, 1.0);
            px[3] = (px[3] as f32 * (1.0 - clear)) as u8;
            let (c, cover) = paint(x as f32 - left, y as f32 - top);
            if cover > 0.0 {
                let a = px[3] as f32 / 255.0;
                let out = cover + a * (1.0 - cover);
                let mix = |c: f32, b: u8| ((c * 255.0 * cover + b as f32 * a * (1.0 - cover)) / out) as u8;
                px[0] = mix(c.0, px[0]);
                px[1] = mix(c.1, px[1]);
                px[2] = mix(c.2, px[2]);
                px[3] = (out * 255.0) as u8;
            }
        }
    }
}

/// L'icône telle que Teams la montre : pastille rouge en haut à droite quand un message
/// attend, pastille de statut en bas à droite quand le statut est connu.
fn compose(base: &Image<'_>, count: u32, presence: Option<&str>) -> Image<'static> {
    let (w, h) = (base.width() as usize, base.height() as usize);
    let m = w.min(h) as f32;
    let mut rgba = base.rgba().to_vec();
    if count > 0 {
        let size = m * 0.38;
        stamp(&mut rgba, w, h, w as f32 - size, 0.0, size, |x, y| {
            let d = ((x + 0.5 - size / 2.0).powi(2) + (y + 0.5 - size / 2.0).powi(2)).sqrt();
            (RED, (size / 2.0 + 0.5 - d).clamp(0.0, 1.0))
        });
    }
    if presence.is_some() {
        let size = m * 0.46;
        stamp(&mut rgba, w, h, w as f32 - size, h as f32 - size, size, |x, y| sample(presence, x, y, size));
    }
    Image::new_owned(rgba, base.width(), base.height())
}

// ---------- état ----------

fn refresh(app: &AppHandle, inner: &TrayInner) -> Result<(), String> {
    let Some(tray) = app.tray_by_id("main") else { return Ok(()) };
    let shown = if inner.can_set { inner.presence.as_deref() } else { None };
    if let Some(base) = &inner.base {
        tray.set_icon(Some(compose(base, inner.count, shown))).map_err(|e| e.to_string())?;
    }
    let name = if crate::is_trial(app) { "Trame (essai)" } else { "Trame" };
    let mut tip = name.to_string();
    if let Some(p) = shown {
        tip.push_str(&format!(" · {}", label(p)));
    }
    match inner.count {
        0 => {}
        1 => tip.push_str(" · 1 conversation en attente"),
        n => tip.push_str(&format!(" · {n} conversations en attente")),
    }
    tray.set_tooltip(Some(tip)).map_err(|e| e.to_string())?;
    if let Some(status) = &inner.status {
        let text = if inner.can_set { label(shown.unwrap_or("")) } else { "Statut indisponible" };
        status.set_text(text).map_err(|e| e.to_string())?;
        status.set_enabled(inner.can_set).map_err(|e| e.to_string())?;
        status.set_icon(Some(dot(shown))).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Pastille de l'icône : allumée tant qu'au moins une conversation attend (non lue ou
/// brouillon à relire), avec le compte dans l'infobulle.
#[tauri::command]
pub fn set_tray_badge(app: AppHandle, count: u32) -> Result<(), String> {
    let state = app.state::<Tray>();
    let mut inner = state.0.lock().map_err(|e| e.to_string())?;
    inner.count = count;
    refresh(&app, &inner)
}

/// Son statut Teams tel que le moteur le connaît. `can_set` : faux quand le moteur n'est
/// pas joint ou ne peut pas changer le statut ; le sous-menu est alors grisé.
#[tauri::command]
pub fn set_tray_status(app: AppHandle, presence: Option<String>, can_set: bool) -> Result<(), String> {
    let state = app.state::<Tray>();
    let mut inner = state.0.lock().map_err(|e| e.to_string())?;
    inner.presence = presence.filter(|p| !p.is_empty());
    inner.can_set = can_set;
    refresh(&app, &inner)
}

#[allow(deprecated)] // tauri-plugin-shell::open : déjà utilisé par l'interface
fn open_url(app: &AppHandle, url: &str) {
    use tauri_plugin_shell::ShellExt;
    let _ = app.shell().open(url, None);
}

pub fn build(app: &tauri::App, icon: Image<'static>) -> tauri::Result<()> {
    let version = app.package_info().version.to_string();
    let header = MenuItem::with_id(app, "header", format!("Trame {version}"), false, None::<&str>)?;

    let sep = || PredefinedMenuItem::separator(app);
    let mut choices: Vec<IconMenuItem<Wry>> = Vec::new();
    for (id, text) in CHOICES {
        choices.push(IconMenuItem::with_id(app, format!("status:{id}"), text, true, Some(dot(Some(id))), None::<&str>)?);
    }
    let reset = MenuItem::with_id(app, "status:reset", "Réinitialiser le statut", true, None::<&str>)?;
    let status_sep = sep()?;
    let mut items: Vec<&dyn tauri::menu::IsMenuItem<Wry>> = choices.iter().map(|c| c as _).collect();
    items.push(&status_sep);
    items.push(&reset);
    let status = Submenu::with_id_and_items(app, "status", "Statut indisponible", false, &items)?;
    status.set_icon(Some(dot(None)))?;

    let show = MenuItem::with_id(app, "show", "Ouvrir Trame", true, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", "Pause / reprise", true, None::<&str>)?;
    let help = Submenu::with_id_and_items(
        app,
        "help",
        "Aide",
        true,
        &[
            &MenuItem::with_id(app, "help:guide", "Guide de Trame", true, None::<&str>)?,
            &MenuItem::with_id(app, "help:issue", "Signaler un problème", true, None::<&str>)?,
            &MenuItem::with_id(app, "help:releases", "Nouveautés", true, None::<&str>)?,
            &sep()?,
            &MenuItem::with_id(app, "help:update", "Rechercher une mise à jour", true, None::<&str>)?,
        ],
    )?;
    let exit = MenuItem::with_id(app, "quit", "Quitter Trame", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&header, &status, &sep()?, &show, &pause, &help, &sep()?, &exit])?;

    {
        let state = app.state::<Tray>();
        let mut inner = state.0.lock().unwrap();
        inner.base = Some(icon.clone());
        inner.status = Some(status);
    }
    let tip = if crate::is_trial(app.handle()) { "Trame (essai)" } else { "Trame" };
    TrayIconBuilder::with_id("main")
        .icon(icon)
        .tooltip(tip)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            match id {
                "show" => crate::show_main(app),
                "pause" => {
                    let _ = app.emit("tray-toggle-pause", ());
                }
                "help:guide" => open_url(app, &format!("{REPO}#readme")),
                "help:issue" => {
                    // Le panneau de signalement de Trame : capture, remarque, issue rédigée par l'agent.
                    crate::show_main(app);
                    let _ = app.emit("tray-report-issue", ());
                }
                "help:releases" => open_url(app, &format!("{REPO}/releases")),
                "help:update" => {
                    crate::show_main(app);
                    let _ = app.emit("tray-check-update", ());
                }
                "quit" => crate::quit(app),
                _ => {
                    if let Some(choice) = id.strip_prefix("status:") {
                        let _ = app.emit("tray-set-status", choice);
                    }
                }
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                crate::show_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn px(img: &Image<'_>, x: u32, y: u32) -> [u8; 4] {
        let i = ((y * img.width() + x) * 4) as usize;
        img.rgba()[i..i + 4].try_into().unwrap()
    }

    #[test]
    fn dot_has_teams_colours() {
        let busy = dot(Some("busy"));
        assert_eq!(px(&busy, 16, 16), [196, 48, 73, 255]);
        assert_eq!(px(&busy, 0, 0)[3], 0, "hors du disque : transparent");
        // Ne pas déranger : barre blanche au centre, rouge au-dessus.
        assert_eq!(px(&dot(Some("dnd")), 16, 16), [255, 255, 255, 255]);
        assert_eq!(px(&dot(Some("dnd")), 16, 8)[0], 196);
        // Hors ligne et inconnu : cercle gris, centre vide (inconnu) ou croix (hors ligne).
        assert_eq!(px(&dot(None), 16, 16)[3], 0);
        assert!(px(&dot(None), 16, 1)[3] > 0);
        assert!(px(&dot(Some("offline")), 16, 16)[3] > 0);
    }

    #[test]
    fn compose_puts_status_bottom_right_and_unread_top_right() {
        let base = Image::new_owned(vec![0, 0, 255, 255].repeat(64 * 64), 64, 64);
        let plain = compose(&base, 0, None);
        assert_eq!(plain.rgba(), base.rgba(), "rien à signaler : icône inchangée");
        let both = compose(&base, 3, Some("available"));
        let br = px(&both, 64 - 4, 64 - 15);
        assert!(br[1] > 150 && br[2] < 50, "pastille verte en bas à droite : {br:?}");
        assert_eq!(px(&both, 64 - 13, 13), [196, 48, 73, 255], "pastille rouge en haut à droite");
        assert_eq!(px(&both, 10, 10), [0, 0, 255, 255], "le logo reste intact ailleurs");
    }

    #[test]
    fn every_menu_choice_has_a_label_and_a_dot() {
        for (id, text) in CHOICES {
            assert!(!text.is_empty());
            assert_ne!(label(id), "Statut inconnu", "{id}");
            assert!(px(&dot(Some(id)), 16, 3)[3] > 0, "{id}");
        }
        assert_eq!(label("in_meeting"), "En réunion");
    }

    /// Aperçu des icônes : `TRAME_TRAY_PREVIEW=<dossier> cargo test preview`.
    #[test]
    fn preview() {
        let Ok(dir) = std::env::var("TRAME_TRAY_PREVIEW") else { return };
        for id in ["available", "busy", "dnd", "brb", "away", "offline", "ooo", "unknown"] {
            let img = dot(if id == "unknown" { None } else { Some(id) });
            std::fs::write(format!("{dir}/dot-{id}.rgba"), img.rgba()).unwrap();
        }
        // Icône de la zone de notification (64×64 brut, fourni à côté) avec ses pastilles.
        if let Ok(raw) = std::fs::read(format!("{dir}/base.rgba")) {
            let base = Image::new_owned(raw, 64, 64);
            for (name, count, p) in [("tray-available", 0, Some("available")), ("tray-dnd-unread", 2, Some("dnd")), ("tray-away", 0, Some("away"))] {
                std::fs::write(format!("{dir}/{name}.rgba"), compose(&base, count, p).rgba()).unwrap();
            }
        }
    }
}
