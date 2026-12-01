fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "restart_backend",
            "check_update",
            "install_update",
            "set_update_check_minutes",
            "teams_web_open",
            "teams_web_hide",
            "teams_web_visible",
            "teams_web_close",
            "teams_web_eval",
            "teams_bridge_reply",
            "teams_type_trusted",
            "outlook_web_open",
            "outlook_web_close",
            "outlook_web_net",
            "outlook_web_probe",
            "outlook_web_shape",
            "outlook_web_selftest",
            "outlook_bridge_reply",
            "notify",
            "set_tray_badge",
            "set_tray_status",
        ]),
    ))
    .expect("échec du build Tauri");
}
