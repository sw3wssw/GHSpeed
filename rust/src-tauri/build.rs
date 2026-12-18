fn main() {
    println!("cargo:rerun-if-env-changed=GHSPEED_NO_MANIFEST");
    println!("cargo:rerun-if-changed=windows-app-manifest.xml");
    // 单元测试跑在非提权进程里：GHSPEED_NO_MANIFEST=1 时跳过 requireAdministrator 清单，正式构建必带。
    let no_manifest = std::env::var("GHSPEED_NO_MANIFEST").map(|v| v == "1").unwrap_or(false);
    let attrs = if no_manifest {
        tauri_build::Attributes::new()
    } else {
        let windows = tauri_build::WindowsAttributes::new()
            .app_manifest(include_str!("windows-app-manifest.xml"));
        tauri_build::Attributes::new().windows_attributes(windows)
    };
    tauri_build::try_build(attrs).expect("failed to run tauri-build");
}