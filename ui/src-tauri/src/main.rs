#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

use base64::Engine;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;
use tauri_plugin_updater::UpdaterExt;
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

mod dock;
mod tray;

struct Backend(Mutex<Option<CommandChild>>);

static UPDATING: AtomicBool = AtomicBool::new(false);

struct UpdateGuard;

impl UpdateGuard {
    fn take() -> Option<Self> {
        (!UPDATING.swap(true, Ordering::SeqCst)).then_some(UpdateGuard)
    }
}

impl Drop for UpdateGuard {
    fn drop(&mut self) {
        UPDATING.store(false, Ordering::SeqCst);
    }
}

pub(crate) fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// The backend is a PyInstaller --onefile exe: a bootloader plus the real Python
/// process. Killing the bootloader alone would leave the engine running (and acting
/// on Teams), so the whole process tree goes. The engine also watches this process
/// (TRAME_PARENT_PID) and exits on its own if it crashes.
fn stop_backend(app: &AppHandle) {
    let child = app.state::<Backend>().0.lock().ok().and_then(|mut c| c.take());
    if let Some(child) = child {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let _ = std::process::Command::new("taskkill")
                .args(["/T", "/F", "/PID", &child.pid().to_string()])
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        }
        let _ = child.kill();
    }
}

/// At launch: if GitHub has a newer signed release, download it, stop the engine
/// (its exe must be replaceable and it must not act on Teams meanwhile), install it
/// and restart. Any failure leaves the current version running. Release builds only.
async fn update_on_launch(app: AppHandle) {
    if cfg!(debug_assertions) || is_trial(&app) {
        return;
    }
    let Some(_guard) = UpdateGuard::take() else { return };
    let Ok(updater) = app.updater() else { return };
    let update = match updater.check().await {
        Ok(Some(update)) => update,
        Ok(None) => return,
        Err(e) => {
            eprintln!("[update] vérification impossible : {e}");
            return;
        }
    };
    notify_update(&app, &update.version, "Téléchargement en cours. Trame redémarrera automatiquement.");
    let _ = app.emit("update-available", update.version.clone());
    let bytes = match update.download(|_, _| {}, || {}).await {
        Ok(bytes) => bytes,
        Err(e) => {
            eprintln!("[update] téléchargement impossible : {e}");
            let _ = app.emit("update-failed", ());
            return;
        }
    };
    stop_backend(&app);
    if let Err(e) = update.install(bytes) {
        eprintln!("[update] installation impossible : {e}");
        spawn_backend(&app);
        let _ = app.emit("update-failed", ());
        return;
    }
    app.restart();
}

/// Trial instance (`npm run tauri:essai`, tauri.essai.conf.json): its own identifier,
/// hence its own single-instance lock, window state and Teams web profile, so it runs
/// beside the installed Trame without touching it.
const TRIAL_SUFFIX: &str = ".essai";
/// Engine port of the trial instance. Must match VITE_TRAME_PORT in ui/.env.essai.
const TRIAL_PORT: &str = "8732";

pub(crate) fn is_trial(app: &AppHandle) -> bool {
    app.config().identifier.ends_with(TRIAL_SUFFIX)
}

/// The installed app runs its sidecar. The trial instance runs the engine from the
/// sources of this checkout (backend/.venv, or TRAME_PYTHON), on its own port and with
/// its own data folder (%APPDATA%\ovh.battistella.trame.essai), never %APPDATA%\Trame.
fn engine_command(app: &AppHandle) -> Result<tauri_plugin_shell::process::Command, String> {
    let cmd = if is_trial(app) {
        let backend = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../backend");
        let venv = backend.join(".venv/Scripts/python.exe");
        let python = std::env::var("TRAME_PYTHON")
            .ok()
            .filter(|p| !p.is_empty())
            .unwrap_or_else(|| if venv.exists() { venv.to_string_lossy().into_owned() } else { "python".into() });
        let home = app.path().app_data_dir().map_err(|e| e.to_string())?;
        app.shell()
            .command(python)
            .arg("run.py")
            .current_dir(backend)
            .env("TRAME_PORT", TRIAL_PORT)
            .env("TRAME_HOME", home)
            .env("PYTHONIOENCODING", "utf-8")
    } else {
        app.shell().sidecar("trame-backend").map_err(|e| e.to_string())?
    };
    Ok(cmd
        .env("TRAME_PARENT_PID", std::process::id().to_string())
        .env("TRAME_VERSION", app.package_info().version.to_string())
        .env("TRAME_BRIDGE", bridge_fingerprint()))
}

/// The trial instance's icon: the Trame icon in amber, to tell the two apart in the
/// tray and the taskbar.
fn trial_icon(icon: &tauri::image::Image<'_>) -> tauri::image::Image<'static> {
    let mut rgba = icon.rgba().to_vec();
    for px in rgba.chunks_exact_mut(4) {
        let l = (px[0] as u16 * 3 + px[1] as u16 * 6 + px[2] as u16) / 10;
        px[0] = (127 + l / 2) as u8;
        px[1] = (60 + l / 3) as u8;
        px[2] = (l / 8) as u8;
    }
    tauri::image::Image::new_owned(rgba, icon.width(), icon.height())
}

/// Start the Python engine (sidecar). A missing or quarantined engine must not take
/// the window and tray down: the UI then shows that the engine does not start.
fn spawn_backend(app: &AppHandle) {
    let spawned = engine_command(app).and_then(|cmd| cmd.spawn().map_err(|e| e.to_string()));
    match spawned {
        Ok((mut rx, child)) => {
            *app.state::<Backend>().0.lock().unwrap() = Some(child);
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                while let Some(event) = rx.recv().await {
                    match event {
                        CommandEvent::Stderr(line) => {
                            eprintln!("[backend] {}", String::from_utf8_lossy(&line))
                        }
                        CommandEvent::Terminated(status) => {
                            eprintln!("[backend] arrêté : {:?}", status.code);
                            let _ = handle.emit("backend-exited", status.code);
                        }
                        _ => {}
                    }
                }
            });
        }
        Err(e) => eprintln!("[backend] lancement impossible : {e}"),
    }
}

/// "Réessayer" on the engine-down screen: stop whatever is left and start again.
#[tauri::command]
async fn restart_backend(app: AppHandle) {
    stop_backend(&app);
    spawn_backend(&app);
}

/// Minutes between two looks for a new release while the app runs (the LED in the
/// header); 0: at launch only. Réglages › Mises à jour sets it (config.json › ui).
static UPDATE_CHECK_MINUTES: AtomicU64 = AtomicU64::new(15);

/// A release the UI can offer: its version and the release notes of latest.json
/// (the app changelog, as JSON, since the build publishes it there).
#[derive(Clone, serde::Serialize)]
struct UpdateInfo {
    version: String,
    notes: Option<String>,
}

impl From<&tauri_plugin_updater::Update> for UpdateInfo {
    fn from(update: &tauri_plugin_updater::Update) -> Self {
        Self { version: update.version.clone(), notes: update.body.clone() }
    }
}

/// Trame lives in the tray and is rarely relaunched: look for a new release on the
/// chosen schedule too, and let the UI light its LED (once per version). Wakes every
/// minute so a new setting applies without a restart.
async fn watch_updates(app: AppHandle) {
    if cfg!(debug_assertions) || is_trial(&app) {
        return;
    }
    let mut announced: Option<String> = None;
    let mut last_check = std::time::Instant::now();
    loop {
        pause_for(std::time::Duration::from_secs(60)).await;
        let minutes = UPDATE_CHECK_MINUTES.load(Ordering::SeqCst);
        if minutes == 0 || last_check.elapsed() < std::time::Duration::from_secs(minutes * 60) {
            continue;
        }
        last_check = std::time::Instant::now();
        if UPDATING.load(Ordering::SeqCst) {
            continue;
        }
        let Ok(updater) = app.updater() else { continue };
        if let Ok(Some(update)) = updater.check().await {
            notify_update(&app, &update.version, "Installe-la depuis Réglages › Général.");
            if announced.as_deref() != Some(update.version.as_str()) {
                announced = Some(update.version.clone());
                let _ = app.emit("update-ready", UpdateInfo::from(&update));
            }
        }
    }
}

async fn pause_for(d: std::time::Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(d)).await;
}

/// Réglages › Mises à jour : the chosen frequency, sent at startup and on every change.
#[tauri::command]
fn set_update_check_minutes(minutes: u64) {
    UPDATE_CHECK_MINUTES.store(minutes.min(24 * 60), Ordering::SeqCst);
}

const TRIAL_NO_UPDATE: &str = "Pas de mise à jour dans l'instance d'essai.";

/// Réglages › Mises à jour : « Rechercher ».
#[tauri::command]
async fn check_update(app: AppHandle) -> Result<Option<UpdateInfo>, String> {
    if is_trial(&app) {
        return Err(TRIAL_NO_UPDATE.into());
    }
    let updater = app.updater().map_err(|e| e.to_string())?;
    match updater.check().await {
        Ok(Some(update)) => {
            notify_update(&app, &update.version, "Installe-la depuis Réglages › Général.");
            Ok(Some(UpdateInfo::from(&update)))
        }
        Ok(None) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// « Installer et redémarrer » : download, stop the engine, install, restart.
#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    if is_trial(&app) {
        return Err(TRIAL_NO_UPDATE.into());
    }
    let _guard = UpdateGuard::take().ok_or_else(|| "Une mise à jour est déjà en cours.".to_string())?;
    let updater = app.updater().map_err(|e| e.to_string())?;
    let update = updater
        .check()
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Trame est déjà à jour.".to_string())?;
    let bytes = update.download(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
    stop_backend(&app);
    if let Err(e) = update.install(bytes) {
        spawn_backend(&app);
        return Err(e.to_string());
    }
    app.restart();
}

const TEAMS_WEB: &str = "teams-web";
const OUTLOOK_WEB: &str = "outlook-web";
const OUTLOOK_URL: &str = "https://outlook.office.com/mail/";
/// Relevé en lecture seule des appels d'Outlook web (structure seule, voir le fichier).
const OUTLOOK_BRIDGE: &str = include_str!("../outlook-bridge.js");
/// La fenêtre d'appel de Trame (Teams web, sans le pont).
const TEAMS_CALL: &str = "teams-call";
const TEAMS_URL: &str = "https://teams.microsoft.com/v2/";
const TEAMS_BRIDGE: &str = include_str!("../teams-bridge.js");

/// Empreinte du pont injecté : change dès que `teams-bridge.js` change (donc à chaque
/// build qui le modifie), sans dépendre d'une montée de version.
fn bridge_fingerprint() -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    TEAMS_BRIDGE.hash(&mut h);
    format!("{:016x}", h.finish())
}

/// Le script d'init réellement posé : l'empreinte d'abord (le pont et `diagnose` la
/// relisent via `globalThis.__trameBridge`), puis le pont lui-même.
fn teams_init_script() -> String {
    format!("globalThis.__trameBridge={:?};\n{}", bridge_fingerprint(), TEAMS_BRIDGE)
}

fn bridge_marker(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_local_data_dir().ok().map(|d| d.join("teams-web").join(".bridge"))
}

/// Après une mise à jour, la fenêtre Teams cachée peut garder le pont injecté par la
/// version précédente (document restauré par WebView2 au redémarrage). Si l'empreinte du
/// pont a changé depuis la dernière ouverture, on recharge la page : le script d'init
/// courant se réinjecte, et la session (profil WebView2) est conservée. Rien n'est envoyé
/// nulle part — on recharge seulement une page Teams déjà affichée.
fn reinject_if_stale(app: &AppHandle, w: &tauri::WebviewWindow) {
    let fp = bridge_fingerprint();
    let marker = bridge_marker(app);
    let last = marker.as_ref().and_then(|p| std::fs::read_to_string(p).ok());
    if last.as_deref() == Some(fp.as_str()) {
        return;
    }
    if let Some(p) = &marker {
        if let Some(dir) = p.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(p, &fp);
    }
    // Empreinte inconnue ou différente : le document restauré peut porter un ancien pont
    // (y compris lors de la toute première version qui embarque ce correctif, où aucun
    // repère n'existe encore). On laisse la navigation initiale se poser, puis on recharge
    // si une page Teams est affichée — jamais l'écran de connexion. Fenêtre cachée : un
    // rechargement de trop est invisible, et il n'arrive qu'une fois par empreinte.
    let handle = w.clone();
    tauri::async_runtime::spawn(async move {
        pause_for(std::time::Duration::from_secs(3)).await;
        if matches!(handle.url(), Ok(u) if is_teams_host(&u)) {
            let _ = handle.eval("location.reload()");
        }
    });
}

/// Teams web runs in its own WebView2 profile, with background throttling and
/// occlusion detection off: a page Chromium believes hidden is frozen, and Send
/// then does nothing. "Hidden" therefore means parked off-screen, never hide().
const TEAMS_ARGS: &str = "--disable-features=CalculateNativeWinOcclusion --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

fn park(w: &tauri::WebviewWindow) {
    dock::undock(w);
    let _ = w.set_skip_taskbar(true);
    let _ = w.unminimize();
    let _ = w.set_position(tauri::PhysicalPosition::new(-32000, -32000));
    let _ = w.show();
}

fn unpark(w: &tauri::WebviewWindow) {
    dock::undock(w);
    let _ = w.set_skip_taskbar(false);
    let _ = w.unminimize();
    let _ = w.center();
    let _ = w.show();
    let _ = w.set_focus();
}

/// Teams web in a Trame window, parked off-screen unless the user asks to see it
/// (sign-in). Its page may only call `teams_bridge_reply`.
/// Async on purpose: building a window from a synchronous command deadlocks on
/// Windows (WebView2), and sync commands run on the main thread.
#[tauri::command]
async fn teams_web_open(app: AppHandle, visible: bool) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(TEAMS_WEB) {
        if visible {
            unpark(&w);
        }
        reinject_if_stale(&app, &w);
        return Ok(());
    }
    let url = TEAMS_URL.parse::<tauri::Url>().map_err(|e| e.to_string())?;
    let profile = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("teams-web");
    let w = tauri::WebviewWindowBuilder::new(&app, TEAMS_WEB, tauri::WebviewUrl::External(url))
        .title(if is_trial(&app) { "Teams · Trame (essai)" } else { "Teams · Trame" })
        .inner_size(1100.0, 760.0)
        .visible(false)
        .data_directory(profile)
        .additional_browser_args(TEAMS_ARGS)
        // Toutes les frames : la transcription d'une réunion s'affiche dans une iframe
        // SharePoint, où le même script ne fait que la relire (voir teams-bridge.js).
        .initialization_script_for_all_frames(&teams_init_script())
        .build()
        .map_err(|e| e.to_string())?;
    if visible {
        unpark(&w);
    } else {
        park(&w);
    }
    reinject_if_stale(&app, &w);
    Ok(())
}

/// Les liens qu'ouvre la fenêtre d'appel : un appel Teams (`/l/call/…`) ou une réunion
/// (`/l/meetup-join/…`, `/meet/…`), en https sur un hôte Teams, rien d'autre.
fn call_link(raw: &str) -> Option<tauri::Url> {
    if raw.len() > 4096 || raw.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    let url: tauri::Url = raw.parse().ok()?;
    if url.scheme() != "https" || url.port().is_some() || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    if !matches!(url.host_str(), Some("teams.microsoft.com" | "teams.cloud.microsoft" | "teams.live.com")) {
        return None;
    }
    let path = url.path();
    let known = ["/l/call/", "/l/meetup-join/", "/meet/"].iter().any(|p| path.starts_with(p) && path.len() > p.len());
    known.then_some(url)
}

/// Un appel ou une réunion dans Trame (`docked` : la page attend, cachée, que l'interface lui
/// donne sa place, `call_view_place`) ou dans sa fenêtre (« Appel · Trame ») : Teams web, dans la
/// session de Teams intégré (même profil WebView2, mêmes options de lancement, sans quoi
/// WebView2 refuse de partager le profil), mais sans le pont : sa page n'appelle rien dans
/// Trame. Une seule à la fois : déjà ouverte, elle passe devant et rien n'est remplacé (un
/// appel en cours n'est jamais coupé) ; la réponse est alors `false`. Micro et caméra : la
/// demande d'autorisation de WebView2 s'affiche dans cette page, visible.
#[tauri::command]
async fn teams_call_open(app: AppHandle, url: String, docked: Option<bool>) -> Result<bool, String> {
    let link = call_link(&url).ok_or("lien d'appel refusé")?;
    if teams_call_show(app.clone()) {
        return Ok(false);
    }
    let docked = docked.unwrap_or(false);
    let profile = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("teams-web");
    let w = tauri::WebviewWindowBuilder::new(&app, TEAMS_CALL, tauri::WebviewUrl::External(link))
        .title(if is_trial(&app) { "Appel · Trame (essai)" } else { "Appel · Trame" })
        .inner_size(1100.0, 760.0)
        .center()
        .visible(!docked)
        .skip_taskbar(docked)
        .data_directory(profile)
        .additional_browser_args(TEAMS_ARGS)
        .build()
        .map_err(|e| e.to_string())?;
    if !docked {
        let _ = w.set_focus();
    }
    Ok(true)
}

/// La fenêtre d'appel passe devant (« Afficher » de l'appel en cours). false : pas d'appel ouvert.
/// Ancrée dans Trame, elle est déjà là où l'interface la montre : rien ne bouge.
#[tauri::command]
fn teams_call_show(app: AppHandle) -> bool {
    let Some(w) = app.get_webview_window(TEAMS_CALL) else { return false };
    if dock::is_docked(&w) {
        return true;
    }
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
    true
}

/// « Raccrocher » depuis Trame : la fenêtre d'appel se ferme, Teams web quitte l'appel avec elle.
#[tauri::command]
fn teams_call_close(app: AppHandle) {
    if let Some(w) = app.get_webview_window(TEAMS_CALL) {
        let _ = w.destroy();
    }
}

/// Les deux pages Teams où un appel se déroule, et rien d'autre : l'interface ne peut ancrer ni
/// détacher aucune autre fenêtre.
fn call_window(app: &AppHandle, window: &str) -> Result<tauri::WebviewWindow, String> {
    if window != TEAMS_CALL && window != TEAMS_WEB {
        return Err("fenêtre d'appel inconnue".into());
    }
    app.get_webview_window(window).ok_or_else(|| "l'appel n'est plus ouvert".into())
}

/// Montre l'appel dans la fenêtre de Trame, à la place donnée (pixels de l'écran), ou l'y
/// cache sans l'interrompre (`rect` absent : un dialogue de Trame passe devant). La page n'est ni
/// rechargée ni recréée : l'appel continue. Synchrone, donc sur le fil des fenêtres.
#[tauri::command]
fn call_view_place(app: AppHandle, window: String, rect: Option<dock::Rect>) -> Result<(), String> {
    let main = app.get_webview_window("main").ok_or("fenêtre principale absente")?;
    dock::place(&main, &call_window(&app, &window)?, rect)
}

/// « Ouvrir dans une fenêtre » : l'appel quitte Trame pour sa propre fenêtre, sans coupure.
#[tauri::command]
fn call_view_float(app: AppHandle, window: String) -> Result<(), String> {
    let w = call_window(&app, &window)?;
    dock::undock(&w);
    // Sur l'écran de Trame : centrée depuis sa place hors écran, elle irait sur un autre.
    if let Some(at) = app.get_webview_window("main").and_then(|m| m.outer_position().ok()) {
        let _ = w.set_position(tauri::PhysicalPosition::new(at.x.max(-30000) + 48, at.y.max(-30000) + 48));
    }
    unpark(&w);
    Ok(())
}

/// Relevé natif du réseau d'Outlook web : la page ne voit pas les appels de ses workers, le
/// moteur de rendu si. On ne garde que la structure de chaque requête (méthode, hôte, chemin
/// masqué, nom de l'action OWA, origine) et un compte : jamais un en-tête, un paramètre, un
/// corps ni un identifiant.
#[derive(Default)]
struct OutlookNet(Mutex<std::collections::HashMap<(String, String, String, String, String), u32>>);

const OUTLOOK_NET_MAX: usize = 400;

/// Un segment de chemin tel qu'on peut le garder : les identifiants et adresses sont masqués.
fn mask_segment(seg: &str) -> String {
    let lower = seg.to_ascii_lowercase();
    let b = seg.as_bytes();
    let guid = b.len() == 36
        && b.iter().enumerate().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { *c == b'-' } else { c.is_ascii_hexdigit() });
    if guid {
        return "{guid}".into();
    }
    if lower.contains('@') || lower.contains("%40") {
        return "{address}".into();
    }
    if seg.len() >= 4 && seg.bytes().all(|c| c.is_ascii_digit()) {
        return "{n}".into();
    }
    if seg.len() >= 20 {
        return "{id}".into();
    }
    if seg.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'.' || c == b'-') {
        return seg.into();
    }
    "{x}".into()
}

/// La structure d'une requête d'Outlook web, ou rien si elle ne nous regarde pas (autre hôte,
/// fichier statique). Seul le nom de l'action (`action=FindItem`) est lu dans la requête.
fn outlook_net_key(method: &str, uri: &str, source: &str) -> Option<(String, String, String, String, String)> {
    let url = tauri::Url::parse(uri).ok()?;
    if url.scheme() != "https" {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    const HOSTS: [&str; 5] =
        ["outlook.office.com", "outlook.office365.com", "outlook.cloud.microsoft", "substrate.office.com", "graph.microsoft.com"];
    if !HOSTS.iter().any(|h| host == *h || host.ends_with(&format!(".{h}"))) {
        return None;
    }
    let path = url.path();
    let lower = path.to_ascii_lowercase();
    const STATIC: [&str; 12] = [".js", ".css", ".png", ".svg", ".jpg", ".gif", ".ico", ".woff", ".woff2", ".map", ".json", ".html"];
    if STATIC.iter().any(|ext| lower.ends_with(ext)) {
        return None;
    }
    let masked: Vec<String> = path.split('/').take(12).map(|s| if s.is_empty() { String::new() } else { mask_segment(s) }).collect();
    let action = url
        .query_pairs()
        .find(|(k, _)| k == "action")
        .map(|(_, v)| v.into_owned())
        .filter(|a| {
            !a.is_empty()
                && a.len() <= 60
                && a.bytes().next().is_some_and(|c| c.is_ascii_alphabetic())
                && a.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'.')
        })
        .unwrap_or_default();
    let method = method.to_ascii_uppercase();
    if !["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].contains(&method.as_str()) {
        return None;
    }
    Some((method, host, masked.join("/"), action, source.to_string()))
}

/// Compte une requête d'Outlook web dans le relevé natif (borné).
fn outlook_net_note(app: &AppHandle, method: &str, uri: &str, source: &str) {
    let Some(key) = outlook_net_key(method, uri, source) else { return };
    let net = app.state::<OutlookNet>();
    let Ok(mut seen) = net.0.lock() else { return };
    if let Some(n) = seen.get_mut(&key) {
        *n = n.saturating_add(1);
    } else if seen.len() < OUTLOOK_NET_MAX {
        seen.insert(key, 1);
    }
}

/// Branche le relevé natif sur la fenêtre Outlook web : toutes les requêtes, celles des
/// workers comprises. La requête n'est ni modifiée ni retenue ; on n'en lit que l'adresse et
/// la méthode.
fn watch_outlook_network(app: &AppHandle, w: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        let app = app.clone();
        let _ = w.with_webview(move |webview| unsafe {
            use webview2_com::Microsoft::Web::WebView2::Win32::{
                ICoreWebView2WebResourceRequestedEventArgs2, ICoreWebView2_22, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL, COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_DOCUMENT,
            };
            use webview2_com::{take_pwstr, WebResourceRequestedEventHandler};
            use windows::core::{Interface, HSTRING, PWSTR};
            let Ok(core) = webview.controller().CoreWebView2() else { return };
            let filter = HSTRING::from("*");
            // Avec les sources (workers partagés, service worker) quand ce WebView2 le sait ; sinon
            // le filtre simple, qui couvre déjà la page et ses workers dédiés.
            let with_sources = core.cast::<ICoreWebView2_22>().is_ok_and(|c| {
                c.AddWebResourceRequestedFilterWithRequestSourceKinds(
                    &filter,
                    COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                    COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
                )
                .is_ok()
            });
            if !with_sources {
                let _ = core.AddWebResourceRequestedFilter(&filter, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
            }
            let handler = WebResourceRequestedEventHandler::create(Box::new(move |_sender, args| {
                let Some(args) = args else { return Ok(()) };
                let request = args.Request()?;
                let mut uri = PWSTR::null();
                request.Uri(&mut uri)?;
                let uri = take_pwstr(uri);
                let mut method = PWSTR::null();
                request.Method(&mut method)?;
                let method = take_pwstr(method);
                let mut kind = COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_DOCUMENT;
                if let Ok(args2) = args.cast::<ICoreWebView2WebResourceRequestedEventArgs2>() {
                    let _ = args2.RequestedSourceKind(&mut kind);
                }
                let source = match kind.0 {
                    4 => "service_worker",
                    2 => "shared_worker",
                    _ => "document",
                };
                outlook_net_note(&app, &method, &uri, source);
                Ok(())
            }));
            let mut token = 0i64;
            let _ = core.add_WebResourceRequested(&handler, &mut token);
        });
    }
    #[cfg(not(windows))]
    let _ = (app, w);
}

/// Le relevé natif d'Outlook web : structure et compte de chaque appel, les plus fréquents d'abord.
#[tauri::command]
fn outlook_web_net(net: tauri::State<OutlookNet>) -> Vec<serde_json::Value> {
    let Ok(seen) = net.0.lock() else { return Vec::new() };
    let mut rows: Vec<_> = seen.iter().collect();
    rows.sort_by(|a, b| b.1.cmp(a.1));
    rows.into_iter()
        .take(300)
        .map(|((method, host, path, action, source), count)| {
            serde_json::json!({ "method": method, "host": host, "path": path, "action": action, "source": source, "count": count })
        })
        .collect()
}

/// Outlook intégré (voie B, relevé) : Outlook web dans une fenêtre de Trame. Même profil
/// WebView2 que Teams intégré (la session Microsoft déjà ouverte sert aussi ici) et donc mêmes
/// options : WebView2 exige des options identiques pour un profil partagé. Sa page ne peut
/// appeler que `outlook_bridge_reply`. Asynchrone pour la même raison que Teams.
#[tauri::command]
async fn outlook_web_open(app: AppHandle, visible: bool, reconnect: Option<bool>) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(OUTLOOK_WEB) {
        if visible {
            unpark(&w);
        }
        if reconnect == Some(true) {
            w.eval("location.reload()").map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    let url = OUTLOOK_URL.parse::<tauri::Url>().map_err(|e| e.to_string())?;
    let profile = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("teams-web");
    let w = tauri::WebviewWindowBuilder::new(&app, OUTLOOK_WEB, tauri::WebviewUrl::External(url))
        .title(if is_trial(&app) { "Outlook · Trame (essai)" } else { "Outlook · Trame" })
        .inner_size(1100.0, 760.0)
        .visible(false)
        .data_directory(profile)
        .additional_browser_args(TEAMS_ARGS)
        .initialization_script(OUTLOOK_BRIDGE)
        .build()
        .map_err(|e| e.to_string())?;
    if let Ok(mut seen) = app.state::<OutlookNet>().0.lock() {
        seen.clear();
    }
    watch_outlook_network(&app, &w);
    if visible {
        unpark(&w);
    } else {
        park(&w);
    }
    Ok(())
}

/// Déclenche la sonde de la voie B dans la fenêtre Outlook web : la page essaie, avec sa propre
/// session, quelques lectures et n'en rend que le code de réponse (voir outlook-bridge.js). On
/// n'injecte pas de script : on appelle seulement la fonction fixe du pont.
#[tauri::command]
fn outlook_web_probe(app: AppHandle) -> Result<(), String> {
    let w = app.get_webview_window(OUTLOOK_WEB).ok_or("Outlook web n'est pas ouvert")?;
    let url = w.url().map_err(|e| e.to_string())?;
    let host = url.host_str().unwrap_or("");
    let ok = ["outlook.office.com", "outlook.office365.com", "outlook.cloud.microsoft"]
        .iter()
        .any(|h| host == *h || host.ends_with(&format!(".{h}")));
    if !ok {
        return Err("Outlook n'est pas affiché (connexion en cours ?)".into());
    }
    w.eval("window.__trameOutlookProbe && window.__trameOutlookProbe()").map_err(|e| e.to_string())
}

/// Lit la forme de l'API d'Outlook (noms de champs seulement) dans la fenêtre Outlook web.
#[tauri::command]
fn outlook_web_shape(app: AppHandle) -> Result<(), String> {
    let w = app.get_webview_window(OUTLOOK_WEB).ok_or("Outlook web n'est pas ouvert")?;
    let url = w.url().map_err(|e| e.to_string())?;
    let host = url.host_str().unwrap_or("");
    let ok = ["outlook.office.com", "outlook.office365.com", "outlook.cloud.microsoft"]
        .iter()
        .any(|h| host == *h || host.ends_with(&format!(".{h}")));
    if !ok {
        return Err("Outlook n'est pas affiché (connexion en cours ?)".into());
    }
    w.eval("window.__trameOutlookShape && window.__trameOutlookShape()").map_err(|e| e.to_string())
}

/// Auto-test de la lecture voie B dans la fenêtre Outlook web : lit la boîte et un fil et n'en
/// rend que la structure (voir outlook-bridge.js).
#[tauri::command]
fn outlook_web_selftest(app: AppHandle) -> Result<(), String> {
    let w = app.get_webview_window(OUTLOOK_WEB).ok_or("Outlook web n'est pas ouvert")?;
    let url = w.url().map_err(|e| e.to_string())?;
    let host = url.host_str().unwrap_or("");
    let ok = ["outlook.office.com", "outlook.office365.com", "outlook.cloud.microsoft"]
        .iter()
        .any(|h| host == *h || host.ends_with(&format!(".{h}")));
    if !ok {
        return Err("Outlook n'est pas affiché (connexion en cours ?)".into());
    }
    w.eval("window.__trameOutlookSelftest && window.__trameOutlookSelftest()").map_err(|e| e.to_string())
}

/// Fait exécuter une op mail (voie B) dans la fenêtre Outlook web : on n'injecte pas de script,
/// on appelle le répartiteur fixe du pont avec la commande du moteur (lecture, pièces jointes, gestes, brouillon et envoi).
#[tauri::command]
fn outlook_web_run(app: AppHandle, cmd: String) -> Result<(), String> {
    let w = app.get_webview_window(OUTLOOK_WEB).ok_or("Outlook web n'est pas ouvert")?;
    let url = w.url().map_err(|e| e.to_string())?;
    let host = url.host_str().unwrap_or("");
    let ok = ["outlook.office.com", "outlook.office365.com", "outlook.cloud.microsoft"]
        .iter()
        .any(|h| host == *h || host.ends_with(&format!(".{h}")));
    if !ok {
        return Err("Outlook n'est pas affiché (connexion en cours ?)".into());
    }
    // `cmd` est du JSON (déjà sérialisé par l'interface) : passé tel quel au répartiteur.
    w.eval(&format!("window.__trameOutlookRun && window.__trameOutlookRun({cmd})"))
        .map_err(|e| e.to_string())
}

/// Ferme la fenêtre Outlook web (le relevé s'arrête avec elle).
#[tauri::command]
fn outlook_web_close(app: AppHandle) {
    if let Some(w) = app.get_webview_window(OUTLOOK_WEB) {
        let _ = w.destroy();
    }
    if let Ok(mut seen) = app.state::<OutlookNet>().0.lock() {
        seen.clear();
    }
}

/// Le relevé d'Outlook web arrive ici ; l'interface de Trame le transmet au moteur.
/// Seule la fenêtre Outlook web peut l'envoyer.
#[tauri::command]
fn outlook_bridge_reply(window: tauri::WebviewWindow, app: AppHandle, payload: serde_json::Value) {
    if window.label() != OUTLOOK_WEB {
        return;
    }
    let _ = app.emit_to("main", "outlook-bridge-reply", payload);
}

#[tauri::command]
fn teams_web_hide(app: AppHandle) {
    if let Some(w) = app.get_webview_window(TEAMS_WEB) {
        park(&w);
    }
}

/// Whether the user can see the Teams window: on screen, or minimized to the
/// taskbar. A parked window is "shown" for Windows but sits off-screen.
#[tauri::command]
fn teams_web_visible(app: AppHandle) -> bool {
    let Some(w) = app.get_webview_window(TEAMS_WEB) else { return false };
    if dock::is_docked(&w) {
        return true;
    }
    if !w.is_visible().unwrap_or(false) {
        return false;
    }
    if w.is_minimized().unwrap_or(false) {
        return true;
    }
    w.outer_position().map(|p| p.x > -30000).unwrap_or(false)
}

/// Teams intégré turned off: close the signed-in Teams web session too.
#[tauri::command]
fn teams_web_close(app: AppHandle) {
    if let Some(w) = app.get_webview_window(TEAMS_WEB) {
        let _ = w.destroy();
    }
}

fn is_teams_host(url: &tauri::Url) -> bool {
    matches!(url.host_str(), Some(h) if h == "teams.microsoft.com" || h == "teams.cloud.microsoft" || h.ends_with(".teams.microsoft.com"))
}

/// Relay from the Trame UI: run one bridge command inside the Teams page.
#[tauri::command]
fn teams_web_eval(app: AppHandle, script: String) -> Result<(), String> {
    let w = app.get_webview_window(TEAMS_WEB).ok_or("Teams intégré n'est pas ouvert")?;
    let url = w.url().map_err(|e| e.to_string())?;
    if !is_teams_host(&url) {
        return Err("Teams n'est pas affiché (connexion en cours ?)".into());
    }
    w.eval(&script).map_err(|e| e.to_string())
}

/// Real keystrokes into the Teams page, for what Teams only does on genuine typing
/// (the @mention picker ignores events made up by a script). Only the Teams window
/// may ask, and only for itself: it can type into its own page and nothing else.
/// The keys go through WebView2's DevTools protocol, so the window can stay parked.
#[tauri::command]
fn teams_type_trusted(window: tauri::WebviewWindow, text: String) -> Result<(), String> {
    if window.label() != TEAMS_WEB {
        return Err("réservé à Teams intégré".into());
    }
    if text.is_empty() || text.chars().count() > 120 || text.chars().any(char::is_control) {
        return Err("texte refusé".into());
    }
    window
        .with_webview(move |webview| {
            #[cfg(windows)]
            unsafe {
                use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
                use windows::core::HSTRING;
                let Ok(core) = webview.controller().CoreWebView2() else { return };
                let method = HSTRING::from("Input.dispatchKeyEvent");
                for ch in text.chars() {
                    let key = ch.to_string();
                    let down = serde_json::json!({ "type": "keyDown", "key": key, "text": key, "unmodifiedText": key });
                    let up = serde_json::json!({ "type": "keyUp", "key": key });
                    for event in [down, up] {
                        let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
                        let _ = core.CallDevToolsProtocolMethod(&method, &HSTRING::from(event.to_string()), &done);
                    }
                }
            }
            #[cfg(not(windows))]
            let _ = (webview, &text);
        })
        .map_err(|e| e.to_string())
}

/// The Teams page answers here; the Trame UI forwards the answer to the engine.
#[tauri::command]
fn teams_bridge_reply(app: AppHandle, payload: serde_json::Value) {
    let _ = app.emit_to("main", "teams-bridge-reply", payload);
}

#[cfg(windows)]
fn webview_cdp_call(window: &tauri::WebviewWindow, method: &str, params: serde_json::Value) -> Result<serde_json::Value, String> {
    use std::sync::mpsc;
    use std::time::Duration;
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::HSTRING;

    let (tx, rx) = mpsc::channel::<Result<String, String>>();
    let method_owned = method.to_string();
    let params_str = params.to_string();
    window
        .with_webview(move |webview| unsafe {
            let Ok(core) = webview.controller().CoreWebView2() else {
                let _ = tx.send(Err("CoreWebView2 indisponible".into()));
                return;
            };
            let tx_cb = tx.clone();
            let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |hr, json_res| {
                if let Err(err) = hr {
                    let _ = tx_cb.send(Err(err.to_string()));
                } else {
                    let _ = tx_cb.send(Ok(json_res));
                }
                Ok(())
            }));
            if let Err(err) = core.CallDevToolsProtocolMethod(&HSTRING::from(method_owned), &HSTRING::from(params_str), &done) {
                let _ = tx.send(Err(err.to_string()));
            }
        })
        .map_err(|e| e.to_string())?;

    let raw = rx
        .recv_timeout(Duration::from_secs(10))
        .map_err(|_| "Délai dépassé lors de la lecture de la session WebView2.".to_string())??;
    serde_json::from_str(&raw).map_err(|e| e.to_string())
}

#[cfg(windows)]
fn collect_origin_storage(window: &tauri::WebviewWindow) -> Option<serde_json::Value> {
    let expr = r#"(() => {
        const read = (store) => {
            const out = [];
            for (let i = 0; i < store.length; i++) {
                const k = store.key(i);
                if (k !== null) out.push({ name: k, value: store.getItem(k) || "" });
            }
            return out;
        };
        return {
            origin: location.origin,
            userAgent: navigator.userAgent,
            localStorage: read(localStorage),
            sessionStorage: read(sessionStorage)
        };
    })()"#;
    let res = webview_cdp_call(
        window,
        "Runtime.evaluate",
        serde_json::json!({ "expression": expr, "returnByValue": true }),
    )
    .ok()?;
    res.pointer("/result/value").cloned()
}

/// Exporte explicitement la session Microsoft (cookies + stockage web) des fenêtres
/// WebView2 de Trame pour synchroniser un serveur Trame Linux MCP après saisie d'un code.
#[tauri::command]
async fn export_pairing_session(app: AppHandle) -> Result<serde_json::Value, String> {
    #[cfg(windows)]
    {
        let teams_win = app
            .get_webview_window(TEAMS_WEB)
            .ok_or_else(|| "La fenêtre Teams intégré doit être ouverte et connectée avant l'appairage.".to_string())?;

        let raw_cookies = webview_cdp_call(&teams_win, "Network.getAllCookies", serde_json::json!({}))?;
        let cookies_arr = raw_cookies
            .get("cookies")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let cookies: Vec<serde_json::Value> = cookies_arr
            .into_iter()
            .filter_map(|c| {
                let name = c.get("name")?.as_str()?;
                let domain = c.get("domain")?.as_str()?;
                let value = c.get("value").and_then(|v| v.as_str()).unwrap_or("");
                let path = c.get("path").and_then(|v| v.as_str()).unwrap_or("/");
                let mut obj = serde_json::json!({
                    "name": name,
                    "value": value,
                    "domain": domain,
                    "path": path,
                    "httpOnly": c.get("httpOnly").and_then(|v| v.as_bool()).unwrap_or(false),
                    "secure": c.get("secure").and_then(|v| v.as_bool()).unwrap_or(true),
                });
                if let Some(exp) = c.get("expires").and_then(|v| v.as_f64()) {
                    if exp > 0.0 {
                        obj["expires"] = serde_json::json!(exp);
                    }
                }
                if let Some(ss) = c.get("sameSite").and_then(|v| v.as_str()) {
                    if matches!(ss, "Strict" | "Lax" | "None") {
                        obj["sameSite"] = serde_json::json!(ss);
                    }
                }
                Some(obj)
            })
            .collect();

        let mut origins: Vec<serde_json::Value> = Vec::new();
        let mut user_agent: Option<String> = None;

        for label in [TEAMS_WEB, OUTLOOK_WEB] {
            if let Some(win) = app.get_webview_window(label) {
                if let Some(mut st) = collect_origin_storage(&win) {
                    if user_agent.is_none() {
                        user_agent = st.get("userAgent").and_then(|v| v.as_str()).map(|s| s.to_string());
                    }
                    if let Some(obj) = st.as_object_mut() {
                        obj.remove("userAgent");
                    }
                    let origin = st.get("origin").and_then(|v| v.as_str()).unwrap_or("");
                    if origin.starts_with("https://") && !origins.iter().any(|o| o.get("origin").and_then(|v| v.as_str()) == Some(origin)) {
                        origins.push(st);
                    }
                }
            }
        }

        let host = std::env::var("COMPUTERNAME").unwrap_or_else(|_| "windows".into());
        let mut out = serde_json::json!({
            "source": format!("trame-windows-{}", host),
            "cookies": cookies,
            "origins": origins,
        });
        if let Some(ua) = user_agent {
            out["userAgent"] = serde_json::json!(ua);
        }
        Ok(out)
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("La capture automatique de session WebView2 est disponible uniquement dans Trame sous Windows.".into())
    }
}

/// Windows notification requested by Trame.
/// `sound`: a Windows sound, the Trame update chime, or none for a silent toast.
#[tauri::command]
fn notify(app: AppHandle, title: String, body: String, sound: Option<String>) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    let mut toast = app.notification().builder().title(title).body(body);
    #[cfg(windows)]
    if sound.as_deref() == Some("UpdateChime") {
        toast.show().map_err(|e| e.to_string())?;
        play_update_chime();
        return Ok(());
    }
    if let Some(sound) = sound.filter(|s| !s.is_empty() && s != "off") {
        toast = toast.sound(sound);
    }
    toast.show().map_err(|e| e.to_string())
}

#[cfg(windows)]
fn play_update_chime() {
    use windows::core::PCSTR;
    use windows::Win32::Media::Audio::{PlaySoundA, SND_ASYNC, SND_MEMORY, SND_NODEFAULT, SND_SYSTEM};

    static WAVE: &[u8] = include_bytes!("../sounds/update-chime.wav");
    // SAFETY: SND_MEMORY treats the pointer as WAVE data, which stays valid during playback.
    let played = unsafe {
        PlaySoundA(PCSTR(WAVE.as_ptr()), None, SND_MEMORY | SND_ASYNC | SND_NODEFAULT | SND_SYSTEM)
    };
    if !played.as_bool() {
        eprintln!("[update] Carillon Trame non joué.");
    }
}

/// Read the saved preference even when the launch updater runs before the webview is ready.
#[cfg(windows)]
fn update_notification_sound(app: &AppHandle) -> Option<String> {
    use std::{env, fs, path::PathBuf};
    use windows::Win32::System::SystemInformation::GetLocalTime;

    let home = env::var_os("TRAME_HOME").filter(|value| !value.is_empty()).map(PathBuf::from);
    let home = home.or_else(|| {
        env::var_os("APPDATA")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .or_else(|| app.path().home_dir().ok().map(|path| path.join(".config")))
            .map(|path| path.join("Trame"))
    })?;
    let config: serde_json::Value = match fs::read_to_string(home.join("config.json")) {
        Ok(json) => serde_json::from_str(&json).ok()?,
        // The launch updater can run before the backend seeds the file.
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => serde_json::Value::Null,
        Err(_) => return None,
    };
    let ui = &config["ui"];
    if ui["notifications"].as_bool() == Some(false) {
        return None;
    }
    let sound = match ui.get("update_notification_sound") {
        // Match the backend migration when the updater reads the old config first.
        Some(value) if value.as_str() == Some("off")
            && ui["update_notification_sound_migrated"].as_bool() != Some(true) => "UpdateChime",
        Some(value) => value.as_str()?,
        None => "UpdateChime",
    };
    if !matches!(sound, "Default" | "IM" | "Mail" | "Reminder" | "SMS" | "UpdateChime") {
        return None;
    }
    if ui["notify_quiet"].as_bool() == Some(true) {
        let from = clock_minutes(&ui["notify_quiet_from"]).unwrap_or(19 * 60);
        let to = clock_minutes(&ui["notify_quiet_to"]).unwrap_or(8 * 60);
        // SAFETY: GetLocalTime takes no inputs and returns a SYSTEMTIME by value.
        let local_time = unsafe { GetLocalTime() };
        let now = local_time.wHour * 60 + local_time.wMinute;
        let quiet = if from <= to { (from..to).contains(&now) } else { now >= from || now < to };
        if quiet {
            return None;
        }
    }
    Some(sound.to_owned())
}

#[cfg(windows)]
fn clock_minutes(value: &serde_json::Value) -> Option<u16> {
    let (hours, minutes) = value.as_str()?.split_once(':')?;
    if hours.len() != 2 || minutes.len() != 2
        || !hours.bytes().chain(minutes.bytes()).all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    let hours = hours.parse::<u16>().ok()?;
    let minutes = minutes.parse::<u16>().ok()?;
    (hours < 24 && minutes < 60).then_some(hours * 60 + minutes)
}

#[cfg(windows)]
fn notify_update(app: &AppHandle, version: &str, body: &str) {
    static NOTIFIED_VERSION: Mutex<Option<String>> = Mutex::new(None);
    let Ok(mut notified) = NOTIFIED_VERSION.lock() else { return };
    if notified.as_deref() == Some(version) {
        return;
    }
    let Some(sound) = update_notification_sound(app) else { return };
    if notify(app.clone(), format!("Trame {version} est disponible"), body.to_owned(), Some(sound)).is_ok() {
        *notified = Some(version.to_owned());
    }
}

#[cfg(not(windows))]
fn notify_update(_app: &AppHandle, _version: &str, _body: &str) {}

pub(crate) fn quit(app: &AppHandle) {
    let _ = app.save_window_state(StateFlags::all());
    stop_backend(app);
    app.exit(0);
}

#[tauri::command]
async fn save_mail_eml(
    window: tauri::WebviewWindow,
    name: String,
    data: String,
) -> Result<Option<String>, String> {
    if !name.ends_with(".eml") || name.contains(['/', '\\', ':', '\0']) {
        return Err("Nom de fichier .eml invalide.".into());
    }

    tauri::async_runtime::spawn_blocking(move || {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(|_| "Contenu du mail invalide.".to_string())?;
        let mut dialog = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("Enregistrer le mail")
            .add_filter("Message électronique", &["eml"])
            .set_file_name(name);
        if let Ok(directory) = window.path().download_dir() {
            dialog = dialog.set_directory(directory);
        }
        let Some(selection) = dialog.blocking_save_file() else {
            return Ok(None);
        };
        let path = selection.into_path().map_err(|e| e.to_string())?;
        std::fs::write(&path, bytes)
            .map_err(|e| format!("Impossible d'écrire le fichier : {e}"))?;
        Ok(path.file_name().map(|name| name.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn main() {
    let context = tauri::generate_context!();
    let trial = context.config().identifier.ends_with(TRIAL_SUFFIX);
    let mut builder =
        tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)));
    // No autostart for the trial instance: it must never launch with Windows.
    if !trial {
        builder = builder.plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--minimized"])));
    }
    builder
        // The Teams web window is not restored: the plugin would bring it back visible
        // at every launch. It stays hidden unless the user asks to see it.
        .plugin(tauri_plugin_window_state::Builder::default().with_denylist(&[TEAMS_WEB, TEAMS_CALL, OUTLOOK_WEB]).build())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(Backend(Mutex::new(None)))
        .manage(OutlookNet::default())
        .manage(dock::Docked::default())
        .manage(tray::Tray::new())
        .invoke_handler(tauri::generate_handler![
            restart_backend,
            check_update,
            install_update,
            set_update_check_minutes,
            teams_web_open,
            teams_web_hide,
            teams_web_visible,
            teams_web_close,
            teams_web_eval,
            teams_bridge_reply,
            export_pairing_session,
            teams_type_trusted,
            teams_call_open,
            teams_call_show,
            teams_call_close,
            call_view_place,
            call_view_float,
            outlook_web_open,
            outlook_web_close,
            outlook_web_net,
            outlook_web_probe,
            outlook_web_shape,
            outlook_web_selftest,
            outlook_web_run,
            outlook_bridge_reply,
            notify,
            save_mail_eml,
            tray::set_tray_badge,
            tray::set_tray_status
        ])
        .setup(|app| {
            spawn_backend(app.handle());

            let mut icon = app.default_window_icon().unwrap().clone();
            if is_trial(app.handle()) {
                icon = trial_icon(&icon);
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.set_icon(icon.clone());
                }
            }
            tray::build(app, tauri::image::Image::new_owned(icon.rgba().to_vec(), icon.width(), icon.height()))?;

            tauri::async_runtime::spawn(update_on_launch(app.handle().clone()));
            tauri::async_runtime::spawn(watch_updates(app.handle().clone()));

            if std::env::args().any(|a| a == "--minimized") {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Fenêtre d'appel fermée : l'interface retire son « Appel en cours ».
            if matches!(event, WindowEvent::Destroyed) {
                dock::forget(window.app_handle(), window.label());
            }
            if matches!(event, WindowEvent::Destroyed) && window.label() == TEAMS_CALL {
                let _ = window.app_handle().emit_to("main", "teams-call-closed", ());
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Outlook web : la croix ferme vraiment la fenêtre (et le relevé). La fenêtre
                // d'appel aussi : la fermer raccroche.
                if window.label() == OUTLOOK_WEB || window.label() == TEAMS_CALL {
                    return;
                }
                api.prevent_close();
                if window.label() == TEAMS_WEB {
                    if let Some(w) = window.app_handle().get_webview_window(TEAMS_WEB) {
                        park(&w);
                    }
                    return;
                }
                let _ = window.app_handle().save_window_state(StateFlags::all());
                let _ = window.hide();
            }
        })
        .build(context)
        .expect("erreur au lancement de Trame")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                stop_backend(app);
            }
        });
}
