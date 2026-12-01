fn main() {
    // tauri-build only watches tauri.conf.json (and ACL/config files), so a change
    // to just the icon set would not rerun this script: the Windows resource icon
    // and the embedded tray bytes would stay on the old artwork. Watch the whole
    // icons directory explicitly.
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
