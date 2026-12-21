//! The app's own wslc session, `latent-studio`.
//!
//! wslc keeps images, containers and volumes per session; each session has its own VM and storage
//! (a VHD). Without `--session`, wslc uses the user's default session (`wslc-cli-<user>`), the one
//! their own `wslc` commands use. This app keeps its backend apart from that in a session of its
//! own, stored in the app's local data folder (`<local app data>/wslc/session`).
//!
//! The wslc CLI only opens sessions that exist (`--session <name>`); it cannot create a named one.
//! Sessions are created with the WSL Containers SDK (`wslcsdk.dll`, embedded in the app at build
//! time, see `build.rs`). The session lives while a process holds it: this app from the first
//! wslc operation until it quits, and each wslc command it runs (`wslc --session latent-studio ...`).
//! wslc stops the session's VM by itself when nothing runs in it for a while.

use std::path::{Path, PathBuf};

pub const SESSION_NAME: &str = "latent-studio";

/// How the session was opened
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(windows), allow(dead_code))]
pub enum Opened {
    /// This app created it now
    Created,
    /// This app held it already
    Held,
    /// Another process holds a session by this name (a wslc command left running by an earlier run
    /// of the app): the CLI can use it, but it ends when that process ends
    Elsewhere,
}

pub struct Session {
    /// The session's storage (its VHD): `<local app data>/wslc/session`
    storage: PathBuf,
    /// Where the embedded SDK is written to be loaded: `<local app data>/wslc/sdk`
    #[cfg_attr(not(windows), allow(dead_code))]
    sdk_dir: PathBuf,
    #[cfg(windows)]
    worker: std::sync::Mutex<Option<std::sync::mpsc::Sender<sdk::Request>>>,
}

impl Session {
    /// `local_dir`: the app's local data folder
    pub fn new(local_dir: &Path) -> Self {
        let wslc = local_dir.join("wslc");
        Self {
            storage: wslc.join("session"),
            sdk_dir: wslc.join("sdk"),
            #[cfg(windows)]
            worker: std::sync::Mutex::new(None),
        }
    }

    pub fn storage_dir(&self) -> &Path {
        &self.storage
    }

    /// Creates the session unless it is open already
    #[cfg(windows)]
    pub async fn ensure(&self) -> Result<Opened, String> {
        let (reply, answer) = tokio::sync::oneshot::channel();
        self.send(sdk::Request::Ensure(reply))?;
        answer.await.map_err(|_| "The wslc session thread stopped".to_string())?
    }

    #[cfg(not(windows))]
    pub async fn ensure(&self) -> Result<Opened, String> {
        Err("wslc sessions need Windows".into())
    }

    /// Ends the session, if this app holds it: its VM stops and the containers in it end
    pub async fn terminate(&self) {
        #[cfg(windows)]
        {
            if self.worker.lock().unwrap().is_none() {
                return;
            }
            let (reply, answer) = tokio::sync::oneshot::channel();
            if self.send(sdk::Request::Terminate(reply)).is_ok() {
                let _ = answer.await;
            }
        }
    }

    /// Removes the session's storage (all images, containers and volumes in it). Call after `terminate`.
    pub fn remove_storage(&self) -> Result<(), String> {
        match std::fs::remove_dir_all(&self.storage) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("Could not remove {}: {e}", self.storage.display())),
        }
    }

    /// Requests go to one thread that keeps the session: COM objects stay on the thread that made them
    #[cfg(windows)]
    fn send(&self, request: sdk::Request) -> Result<(), String> {
        let mut worker = self.worker.lock().unwrap();
        if worker.is_none() {
            let (sender, receiver) = std::sync::mpsc::channel();
            let storage = self.storage.clone();
            let sdk_dir = self.sdk_dir.clone();
            std::thread::Builder::new()
                .name("wslc-session".into())
                .spawn(move || sdk::run(receiver, storage, sdk_dir))
                .map_err(|e| e.to_string())?;
            *worker = Some(sender);
        }
        worker.as_ref().unwrap().send(request).map_err(|_| "The wslc session thread stopped".to_string())
    }
}

/// Settings of the session: like wslc's default session (all logical processors, half of the memory,
/// storage that grows up to 1 TB, GPU)
#[cfg_attr(not(windows), allow(dead_code))]
pub mod limits {
    pub const MAX_STORAGE_BYTES: u64 = 1024 * 1024 * 1024 * 1024;

    pub fn cpu_count() -> u32 {
        std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(2)
    }

    /// Half of `total_bytes`, in MB
    pub fn memory_mb(total_bytes: u64) -> u32 {
        (total_bytes / (2 * 1024 * 1024)).clamp(2048, u32::MAX as u64) as u32
    }
}

/// What a failed SDK call returned, for the user
#[cfg_attr(not(windows), allow(dead_code))]
pub fn describe_error(hresult: i32, message: Option<String>) -> String {
    let code = hresult as u32;
    let hint = match code {
        // WSLC_E_SDK_UPDATE_NEEDED
        0x8004_060B => Some("The installed WSL is newer than this app's WSL Containers SDK. Update the app"),
        // WSLC_E_RUNTIME_UPDATE_NEEDED
        0x8004_0615 => Some("Update WSL (wsl --update)"),
        // REGDB_E_CLASSNOTREG: the WSL package is not installed
        0x8004_0154 => Some("WSL is not installed or too old. Install or update WSL (wsl --update)"),
        // E_ACCESSDENIED: a session by this name belongs to another Windows user
        0x8007_0005 => Some("Access denied. Another Windows user may have a session named latent-studio"),
        _ => None,
    };
    let mut text = format!("Could not create the wslc session \"{SESSION_NAME}\" (0x{code:08X})");
    if let Some(message) = message.map(|m| m.trim().to_string()).filter(|m| !m.is_empty()) {
        text.push_str(&format!(": {message}"));
    }
    if let Some(hint) = hint {
        text.push_str(&format!(". {hint}"));
    }
    text
}

#[cfg(windows)]
mod sdk {
    //! wslcsdk.dll, loaded at run time. Only the session functions are used.

    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::sync::mpsc::Receiver;

    use tokio::sync::oneshot;
    use windows_sys::Win32::Foundation::{HANDLE, HMODULE, WAIT_OBJECT_0};
    use windows_sys::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, COINIT_MULTITHREADED};
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_WITH_ALTERED_SEARCH_PATH};
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    use windows_sys::Win32::System::Threading::WaitForSingleObject;

    use super::{describe_error, limits, Opened, SESSION_NAME};

    pub enum Request {
        Ensure(oneshot::Sender<Result<Opened, String>>),
        Terminate(oneshot::Sender<()>),
    }

    type Hresult = i32;
    type SessionHandle = *mut c_void;
    /// HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS)
    const ALREADY_EXISTS: Hresult = 0x8007_00B7_u32 as i32;
    const FEATURE_ENABLE_GPU: i32 = 0x4;
    const COMPONENT_VIRTUAL_MACHINE_PLATFORM: u32 = 1;
    const COMPONENT_WSL_PACKAGE: u32 = 2;
    const COMPONENT_SDK_NEEDS_UPDATE: u32 = 4;

    /// `WslcSessionSettings`: 80 opaque bytes, aligned to 8
    #[repr(C, align(8))]
    struct SessionSettings([u8; 80]);

    #[repr(C)]
    struct VhdRequirements {
        name: *const u8,
        size_bytes: u64,
        vhd_type: i32,
        flags: i32,
        uid: u32,
        gid: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct Version {
        major: u32,
        minor: u32,
        revision: u32,
    }

    type InitSettings = unsafe extern "system" fn(*const u16, *const u16, *mut SessionSettings) -> Hresult;
    type SetNumber = unsafe extern "system" fn(*mut SessionSettings, u32) -> Hresult;
    type SetVhd = unsafe extern "system" fn(*mut SessionSettings, *const VhdRequirements) -> Hresult;
    type SetFeatures = unsafe extern "system" fn(*mut SessionSettings, i32) -> Hresult;
    type Create = unsafe extern "system" fn(*mut SessionSettings, *mut SessionHandle, *mut *mut u16) -> Hresult;
    type TerminationEvent = unsafe extern "system" fn(SessionHandle, *mut HANDLE) -> Hresult;
    type OnSession = unsafe extern "system" fn(SessionHandle) -> Hresult;
    type MissingComponents = unsafe extern "system" fn(*mut u32) -> Hresult;
    type GetVersion = unsafe extern "system" fn(*mut Version) -> Hresult;

    struct Api {
        init_settings: InitSettings,
        set_cpu: SetNumber,
        set_memory: SetNumber,
        set_vhd: SetVhd,
        set_features: SetFeatures,
        create: Create,
        termination_event: TerminationEvent,
        terminate: OnSession,
        release: OnSession,
        missing_components: MissingComponents,
        version: GetVersion,
    }

    #[cfg(wslcsdk_embedded)]
    const DLL: Option<(&[u8], &[u8])> = Some((include_bytes!(env!("WSLCSDK_DLL")), include_bytes!(env!("WSLCSDK_NOTICE"))));
    #[cfg(not(wslcsdk_embedded))]
    const DLL: Option<(&[u8], &[u8])> = None;

    fn wide(text: &std::ffi::OsStr) -> Vec<u16> {
        text.encode_wide().chain(std::iter::once(0)).collect()
    }

    /// Writes the embedded DLL (when the file there differs) and loads it
    fn load(sdk_dir: &Path) -> Result<Api, String> {
        let (dll, notice) = DLL.ok_or("This build of the app does not include the WSL Containers SDK (wslcsdk.dll)")?;
        std::fs::create_dir_all(sdk_dir).map_err(|e| e.to_string())?;
        let path = sdk_dir.join("wslcsdk.dll");
        if std::fs::read(&path).ok().as_deref() != Some(dll) {
            std::fs::write(&path, dll).map_err(|e| format!("Could not write {}: {e}", path.display()))?;
        }
        let _ = std::fs::write(sdk_dir.join("NOTICE.txt"), notice);

        let module: HMODULE = unsafe { LoadLibraryExW(wide(path.as_os_str()).as_ptr(), std::ptr::null_mut(), LOAD_WITH_ALTERED_SEARCH_PATH) };
        if module.is_null() {
            return Err(format!("Could not load {}: {}", path.display(), std::io::Error::last_os_error()));
        }
        macro_rules! function {
            ($name:literal, $type:ty) => {{
                let address = unsafe { GetProcAddress(module, concat!($name, "\0").as_ptr()) };
                let address = address.ok_or(concat!("wslcsdk.dll has no ", $name))?;
                // SAFETY: the signatures follow wslcsdk.h of the SDK version that fetch-wslcsdk.mjs pins
                unsafe { std::mem::transmute::<unsafe extern "system" fn() -> isize, $type>(address) }
            }};
        }
        Ok(Api {
            init_settings: function!("WslcInitSessionSettings", InitSettings),
            set_cpu: function!("WslcSetSessionSettingsCpuCount", SetNumber),
            set_memory: function!("WslcSetSessionSettingsMemory", SetNumber),
            set_vhd: function!("WslcSetSessionSettingsVhd", SetVhd),
            set_features: function!("WslcSetSessionSettingsFeatureFlags", SetFeatures),
            create: function!("WslcCreateSession", Create),
            termination_event: function!("WslcGetSessionTerminationEvent", TerminationEvent),
            terminate: function!("WslcTerminateSession", OnSession),
            release: function!("WslcReleaseSession", OnSession),
            missing_components: function!("WslcGetMissingComponents", MissingComponents),
            version: function!("WslcGetVersion", GetVersion),
        })
    }

    fn total_memory() -> u64 {
        let mut status: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
        status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if unsafe { GlobalMemoryStatusEx(&mut status) } != 0 {
            status.ullTotalPhys
        } else {
            8 * 1024 * 1024 * 1024
        }
    }

    struct Held {
        handle: SessionHandle,
        ended: HANDLE,
    }

    struct State {
        storage: PathBuf,
        sdk_dir: PathBuf,
        api: Option<Api>,
        held: Option<Held>,
    }

    impl State {
        fn api(&mut self) -> Result<&Api, String> {
            if self.api.is_none() {
                self.api = Some(load(&self.sdk_dir)?);
            }
            Ok(self.api.as_ref().unwrap())
        }

        fn ensure(&mut self) -> Result<Opened, String> {
            if let Some(held) = &self.held {
                let ended = !held.ended.is_null() && unsafe { WaitForSingleObject(held.ended, 0) } == WAIT_OBJECT_0;
                if !ended {
                    return Ok(Opened::Held);
                }
                self.release();
            }
            let storage = wide(self.storage.as_os_str());
            let name = wide(std::ffi::OsStr::new(SESSION_NAME));
            let api = self.api()?;
            unsafe {
                let mut missing = 0u32;
                if (api.missing_components)(&mut missing) == 0 && missing != 0 {
                    return Err(if missing & COMPONENT_SDK_NEEDS_UPDATE != 0 {
                        "The installed WSL is newer than this app's WSL Containers SDK. Update the app".into()
                    } else if missing & (COMPONENT_WSL_PACKAGE | COMPONENT_VIRTUAL_MACHINE_PLATFORM) != 0 {
                        "WSL or the Virtual Machine Platform is not installed. Run: wsl --install --no-distribution".into()
                    } else {
                        format!("WSL components are missing (0x{missing:x})")
                    });
                }
                let mut version = Version::default();
                let _ = (api.version)(&mut version);

                let mut settings = SessionSettings([0; 80]);
                let result = (api.init_settings)(name.as_ptr(), storage.as_ptr(), &mut settings);
                if result != 0 {
                    return Err(describe_error(result, None));
                }
                let result = (api.set_cpu)(&mut settings, limits::cpu_count());
                if result != 0 {
                    return Err(describe_error(result, None));
                }
                let result = (api.set_memory)(&mut settings, limits::memory_mb(total_memory()));
                if result != 0 {
                    return Err(describe_error(result, None));
                }
                let vhd = VhdRequirements {
                    name: std::ptr::null(),
                    size_bytes: limits::MAX_STORAGE_BYTES,
                    vhd_type: 0,
                    flags: 0,
                    uid: 0,
                    gid: 0,
                };
                let result = (api.set_vhd)(&mut settings, &vhd);
                if result != 0 {
                    return Err(describe_error(result, None));
                }
                let result = (api.set_features)(&mut settings, FEATURE_ENABLE_GPU);
                if result != 0 {
                    return Err(describe_error(result, None));
                }

                let mut handle: SessionHandle = std::ptr::null_mut();
                let mut message: *mut u16 = std::ptr::null_mut();
                let result = (api.create)(&mut settings, &mut handle, &mut message);
                let text = (!message.is_null()).then(|| {
                    let length = (0..).take_while(|&i| *message.add(i) != 0).count();
                    let text = String::from_utf16_lossy(std::slice::from_raw_parts(message, length));
                    CoTaskMemFree(message as *const c_void);
                    text
                });
                if result == ALREADY_EXISTS {
                    return Ok(Opened::Elsewhere);
                }
                if result != 0 || handle.is_null() {
                    let mut error = describe_error(result, text);
                    if version.major > 0 {
                        error.push_str(&format!(" (WSL {}.{}.{})", version.major, version.minor, version.revision));
                    }
                    return Err(error);
                }
                let mut ended: HANDLE = std::ptr::null_mut();
                if (api.termination_event)(handle, &mut ended) != 0 {
                    ended = std::ptr::null_mut();
                }
                self.held = Some(Held { handle, ended });
            }
            Ok(Opened::Created)
        }

        fn release(&mut self) {
            if let (Some(held), Some(api)) = (self.held.take(), self.api.as_ref()) {
                unsafe { (api.release)(held.handle) };
            }
        }

        fn terminate(&mut self) {
            if let (Some(held), Some(api)) = (self.held.as_ref(), self.api.as_ref()) {
                unsafe { (api.terminate)(held.handle) };
            }
            self.release();
        }
    }

    /// The session thread: COM in the multithreaded apartment, one request at a time
    pub fn run(requests: Receiver<Request>, storage: PathBuf, sdk_dir: PathBuf) {
        unsafe { CoInitializeEx(std::ptr::null(), COINIT_MULTITHREADED as u32) };
        let mut state = State { storage, sdk_dir, api: None, held: None };
        while let Ok(request) = requests.recv() {
            match request {
                Request::Ensure(reply) => {
                    let _ = reply.send(state.ensure());
                }
                Request::Terminate(reply) => {
                    state.terminate();
                    let _ = reply.send(());
                }
            }
        }
        state.release();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn storage_in_the_local_folder() {
        let session = Session::new(Path::new("/local"));
        assert_eq!(session.storage_dir(), Path::new("/local/wslc/session"));
    }

    #[test]
    fn half_of_the_memory() {
        assert_eq!(limits::memory_mb(32 * 1024 * 1024 * 1024), 16 * 1024);
        assert_eq!(limits::memory_mb(1024), 2048);
        assert!(limits::cpu_count() >= 1);
    }

    #[test]
    fn errors_name_the_session_and_a_hint() {
        let text = describe_error(0x8004_0615_u32 as i32, Some(" too old \n".into()));
        assert!(text.contains("\"latent-studio\" (0x80040615): too old. Update WSL"), "{text}");
        assert_eq!(describe_error(1, None), "Could not create the wslc session \"latent-studio\" (0x00000001)");
    }

    #[test]
    fn removing_missing_storage_is_fine() {
        let dir = tempfile::tempdir().unwrap();
        let session = Session::new(dir.path());
        session.remove_storage().unwrap();
        std::fs::create_dir_all(session.storage_dir()).unwrap();
        std::fs::write(session.storage_dir().join("storage.vhdx"), "x").unwrap();
        session.remove_storage().unwrap();
        assert!(!session.storage_dir().exists());
    }
}
