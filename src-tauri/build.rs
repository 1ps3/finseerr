// Drop-in src-tauri/build.rs for compiling macos_window.m with ARC + AppKit
// Add to src-tauri/Cargo.toml:
//   [target.'cfg(target_os = "macos")'.build-dependencies]
//   cc = "1"

fn main() {
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rerun-if-changed=src/macos_window.m");
        cc::Build::new()
            .file("src/macos_window.m")
            .flag("-fobjc-arc")
            .compile("macos_window");
        println!("cargo:rustc-link-lib=framework=AppKit");
    }
    tauri_build::build()
}
