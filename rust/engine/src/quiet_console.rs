// A console with no window for the engine, on Windows.
//
// The app starts the engine detached, so it has no console. Windows then
// gives every console program the engine starts (git, each agent's CLI, gh)
// a console of its own, and a window with it: one flashes on the operator's
// screen for each. With a console of its own that has no window, the engine's
// children share it and none is opened.
//
// The same detached start makes the engine ignore Ctrl-C, which its children
// inherit; `take` turns that back off before any is started.
//
// Only Windows 11 24H2 and later can make one (`AllocConsoleWithOptions`),
// so it is looked up by name: an older Windows is left as it was.

/// Gives this process a console with no window when it has none. Never fails:
/// where it cannot be done, nothing changes.
#[cfg(not(windows))]
pub fn take() {}

#[cfg(windows)]
pub fn take() {
    use std::ffi::c_void;

    /// `ALLOC_CONSOLE_OPTIONS`, with `ALLOC_CONSOLE_MODE_NO_WINDOW` as its mode.
    #[repr(C)]
    struct Options {
        mode: i32,
        use_show_window: i32,
        show_window: u16,
    }
    const NO_WINDOW: i32 = 2;
    type AllocWithOptions = unsafe extern "system" fn(*const Options, *mut i32) -> i32;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetConsoleWindow() -> *mut c_void;
        fn GetConsoleCP() -> u32;
        fn GetModuleHandleW(name: *const u16) -> *mut c_void;
        fn GetProcAddress(module: *mut c_void, name: *const u8) -> *mut c_void;
        fn SetConsoleCtrlHandler(handler: *const c_void, add: i32) -> i32;
    }

    unsafe {
        // A detached start leaves Ctrl-C ignored, and every child inherits that: a terminal
        // could then never interrupt what runs in it. Heeding it here gives the children it back.
        let _ = SetConsoleCtrlHandler(std::ptr::null(), 0);
        // Started from a terminal, it has that one, and its children share it already.
        if GetConsoleCP() != 0 || !GetConsoleWindow().is_null() {
            return;
        }
        let kernel32: Vec<u16> = "kernel32.dll\0".encode_utf16().collect();
        let module = GetModuleHandleW(kernel32.as_ptr());
        if module.is_null() {
            return;
        }
        let found = GetProcAddress(module, b"AllocConsoleWithOptions\0".as_ptr());
        if found.is_null() {
            return;
        }
        let alloc: AllocWithOptions = std::mem::transmute(found);
        let options = Options { mode: NO_WINDOW, use_show_window: 0, show_window: 0 };
        let mut result = 0i32;
        let _ = alloc(&options, &mut result);
    }
}
