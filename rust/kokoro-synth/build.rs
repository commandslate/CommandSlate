// Compiles glibc_compat.c on Linux/glibc only.
//
// The prebuilt static ONNX Runtime that `ort`'s download-binaries feature
// fetches was built against glibc >= 2.38 and references __isoc23_strtol and
// friends, which the CI image's glibc 2.35 (Ubuntu 22.04) does not define.
// glibc_compat.c supplies them; its header explains the whole story.
//
// The C file guards itself with __GLIBC_PREREQ as well, so on a newer glibc it
// compiles to an empty object rather than colliding with the real symbols. The
// target check here is the cheap outer guard: on Windows and macOS there is
// nothing to build at all, and cc would otherwise need a working C toolchain on
// every host that builds this crate.
fn main() {
    println!("cargo:rerun-if-changed=glibc_compat.c");

    let target = std::env::var("TARGET").unwrap_or_default();
    if !target.contains("linux-gnu") {
        return;
    }

    cc::Build::new().file("glibc_compat.c").compile("glibc_compat");
}
