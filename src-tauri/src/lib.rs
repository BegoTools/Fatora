use std::io::{Read, Write};
use std::net::TcpListener;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

struct OAuthLoopbackState {
    listener: Mutex<Option<TcpListener>>,
    active_session: Arc<AtomicU64>,
}

impl Default for OAuthLoopbackState {
    fn default() -> Self {
        Self {
            listener: Mutex::new(None),
            active_session: Arc::new(AtomicU64::new(0)),
        }
    }
}

#[tauri::command]
fn print_document(window: tauri::WebviewWindow) -> Result<(), String> {
    window.print().map_err(|error| error.to_string())
}

#[tauri::command]
fn start_oauth_loopback(state: tauri::State<'_, OAuthLoopbackState>) -> Result<String, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    state.active_session.fetch_add(1, Ordering::SeqCst);
    let mut guard = state
        .listener
        .lock()
        .map_err(|_| "oauth_listener_failed".to_string())?;
    *guard = Some(listener);
    Ok(format!("http://127.0.0.1:{port}/auth/callback"))
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") || url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("invalid_oauth_url".into());
    }

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        Command::new("powershell")
            .creation_flags(CREATE_NO_WINDOW)
            .env("FATORA_OAUTH_URL", &url)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-Command",
                "Start-Process -FilePath $env:FATORA_OAUTH_URL",
            ])
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[tauri::command]
async fn await_oauth_loopback(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, OAuthLoopbackState>,
) -> Result<String, String> {
    let session_id = state.active_session.load(Ordering::SeqCst);
    let active_session = Arc::clone(&state.active_session);
    let listener = state
        .listener
        .lock()
        .map_err(|_| "oauth_listener_failed".to_string())?
        .take()
        .ok_or_else(|| "oauth_not_started".to_string())?;

    let port = listener.local_addr().map_err(|e| e.to_string())?.port();

    let callback_url = tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        listener
            .set_nonblocking(true)
            .map_err(|_| "oauth_listener_failed".to_string())?;
        let deadline = Instant::now() + Duration::from_secs(180);

        loop {
            if active_session.load(Ordering::SeqCst) != session_id {
                return Err("oauth_cancelled".into());
            }
            if Instant::now() >= deadline {
                return Err("oauth_timeout".into());
            }

            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                    let mut buf = [0u8; 8192];
                    let bytes_read = match stream.read(&mut buf) {
                        Ok(n) => n,
                        Err(_) => continue,
                    };
                    let request = String::from_utf8_lossy(&buf[..bytes_read]);
                    let first_line = request.lines().next().unwrap_or("");
                    let mut parts = first_line.split_whitespace();
                    let method = parts.next().unwrap_or("");
                    let target = parts.next().unwrap_or("");

                    if method != "GET"
                        || (target != "/auth/callback" && !target.starts_with("/auth/callback?"))
                    {
                        let _ = stream.write_all(
                            b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                        );
                        let _ = stream.flush();
                        continue;
                    }

                    let is_error = target.contains("error=");
                    let (title_ar, title_en, desc_ar, desc_en, accent) = if is_error {
                        (
                            "لم يكتمل تسجيل الدخول",
                            "Sign-in was not completed",
                            "يمكنك إغلاق هذه النافذة والعودة إلى تطبيق Fatora.",
                            "You can close this tab and return to Fatora.",
                            "#dc2626",
                        )
                    } else {
                        (
                            "تم تسجيل الدخول بنجاح",
                            "Sign-in successful",
                            "يمكنك إغلاق هذه الصفحة والعودة إلى تطبيق Fatora الآن.",
                            "You can close this tab and return to Fatora now.",
                            "#16a34a",
                        )
                    };

                    let html = format!(
                        "<!DOCTYPE html><html lang=\"ar\" dir=\"rtl\"><head><meta charset=\"utf-8\"/><title>Fatora</title><style>body{{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}}.card{{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:32px;max-width:420px;text-align:center;box-shadow:0 10px 25px rgba(15,23,42,.06)}}h1{{margin:0 0 12px;font-size:22px;color:{accent}}}p{{margin:6px 0;color:#475569;font-size:15px;line-height:1.6}}.en{{direction:ltr;font-size:13px;color:#64748b;margin-top:12px}}</style></head><body><div class=\"card\"><h1>{title_ar}</h1><p>{desc_ar}</p><p class=\"en\">{title_en} — {desc_en}</p></div></body></html>"
                    );
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        html.len(),
                        html
                    );
                    let _ = stream.write_all(response.as_bytes());
                    let _ = stream.flush();

                    return Ok(format!("http://127.0.0.1:{port}{target}"));
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(80));
                }
                Err(_) => return Err("oauth_listener_failed".into()),
            }
        }
    })
    .await
    .map_err(|_| "oauth_listener_failed".to_string())??;

    let _ = window.unminimize();
    let _ = window.set_focus();

    Ok(callback_url)
}

#[tauri::command]
fn cancel_oauth_loopback(state: tauri::State<'_, OAuthLoopbackState>) -> Result<(), String> {
    state.active_session.fetch_add(1, Ordering::SeqCst);
    let mut guard = state
        .listener
        .lock()
        .map_err(|_| "oauth_listener_failed".to_string())?;
    *guard = None;
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AppRuntimeInfo {
    version: String,
    platform: String,
    arch: String,
    install_mode: &'static str,
    identifier: String,
}

#[tauri::command]
fn get_app_runtime_info(app: tauri::AppHandle) -> AppRuntimeInfo {
    let package_info = app.package_info();
    AppRuntimeInfo {
        version: package_info.version.to_string(),
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        install_mode: "currentUser",
        identifier: app.config().identifier.clone(),
    }
}

#[tauri::command]
fn force_close_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window.destroy().map_err(|e| e.to_string())
}

// A dead WebView2 process cannot render React's error boundary or handle
// onCloseRequested. Offer native recovery only after a confirmed process exit.
#[cfg(target_os = "windows")]
fn install_webview_recovery(app: &tauri::App) -> tauri::Result<()> {
    use std::cell::Cell;
    use tauri::Manager;
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PROCESS_FAILED_KIND,
            COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        },
        ProcessFailedEventHandler,
    };

    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };
    let handle = app.handle().clone();
    window.with_webview(move |webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else {
            return;
        };
        let prompted = Cell::new(false);
        let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            args.ProcessFailedKind(&mut kind)?;
            if !matches!(
                kind,
                COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
                    | COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
            ) || prompted.replace(true)
            {
                return Ok(());
            }
            let recovery = handle.clone();
            handle.dialog()
                .message("توقف محرك العرض في فاتورة. بعد إعادة التشغيل، راجع آخر عملية قبل تسجيلها مرة أخرى.\n\nThe display process stopped. Check your last transaction before entering it again.")
                .title("Fatora ERP")
                .kind(MessageDialogKind::Error)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "إعادة التشغيل / Restart".into(), "إغلاق / Close".into(),
                ))
                .show(move |restart| {
                    if restart {
                        recovery.request_restart();
                    } else {
                        recovery.exit(0);
                    }
                });
            Ok(())
        }));
        let mut token = 0;
        if let Err(error) = core.add_ProcessFailed(&handler, &mut token) {
            log::warn!("WebView2 recovery unavailable: {error}");
        }
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(OAuthLoopbackState::default())
        .invoke_handler(tauri::generate_handler![
            print_document,
            start_oauth_loopback,
            open_external_url,
            await_oauth_loopback,
            cancel_oauth_loopback,
            get_app_runtime_info,
            force_close_window
        ])
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            #[cfg(target_os = "windows")]
            if let Err(error) = install_webview_recovery(app) {
                log::warn!("WebView2 recovery unavailable: {error}");
            }
            #[cfg(desktop)]
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;

            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
