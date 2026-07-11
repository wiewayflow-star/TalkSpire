// Точка входа Tauri-приложения.
// Отвечает за:
//  - системный трей (иконка меняется на "говорит" при активной передаче)
//  - глобальные push-to-talk хоткеи (работают даже без фокуса окна)
//  - минимальное потребление ресурсов: никаких таймеров/polling, только event-driven

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Emitter, Manager,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

// Идентификаторы пунктов трей-меню
const MENU_MUTE: &str = "menu_mute";
const MENU_DEAFEN: &str = "menu_deafen";
const MENU_EXIT: &str = "menu_exit";

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            let handle = app.handle().clone();

            // ---- Трей-меню ----
            let mute_item = MenuItem::with_id(app, MENU_MUTE, "Микрофон вкл/выкл", true, None::<&str>)?;
            let deafen_item = MenuItem::with_id(app, MENU_DEAFEN, "Звук вкл/выкл", true, None::<&str>)?;
            let exit_item = MenuItem::with_id(app, MENU_EXIT, "Выход", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&mute_item, &deafen_item, &exit_item])?;

            let _tray = TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .tooltip("TS3Clone — не в сети")
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    MENU_MUTE => {
                        let _ = app.emit("tray://toggle-mute", ());
                    }
                    MENU_DEAFEN => {
                        let _ = app.emit("tray://toggle-deafen", ());
                    }
                    MENU_EXIT => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .build(app)?;

            // ---- Push-to-talk глобальный хоткей: по умолчанию Ctrl+Alt+Space ----
            // Пользователь может переопределить в настройках -> событие reconfigure-ptt-shortcut
            let ptt_shortcut: Shortcut = "CmdOrCtrl+Alt+Space".parse().unwrap();
            let ptt_handle = handle.clone();
            app.global_shortcut().on_shortcut(ptt_shortcut, move |_app, _shortcut, event| {
                match event.state() {
                    ShortcutState::Pressed => {
                        let _ = ptt_handle.emit("ptt://state", true);
                    }
                    ShortcutState::Released => {
                        let _ = ptt_handle.emit("ptt://state", false);
                    }
                }
            })?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![set_tray_talking, set_tray_tooltip])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// Вызывается из фронтенда (JS) при пересечении VAD-порога или во время PTT.
/// Иконка трея переключается на "говорящую" версию — аналог синей подсветки в TS3.
#[tauri::command]
fn set_tray_talking(app: tauri::AppHandle, talking: bool) -> Result<(), String> {
    // Иконки лежат в icons/tray-idle.png и icons/tray-talking.png (добавить в tauri.conf.json -> bundle -> resources)
    let icon_path = if talking { "icons/tray-talking.png" } else { "icons/tray-idle.png" };
    if let Some(tray) = app.tray_by_id("main") {
        if let Ok(icon) = tauri::image::Image::from_path(
            app.path().resource_dir().unwrap().join(icon_path),
        ) {
            let _ = tray.set_icon(Some(icon));
        }
    }
    Ok(())
}

#[tauri::command]
fn set_tray_tooltip(app: tauri::AppHandle, text: String) -> Result<(), String> {
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some(&text));
    }
    Ok(())
}
