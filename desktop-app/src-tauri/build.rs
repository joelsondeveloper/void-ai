fn main() {
    // Only the commands listed here exist for a page, and each needs a permission in capabilities/.
    let manifest = tauri_build::AppManifest::new().commands(&["report"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("tauri-build failed");
}
