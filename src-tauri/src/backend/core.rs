//! The backend's lifecycle: setup, start, stop and removal of ComfyUI in wslc.
//!
//! Independent of Tauri: status changes and log lines go to a callback, so the whole flow can
//! be run in tests with a Docker-compatible CLI in place of wslc.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tokio::sync::{watch, Mutex as AsyncMutex, Notify};

use super::plan::{self, HostPaths};
use super::process::{self, Wslc};
use super::session::{Opened, Session, SESSION_NAME};
use super::settings::{BackendSettings, SavedBackend, SetupState};
use crate::output::OutputDir;

const LOG_LINES: usize = 3000;
const START_TIMEOUT: Duration = Duration::from_secs(600);
const STOP_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    /// wslc was not found
    Unsupported,
    /// Setup has not run, or has to run again
    NeedsSetup,
    SettingUp,
    Stopped,
    Starting,
    Running,
    Stopping,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendStatus {
    pub phase: Phase,
    /// Why setup is needed, the last error, or what is happening
    pub message: String,
    /// ComfyUI's URL while running
    pub url: Option<String>,
}

pub enum BackendEvent {
    Status(BackendStatus),
    Log(String),
}

pub type EventSink = Arc<dyn Fn(BackendEvent) + Send + Sync>;

/// Size of a folder in the volumes (`plan::STORAGE_FOLDERS`)
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderUsage {
    pub id: &'static str,
    pub bytes: u64,
    pub removable: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageUsage {
    pub folders: Vec<FolderUsage>,
    /// What the session's storage (its VHD) takes on the Windows disk
    pub disk_bytes: Option<u64>,
    pub disk_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendInfo {
    pub status: BackendStatus,
    pub settings: BackendSettings,
    pub wslc: Option<String>,
    pub data_dir: String,
    /// The wslc session the backend runs in (None: wslc's default session)
    pub session: Option<String>,
    /// A setup ran (it may be out of date, or in wslc's default session): there is something to uninstall
    pub has_setup: bool,
    pub output_dir: String,
    /// The output folder the running ComfyUI saves to (it was mounted when it started)
    pub mounted_output_dir: Option<String>,
    /// The models folder in use: the chosen one or the default
    pub models_dir: String,
    pub default_models_dir: String,
    /// The models folder the running ComfyUI reads (mounted when it started)
    pub mounted_models_dir: Option<String>,
    pub logs: Vec<String>,
}

/// The running ComfyUI container
struct RunHandle {
    kill: Arc<Notify>,
    exited: watch::Receiver<bool>,
}

struct Shared {
    status: BackendStatus,
    logs: VecDeque<String>,
    run: Option<RunHandle>,
    /// The output and models folders mounted into the running container
    mounted_output: Option<PathBuf>,
    mounted_models: Option<PathBuf>,
    setup_cancel: Option<Arc<Notify>>,
    /// Set by stop, so an exit is not reported as a crash
    stopping: bool,
    /// A container left running by an earlier run of the app (the app quit without stopping it):
    /// running, but without a wslc process of this app
    adopted: bool,
}

pub struct Backend {
    data_dir: PathBuf,
    /// For the image's build files, removed after the build
    cache_dir: PathBuf,
    output: Arc<OutputDir>,
    /// `<Documents>/LatentStudio/Models`, used when no models folder is chosen
    default_models: PathBuf,
    home: PathBuf,
    wslc: Option<PathBuf>,
    /// The app's own wslc session (None: wslc's default session, as in tests with Docker)
    session: Option<Arc<Session>>,
    sink: EventSink,
    shared: Arc<Mutex<Shared>>,
    /// One of setup, start, stop and remove at a time
    operation: AsyncMutex<()>,
    /// The user chose to quit and leave ComfyUI running
    keep_on_exit: AtomicBool,
}

impl Backend {
    /// `home`: the app's folder in the user's documents, for the default models folder and the config.
    /// `cache_dir`: the app's cache folder, for the image's build files.
    pub fn new(
        data_dir: PathBuf,
        home: PathBuf,
        cache_dir: PathBuf,
        output: Arc<OutputDir>,
        wslc: Option<PathBuf>,
        session: Option<Arc<Session>>,
        sink: EventSink,
    ) -> Self {
        remove_old_build_dir(&home);
        let backend = Self {
            data_dir,
            cache_dir,
            output,
            default_models: home.join("Models"),
            home,
            wslc,
            session,
            sink,
            shared: Arc::new(Mutex::new(Shared {
                status: BackendStatus { phase: Phase::Unsupported, message: String::new(), url: None },
                logs: VecDeque::new(),
                run: None,
                mounted_output: None,
                mounted_models: None,
                setup_cancel: None,
                stopping: false,
                adopted: false,
            })),
            keep_on_exit: AtomicBool::new(false),
            operation: AsyncMutex::new(()),
        };
        let status = backend.idle_status(String::new());
        backend.shared.lock().unwrap().status = status;
        backend
    }

    pub fn output_dir(&self) -> PathBuf {
        self.output.get()
    }

    /// The models folder in use
    pub fn models_dir(&self) -> PathBuf {
        self.saved().settings.models_dir_or(&self.default_models)
    }

    /// Creates the default models folder with ComfyUI's subfolders, when it is the one in use
    pub fn ensure_default_models_dir(&self) -> Result<(), String> {
        if self.models_dir() == self.default_models {
            plan::create_model_folders(&self.default_models)?;
        }
        Ok(())
    }

    /// Chooses the models folder (None: the default). The running ComfyUI keeps the old one until it restarts.
    pub fn set_models_dir(&self, dir: Option<String>) -> Result<(), String> {
        let dir = dir.map(|d| d.trim().to_string()).filter(|d| !d.is_empty());
        let dir = dir.filter(|d| Path::new(d) != self.default_models);
        let mut saved = self.saved();
        saved.settings.models_dir = dir;
        saved.settings.validate()?;
        saved.save(&self.data_dir)?;
        self.ensure_default_models_dir()
    }

    fn config_dir(&self) -> PathBuf {
        self.home.join("Config")
    }

    fn saved(&self) -> SavedBackend {
        SavedBackend::load(&self.data_dir)
    }

    pub fn info(&self) -> BackendInfo {
        let shared = self.shared.lock().unwrap();
        BackendInfo {
            status: shared.status.clone(),
            settings: self.saved().settings,
            wslc: self.wslc.as_ref().map(|p| p.to_string_lossy().into_owned()),
            data_dir: self.data_dir.to_string_lossy().into_owned(),
            session: self.session.as_ref().map(|_| SESSION_NAME.to_string()),
            has_setup: self.saved().setup.is_some(),
            output_dir: self.output_dir().to_string_lossy().into_owned(),
            mounted_output_dir: shared.mounted_output.as_ref().map(|p| p.to_string_lossy().into_owned()),
            models_dir: self.models_dir().to_string_lossy().into_owned(),
            default_models_dir: self.default_models.to_string_lossy().into_owned(),
            mounted_models_dir: shared.mounted_models.as_ref().map(|p| p.to_string_lossy().into_owned()),
            logs: shared.logs.iter().cloned().collect(),
        }
    }

    pub fn status(&self) -> BackendStatus {
        self.shared.lock().unwrap().status.clone()
    }

    /// Status when nothing is running: unsupported, needs setup, or stopped
    fn idle_status(&self, message: String) -> BackendStatus {
        if self.wslc.is_none() {
            return BackendStatus {
                phase: Phase::Unsupported,
                message: "WSL Containers (wslc.exe) was not found. Install or update WSL.".into(),
                url: None,
            };
        }
        match self.setup_needed(&self.saved()) {
            Some(reason) => BackendStatus {
                phase: Phase::NeedsSetup,
                message: if message.is_empty() { reason.into() } else { message },
                url: None,
            },
            None => BackendStatus { phase: Phase::Stopped, message, url: None },
        }
    }

    fn set_status(&self, status: BackendStatus) {
        self.shared.lock().unwrap().status = status.clone();
        (self.sink)(BackendEvent::Status(status));
    }

    fn set_phase(&self, phase: Phase, message: impl Into<String>) {
        self.set_status(BackendStatus { phase, message: message.into(), url: None });
    }

    fn logger(&self) -> impl Fn(String) + Clone + Send + 'static {
        let shared = self.shared.clone();
        let sink = self.sink.clone();
        move |line: String| {
            {
                let mut shared = shared.lock().unwrap();
                if shared.logs.len() >= LOG_LINES {
                    shared.logs.pop_front();
                }
                shared.logs.push_back(line.clone());
            }
            sink(BackendEvent::Log(line));
        }
    }

    /// wslc.exe, if it was found
    pub fn wslc_path(&self) -> Option<PathBuf> {
        self.wslc.clone()
    }

    fn wslc(&self) -> Result<&PathBuf, String> {
        self.wslc.as_ref().ok_or_else(|| "WSL Containers (wslc.exe) was not found".to_string())
    }

    /// The session the backend is installed in: "latent-studio", or "" for wslc's default session
    fn session_name(&self) -> &'static str {
        if self.session.is_some() {
            SESSION_NAME
        } else {
            ""
        }
    }

    fn setup_needed(&self, saved: &SavedBackend) -> Option<&'static str> {
        saved.setup_needed(&plan::image_tag(), self.session_name())
    }

    /// The last setup, if it was in the session in use
    fn current_setup(&self, saved: &SavedBackend) -> Option<SetupState> {
        saved.setup.clone().filter(|s| s.session == self.session_name())
    }

    /// wslc in the app's session; creates the session when it is not open
    async fn cli(&self) -> Result<Wslc, String> {
        let exe = self.wslc()?.clone();
        let Some(session) = &self.session else {
            return Ok(Wslc::new(exe, None));
        };
        match session.ensure().await? {
            Opened::Created => self.logger()(format!(
                "Opened the wslc session {SESSION_NAME} (storage: {})",
                session.storage_dir().display()
            )),
            Opened::Held => {}
            Opened::Elsewhere => {
                self.logger()(format!("The wslc session {SESSION_NAME} is open in another process; using it"))
            }
        }
        Ok(Wslc::new(exe, Some(SESSION_NAME)))
    }

    /// wslc in the app's session, without creating it (for a container that runs in it already)
    fn cli_existing(&self) -> Option<Wslc> {
        let session = self.session.as_ref().map(|_| SESSION_NAME);
        self.wslc.clone().map(|exe| Wslc::new(exe, session))
    }

    fn is_busy(&self) -> bool {
        !matches!(self.status().phase, Phase::Unsupported | Phase::NeedsSetup | Phase::Stopped)
    }

    pub fn save_settings(&self, settings: BackendSettings) -> Result<(), String> {
        settings.validate()?;
        let mut saved = self.saved();
        saved.settings = settings;
        saved.save(&self.data_dir)?;
        if !self.is_busy() {
            self.set_status(self.idle_status(String::new()));
        }
        Ok(())
    }

    /// Builds the image if needed, then installs ComfyUI and its packages
    pub async fn setup(&self) -> Result<(), String> {
        let _operation = self.operation.lock().await;
        if self.is_busy() {
            return Err("Stop ComfyUI before running setup".into());
        }
        self.wslc()?;
        let saved = self.saved();
        saved.settings.validate()?;
        let new_venv = plan::venv_volume(&plan::image_tag(), saved.settings.torch);
        let installed_venv = self.current_setup(&saved).map(|s| s.venv_volume);
        let cancel = Arc::new(Notify::new());
        self.shared.lock().unwrap().setup_cancel = Some(cancel.clone());
        self.set_phase(Phase::SettingUp, "Preparing the container image");

        let result = tokio::select! {
            result = self.run_setup(saved) => result,
            _ = cancel.notified() => Err("Setup was cancelled".to_string()),
        };
        self.shared.lock().unwrap().setup_cancel = None;
        let log = self.logger();
        match &result {
            Ok(()) => log("Setup finished".into()),
            Err(error) => {
                log(format!("Setup failed: {error}"));
                // A cancelled run leaves the container behind; the download cache and a new venv go too,
                // so a setup that is not run again does not keep several GB in WSL
                log("Removing temporary files".into());
                let wslc = self.cli_existing().expect("wslc was found");
                for args in plan::cleanup_after_failed_setup(&new_venv, installed_venv.as_deref()) {
                    if !process::run_quiet(&wslc, &args).await {
                        log(format!("(not removed: {})", process::describe(&args)));
                    }
                }
            }
        }
        self.set_status(self.idle_status(result.clone().err().unwrap_or_default()));
        result
    }

    pub fn cancel_setup(&self) {
        if let Some(cancel) = &self.shared.lock().unwrap().setup_cancel {
            cancel.notify_one();
        }
    }

    async fn run_setup(&self, mut saved: SavedBackend) -> Result<(), String> {
        let log = self.logger();
        let wslc = &self.cli().await?;
        let tag = plan::image_tag();
        let image = plan::image_ref(&tag);

        if process::run_quiet(wslc, &["image".into(), "inspect".into(), image.clone()]).await {
            log(format!("Image {image} is already built"));
        } else {
            // The build files only matter during the build: the app's cache folder, removed after
            let context = self.cache_dir.join("wslc-build");
            std::fs::create_dir_all(&context).map_err(|e| e.to_string())?;
            std::fs::write(context.join("Dockerfile"), plan::dockerfile()).map_err(|e| e.to_string())?;
            let status = process::run_logged(wslc, &plan::build_args(&tag, &context), log.clone()).await;
            let _ = std::fs::remove_dir_all(&context);
            let status = status?;
            if !status.success() {
                return Err(format!("Building the container image failed ({status})"));
            }
        }

        self.set_phase(Phase::SettingUp, "Installing ComfyUI and PyTorch");
        process::run_quiet(wslc, &["rm".into(), "-f".into(), plan::SETUP_CONTAINER.into()]).await;
        let status = process::run_logged(wslc, &plan::setup_args(&saved.settings, &tag), log.clone()).await?;
        if !status.success() {
            return Err(format!("Installing ComfyUI failed ({status})"));
        }

        let venv = plan::venv_volume(&tag, saved.settings.torch);
        let replaced = self
            .current_setup(&saved)
            .filter(|old| old.venv_volume != venv)
            .map(|old| (old.image_tag.clone(), old.venv_volume.clone()));
        // A setup from before the app had its own session: in wslc's default session
        let old_default = saved.setup.clone().filter(|old| old.session != self.session_name());
        saved.setup = Some(SetupState {
            image_tag: tag.clone(),
            venv_volume: venv,
            comfyui_version: saved.settings.comfyui_version.clone(),
            torch: saved.settings.torch,
            custom_nodes: plan::custom_nodes_fingerprint(),
            session: self.session_name().to_string(),
        });
        saved.save(&self.data_dir)?;

        self.set_phase(Phase::SettingUp, "Removing temporary files");
        let replaced_ref = replaced.as_ref().map(|(tag, venv)| (tag.as_str(), venv.as_str()));
        for args in plan::cleanup_after_setup(&tag, replaced_ref, self.session.is_some()) {
            if !process::run_quiet(wslc, &args).await {
                log(format!("(not removed: {})", process::describe(&args)));
            }
        }
        if let Some(old) = old_default {
            self.remove_from_default_session(&old).await;
        }
        Ok(())
    }

    /// Removes a backend installed in wslc's default session (by an earlier version of the app):
    /// only this app's container, volumes and images, by their names and label
    async fn remove_from_default_session(&self, old: &SetupState) {
        let Some(exe) = self.wslc.clone() else { return };
        let wslc = Wslc::new(exe, None);
        let log = self.logger();
        log("Removing the old backend from wslc's default session".into());
        for args in plan::remove_all(Some(&old.image_tag), Some(&old.venv_volume)) {
            log(format!("> {}", process::describe(&args)));
            process::run_quiet(&wslc, &args).await;
        }
    }

    /// Starts ComfyUI and waits until its API answers. Returns its URL.
    pub async fn start(&self) -> Result<String, String> {
        let _operation = self.operation.lock().await;
        let status = self.status();
        match status.phase {
            Phase::Running => return status.url.ok_or_else(|| "No URL".to_string()),
            Phase::Stopped => {}
            Phase::NeedsSetup => return Err(format!("Run setup first: {}", status.message)),
            _ => return Err(status.message),
        }
        self.wslc()?;
        let saved = self.saved();
        saved.settings.validate()?;
        let settings = saved.settings;
        let tag = saved.setup.map(|s| s.image_tag).unwrap_or_default();
        let url = format!("http://127.0.0.1:{}", settings.port);

        if std::net::TcpListener::bind(("127.0.0.1", settings.port)).is_err() {
            let error = format!("Port {} is already in use. Is another ComfyUI running?", settings.port);
            self.set_status(self.idle_status(error.clone()));
            return Err(error);
        }

        let prepared = self.prepare_host_folders(&settings);
        if let Err(error) = prepared {
            self.set_status(self.idle_status(error.clone()));
            return Err(error);
        }

        self.set_phase(Phase::Starting, "Starting ComfyUI");
        let wslc = match self.cli().await {
            Ok(wslc) => wslc,
            Err(error) => {
                self.set_status(self.idle_status(error.clone()));
                return Err(error);
            }
        };
        let log = self.logger();
        process::run_quiet(&wslc, &["rm".into(), "-f".into(), plan::RUN_CONTAINER.into()]).await;
        let config_dir = self.config_dir();
        let output_dir = self.output_dir();
        let models_dir = settings.models_dir_or(&self.default_models);
        let args = plan::run_args(
            &settings,
            &tag,
            &HostPaths { config_dir: &config_dir, output_dir: &output_dir, models_dir: &models_dir },
        );
        log(format!("> {}", process::describe(&args)));
        let child = match process::spawn_logged(&wslc, &args, log.clone()) {
            Ok(child) => child,
            Err(error) => {
                let error = format!("Could not run wslc: {error}");
                self.set_status(self.idle_status(error.clone()));
                return Err(error);
            }
        };

        let kill = Arc::new(Notify::new());
        let (exited_tx, mut exited) = watch::channel(false);
        {
            let mut shared = self.shared.lock().unwrap();
            shared.stopping = false;
            shared.run = Some(RunHandle { kill: kill.clone(), exited: exited.clone() });
            shared.mounted_output = Some(output_dir.clone());
            shared.mounted_models = Some(models_dir.clone());
        }
        self.watch_exit(child, kill, exited_tx);

        let ready = async {
            let client = reqwest::Client::builder().no_proxy().build().unwrap_or_default();
            loop {
                let answer = client
                    .get(format!("{url}/system_stats"))
                    .timeout(Duration::from_secs(5))
                    .send()
                    .await;
                if answer.is_ok_and(|response| response.status().is_success()) {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(1000)).await;
            }
        };
        let result = tokio::select! {
            _ = ready => Ok(()),
            _ = exited.wait_for(|exited| *exited) => Err("ComfyUI exited while starting. See the log.".to_string()),
            _ = tokio::time::sleep(START_TIMEOUT) => Err("ComfyUI did not answer within 10 minutes".to_string()),
        };
        match result {
            Ok(()) => {
                log(format!("ComfyUI is ready at {url}"));
                self.set_status(BackendStatus { phase: Phase::Running, message: String::new(), url: Some(url.clone()) });
                Ok(url)
            }
            Err(error) => {
                self.stop_inner(&wslc).await;
                self.set_status(self.idle_status(error.clone()));
                Err(error)
            }
        }
    }

    /// extra_model_paths.yaml, the output folder and the models folder
    fn prepare_host_folders(&self, settings: &BackendSettings) -> Result<(), String> {
        let config_dir = self.config_dir();
        std::fs::create_dir_all(&config_dir).map_err(|e| e.to_string())?;
        std::fs::create_dir_all(self.output_dir()).map_err(|e| e.to_string())?;
        let models_dir = settings.models_dir_or(&self.default_models);
        if models_dir == self.default_models {
            plan::create_model_folders(&models_dir)?;
        } else if !models_dir.is_dir() {
            return Err(format!("Models folder not found: {}", models_dir.display()));
        }
        std::fs::write(config_dir.join("extra_model_paths.yaml"), plan::extra_model_paths())
            .map_err(|e| format!("Could not write the model folder settings: {e}"))
    }

    /// Waits for the container process; reports an exit that stop did not ask for
    fn watch_exit(&self, mut child: tokio::process::Child, kill: Arc<Notify>, exited: watch::Sender<bool>) {
        let shared = self.shared.clone();
        let sink = self.sink.clone();
        let log = self.logger();
        let needs_setup = self.setup_needed(&self.saved()).is_some();
        tokio::spawn(async move {
            let status = tokio::select! {
                status = child.wait() => status.ok(),
                _ = kill.notified() => {
                    let _ = child.kill().await;
                    child.wait().await.ok()
                }
            };
            let _ = exited.send(true);
            let code = status.map(|s| s.to_string()).unwrap_or_else(|| "unknown".into());
            log(format!("ComfyUI container exited ({code})"));
            let report = {
                let mut shared = shared.lock().unwrap();
                shared.run = None;
                shared.mounted_output = None;
                shared.mounted_models = None;
                let crashed = !shared.stopping && shared.status.phase == Phase::Running;
                if crashed {
                    shared.status = BackendStatus {
                        phase: if needs_setup { Phase::NeedsSetup } else { Phase::Stopped },
                        message: format!("ComfyUI stopped unexpectedly ({code}). See the log."),
                        url: None,
                    };
                    Some(shared.status.clone())
                } else {
                    None
                }
            };
            if let Some(status) = report {
                sink(BackendEvent::Status(status));
            }
        });
    }

    /// The ComfyUI container is there: running, starting, or left running by an earlier run of the app
    pub fn has_container(&self) -> bool {
        let shared = self.shared.lock().unwrap();
        shared.run.is_some() || shared.adopted
    }

    /// Quitting without stopping ComfyUI: the exit hook leaves it running
    pub fn keep_running_on_exit(&self) {
        self.keep_on_exit.store(true, Ordering::SeqCst);
    }

    /// At launch: takes over a ComfyUI container that an earlier run of the app left running, when the port
    /// answers and wslc knows the container. Quick when the port is free (the usual case).
    pub async fn adopt_running(&self) {
        let Some(wslc) = self.cli_existing() else { return };
        if self.status().phase != Phase::Stopped {
            return;
        }
        let port = self.saved().settings.port;
        if std::net::TcpListener::bind(("127.0.0.1", port)).is_ok() {
            return;
        }
        let inspect: Vec<String> = vec!["container".into(), "inspect".into(), plan::RUN_CONTAINER.into()];
        let known = tokio::time::timeout(Duration::from_secs(10), process::run_quiet(&wslc, &inspect)).await;
        if !matches!(known, Ok(true)) {
            return;
        }
        let url = format!("http://127.0.0.1:{port}");
        let client = reqwest::Client::builder().no_proxy().build().unwrap_or_default();
        let answer = client.get(format!("{url}/system_stats")).timeout(Duration::from_secs(5)).send().await;
        if !answer.is_ok_and(|r| r.status().is_success()) {
            return;
        }
        self.shared.lock().unwrap().adopted = true;
        self.logger()(format!("ComfyUI was left running by an earlier run of the app ({url}); using it"));
        self.set_status(BackendStatus {
            phase: Phase::Running,
            message: "Left running when the app quit".into(),
            url: Some(url),
        });
    }

    pub async fn stop(&self) -> Result<(), String> {
        let _operation = self.operation.lock().await;
        let wslc = self.cli_existing().ok_or("WSL Containers (wslc.exe) was not found")?;
        let (running, adopted) = {
            let shared = self.shared.lock().unwrap();
            (shared.run.is_some(), shared.adopted)
        };
        if adopted && !running {
            self.set_phase(Phase::Stopping, "Stopping ComfyUI");
            self.stop_adopted(&wslc).await;
            self.set_status(self.idle_status(String::new()));
            return Ok(());
        }
        if !running {
            return Ok(());
        }
        self.set_phase(Phase::Stopping, "Stopping ComfyUI");
        self.stop_inner(&wslc).await;
        self.set_status(self.idle_status(String::new()));
        Ok(())
    }

    /// `wslc stop`, then kill the wslc process if the container has not exited
    async fn stop_inner(&self, wslc: &Wslc) {
        let handle = {
            let mut shared = self.shared.lock().unwrap();
            shared.stopping = true;
            shared.run.as_ref().map(|run| (run.kill.clone(), run.exited.clone()))
        };
        let Some((kill, mut exited)) = handle else { return };
        let log = self.logger();
        let stop_args: Vec<String> = vec!["stop".into(), plan::RUN_CONTAINER.into()];
        log(format!("> {}", process::describe(&stop_args)));
        let _ = tokio::time::timeout(STOP_TIMEOUT, process::run_quiet(wslc, &stop_args)).await;
        if tokio::time::timeout(STOP_TIMEOUT, exited.wait_for(|e| *e)).await.is_err() {
            log("The container did not exit; ending the wslc process".into());
            kill.notify_one();
            let _ = tokio::time::timeout(STOP_TIMEOUT, exited.wait_for(|e| *e)).await;
        }
        process::run_quiet(wslc, &["rm".into(), "-f".into(), plan::RUN_CONTAINER.into()]).await;
    }

    /// Stops a container without a wslc process of this app
    async fn stop_adopted(&self, wslc: &Wslc) {
        let log = self.logger();
        let stop_args: Vec<String> = vec!["stop".into(), plan::RUN_CONTAINER.into()];
        log(format!("> {}", process::describe(&stop_args)));
        let _ = tokio::time::timeout(STOP_TIMEOUT * 2, process::run_quiet(wslc, &stop_args)).await;
        process::run_quiet(wslc, &["rm".into(), "-f".into(), plan::RUN_CONTAINER.into()]).await;
        self.shared.lock().unwrap().adopted = false;
    }

    /// Removes the container image and volumes: ComfyUI, its packages and caches. With the app's own
    /// session, the session ends and its storage (the VHD) is deleted.
    /// Settings, the models folder and the output folder are kept.
    pub async fn remove(&self) -> Result<(), String> {
        let _operation = self.operation.lock().await;
        if self.is_busy() {
            return Err("Stop ComfyUI first".into());
        }
        self.wslc()?;
        let mut saved = self.saved();
        let log = self.logger();
        let setup = saved.setup.take();
        let current = setup.clone().filter(|s| s.session == self.session_name());
        let commands = plan::remove_all(
            current.as_ref().map(|s| s.image_tag.as_str()),
            current.as_ref().map(|s| s.venv_volume.as_str()),
        );
        match &self.session {
            Some(session) => {
                session.terminate().await;
                match session.remove_storage() {
                    Ok(()) => log(format!("Ended the wslc session {SESSION_NAME} and removed its storage")),
                    Err(error) => {
                        // Open in another process: remove what is in it instead
                        log(error);
                        let wslc = self.cli().await?;
                        for args in commands {
                            log(format!("> {}", process::describe(&args)));
                            process::run_quiet(&wslc, &args).await;
                        }
                    }
                }
            }
            None => {
                let wslc = self.cli().await?;
                for args in commands {
                    log(format!("> {}", process::describe(&args)));
                    process::run_quiet(&wslc, &args).await;
                }
            }
        }
        if let Some(old) = setup.filter(|s| s.session != self.session_name()) {
            self.remove_from_default_session(&old).await;
        }
        saved.save(&self.data_dir)?;
        log("Removed the backend data".into());
        self.set_status(self.idle_status(String::new()));
        Ok(())
    }

    /// Sizes of the folders in the volumes, and of the session's storage on the Windows disk.
    /// Read in the running ComfyUI container, or in a temporary one while it is stopped.
    pub async fn storage_usage(&self) -> Result<StorageUsage, String> {
        let saved = self.saved();
        let setup = self.current_setup(&saved).ok_or("The backend is not set up")?;
        let running = {
            let shared = self.shared.lock().unwrap();
            shared.adopted || (shared.run.is_some() && shared.status.phase == Phase::Running)
        };
        let text = if running {
            let wslc = self.cli_existing().ok_or("WSL Containers (wslc.exe) was not found")?;
            process::run_output(&wslc, &plan::usage_exec_args()).await?
        } else {
            let _operation = self.operation.lock().await;
            if self.status().phase != Phase::Stopped {
                return Err("The backend is busy".into());
            }
            let wslc = self.cli().await?;
            process::run_quiet(&wslc, &["rm".into(), "-f".into(), plan::STORAGE_CONTAINER.into()]).await;
            process::run_output(&wslc, &plan::usage_run_args(&setup.image_tag, &setup.venv_volume)).await?
        };
        let sizes = plan::parse_usage(&text);
        let folders = plan::STORAGE_FOLDERS
            .iter()
            .map(|folder| FolderUsage {
                id: folder.id,
                bytes: sizes.iter().find(|(id, _)| *id == folder.id).map(|(_, b)| *b).unwrap_or(0),
                removable: folder.removable,
            })
            .collect();
        let disk = self.session.as_ref().map(|s| s.storage_dir().to_path_buf());
        Ok(StorageUsage {
            folders,
            disk_bytes: disk.as_deref().map(dir_size),
            disk_path: disk.map(|d| d.to_string_lossy().into_owned()),
        })
    }

    /// Empties the removable folders among `ids` (what is downloaded or sent again when needed).
    /// ComfyUI has to be stopped. Returns the sizes after.
    pub async fn clean_storage(&self, ids: Vec<String>) -> Result<StorageUsage, String> {
        {
            let _operation = self.operation.lock().await;
            if self.status().phase != Phase::Stopped {
                return Err("Stop ComfyUI first".into());
            }
            let setup = self.current_setup(&self.saved()).ok_or("The backend is not set up")?;
            let args = plan::clean_args(&setup.image_tag, &ids).ok_or("Nothing to remove")?;
            let wslc = self.cli().await?;
            process::run_quiet(&wslc, &["rm".into(), "-f".into(), plan::STORAGE_CONTAINER.into()]).await;
            let status = process::run_logged(&wslc, &args, self.logger()).await?;
            if !status.success() {
                return Err(format!("Removing the files failed ({status}). See the log."));
            }
        }
        self.storage_usage().await
    }

    /// For app exit: stop without waiting for other operations, unless the user chose to leave ComfyUI running
    pub async fn shutdown(&self) {
        let Some(wslc) = self.cli_existing() else { return };
        self.cancel_setup();
        if self.keep_on_exit.load(Ordering::SeqCst) {
            // The wslc process of the container holds the session, so it stays
            return;
        }
        self.stop_inner(&wslc).await;
        if self.shared.lock().unwrap().adopted {
            self.stop_adopted(&wslc).await;
        }
        if let Some(session) = &self.session {
            session.terminate().await;
        }
    }
}

/// `<Documents>/LatentStudio/wslc`: where earlier versions wrote the image's build files
fn remove_old_build_dir(home: &Path) {
    let dir = home.join("wslc");
    if std::fs::remove_file(dir.join("Dockerfile")).is_ok() {
        // Only when nothing else is in it
        let _ = std::fs::remove_dir(&dir);
    }
}

/// Total size of the files in a folder (the session's storage: a few files)
fn dir_size(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    entries
        .flatten()
        .map(|entry| match entry.file_type() {
            Ok(kind) if kind.is_dir() => dir_size(&entry.path()),
            Ok(kind) if kind.is_file() => entry.metadata().map(|m| m.len()).unwrap_or(0),
            _ => 0,
        })
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::settings::TorchVariant;

    fn backend(data_dir: PathBuf, wslc: Option<PathBuf>) -> (Backend, Arc<Mutex<Vec<Phase>>>) {
        let phases = Arc::new(Mutex::new(Vec::new()));
        let seen = phases.clone();
        let sink: EventSink = Arc::new(move |event| match event {
            BackendEvent::Status(status) => seen.lock().unwrap().push(status.phase),
            BackendEvent::Log(line) => println!("{line}"),
        });
        let home = data_dir.join("Documents/LatentStudio");
        let output = Arc::new(OutputDir::load(&data_dir, home.join("Output")));
        let cache = data_dir.join("cache");
        (Backend::new(data_dir, home, cache, output, wslc, None, sink), phases)
    }

    #[test]
    fn without_wslc_the_backend_is_unsupported() {
        let dir = tempfile::tempdir().unwrap();
        let (backend, _) = backend(dir.path().into(), None);
        assert_eq!(backend.status().phase, Phase::Unsupported);
    }

    #[tokio::test]
    async fn needs_setup_until_it_ran() {
        let dir = tempfile::tempdir().unwrap();
        let fake = dir.path().join("wslc");
        std::fs::write(&fake, "").unwrap();
        let (backend, _) = backend(dir.path().into(), Some(fake));
        assert_eq!(backend.status().phase, Phase::NeedsSetup);
        assert!(backend.start().await.unwrap_err().starts_with("Run setup first"));
        // Settings are validated and saved
        let bad = BackendSettings { port: 22, ..BackendSettings::default() };
        assert!(backend.save_settings(bad).is_err());
        let good = BackendSettings { port: 8200, ..BackendSettings::default() };
        backend.save_settings(good).unwrap();
        assert_eq!(backend.info().settings.port, 8200);
    }

    #[test]
    fn models_folder_default_and_choice() {
        let dir = tempfile::tempdir().unwrap();
        let (backend, _) = backend(dir.path().into(), None);
        let default = dir.path().join("Documents/LatentStudio/Models");
        assert_eq!(backend.models_dir(), default);
        backend.ensure_default_models_dir().unwrap();
        assert!(default.join("checkpoints").is_dir() && default.join("loras").is_dir());

        let mine = dir.path().join("my models");
        assert!(backend.set_models_dir(Some(mine.to_string_lossy().into())).is_err(), "must exist");
        std::fs::create_dir_all(&mine).unwrap();
        backend.set_models_dir(Some(mine.to_string_lossy().into())).unwrap();
        assert_eq!(backend.models_dir(), mine);
        assert_eq!(backend.info().models_dir, mine.to_string_lossy());
        // Other settings are kept
        assert_eq!(backend.info().settings.port, 8188);
        // Choosing the default folder stores no path
        backend.set_models_dir(Some(default.to_string_lossy().into())).unwrap();
        assert!(backend.info().settings.models_dir.is_none());
        backend.set_models_dir(None).unwrap();
        assert_eq!(backend.models_dir(), default);
    }

    /// A fake wslc that records its arguments; "container inspect" succeeds
    #[cfg(unix)]
    fn recording_wslc(dir: &Path) -> (PathBuf, PathBuf) {
        use std::os::unix::fs::PermissionsExt;
        let calls = dir.join("calls.txt");
        let fake = dir.join("fake-wslc");
        std::fs::write(&fake, format!("#!/bin/sh\necho \"$*\" >> '{}'\n", calls.display())).unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        (fake, calls)
    }

    /// Settings with a finished setup on `port`, so the backend is stopped rather than needing setup
    fn installed(data_dir: &Path, port: u16) {
        let settings = BackendSettings { port, ..BackendSettings::default() };
        let saved = SavedBackend {
            setup: Some(SetupState {
                image_tag: plan::image_tag(),
                venv_volume: "venv".into(),
                comfyui_version: settings.comfyui_version.clone(),
                torch: settings.torch,
                custom_nodes: plan::custom_nodes_fingerprint(),
                session: String::new(),
            }),
            settings,
        };
        saved.save(data_dir).unwrap();
    }

    /// A setup in wslc's default session (earlier versions) has to run again in the app's own session;
    /// sizes and cleanup need a setup in the session in use
    #[tokio::test]
    async fn setup_in_the_default_session_needs_setup_again() {
        let dir = tempfile::tempdir().unwrap();
        let fake = dir.path().join("wslc");
        std::fs::write(&fake, "").unwrap();
        installed(dir.path(), 8188);
        let (plain, _) = backend(dir.path().into(), Some(fake.clone()));
        assert_eq!(plain.status().phase, Phase::Stopped);

        let sink: EventSink = Arc::new(|_| {});
        let home = dir.path().join("Documents/LatentStudio");
        let output = Arc::new(OutputDir::load(dir.path(), home.join("Output")));
        let session = Arc::new(Session::new(&dir.path().join("local")));
        let own = Backend::new(dir.path().into(), home, dir.path().join("cache"), output, Some(fake), Some(session), sink);
        assert_eq!(own.status().phase, Phase::NeedsSetup);
        assert!(own.status().message.contains("session of its own"), "{}", own.status().message);
        assert_eq!(own.info().session.as_deref(), Some(SESSION_NAME));
        assert_eq!(own.storage_usage().await.unwrap_err(), "The backend is not set up");
        assert_eq!(own.clean_storage(vec!["cache".into()]).await.unwrap_err(), "Stop ComfyUI first");
    }

    #[test]
    fn old_build_folder_is_removed() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("wslc");
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("Dockerfile"), "FROM x").unwrap();
        remove_old_build_dir(dir.path());
        assert!(!old.exists());
        // A folder with other files in it stays
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("Dockerfile"), "FROM x").unwrap();
        std::fs::write(old.join("mine.txt"), "x").unwrap();
        remove_old_build_dir(dir.path());
        assert!(old.join("mine.txt").exists() && !old.join("Dockerfile").exists());
    }

    /// A ComfyUI left running by an earlier run is taken over at launch and can be stopped
    #[cfg(unix)]
    #[tokio::test]
    async fn adopts_a_container_left_running() {
        let dir = tempfile::tempdir().unwrap();
        let (fake, calls) = recording_wslc(dir.path());
        // Something answering /system_stats on the port
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                use std::io::{Read, Write};
                let mut stream = stream;
                let _ = stream.read(&mut [0u8; 1024]);
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}");
            }
        });
        installed(dir.path(), port);
        let (backend, _) = backend(dir.path().into(), Some(fake));
        assert_eq!(backend.status().phase, Phase::Stopped);
        assert!(!backend.has_container());

        backend.adopt_running().await;
        assert_eq!(backend.status().phase, Phase::Running);
        assert_eq!(backend.status().url, Some(format!("http://127.0.0.1:{port}")));
        assert!(backend.has_container());
        assert_eq!(backend.start().await.unwrap(), format!("http://127.0.0.1:{port}"));

        backend.stop().await.unwrap();
        assert_eq!(backend.status().phase, Phase::Stopped);
        assert!(!backend.has_container());
        let log = std::fs::read_to_string(&calls).unwrap();
        assert!(log.contains("container inspect latent-studio-comfyui"), "{log}");
        assert!(log.contains("stop latent-studio-comfyui"), "{log}");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn adopts_nothing_on_a_free_port_and_keeps_running_on_request() {
        let dir = tempfile::tempdir().unwrap();
        let (fake, calls) = recording_wslc(dir.path());
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        installed(dir.path(), port);
        let (backend, _) = backend(dir.path().into(), Some(fake));
        backend.adopt_running().await;
        assert_eq!(backend.status().phase, Phase::Stopped);
        assert!(!calls.exists(), "a free port needs no wslc call");

        // Leaving ComfyUI running: the exit hook stops nothing
        backend.shared.lock().unwrap().adopted = true;
        backend.keep_running_on_exit();
        backend.shutdown().await;
        assert!(!calls.exists());
    }

    /// The image's ~/.cache link, and reading and freeing space in the volumes, with a real wslc
    /// (or a Docker-compatible CLI) given in LATENT_STUDIO_WSLC. Builds the image; downloads little.
    #[tokio::test]
    #[ignore = "needs wslc or Docker"]
    async fn storage_usage_and_cleanup() {
        let exe = process::find_wslc().expect("set LATENT_STUDIO_WSLC");
        let wslc = Wslc::new(exe.clone(), None);
        let dir = tempfile::tempdir().unwrap();
        let tag = plan::image_tag();
        let context = dir.path().join("build");
        std::fs::create_dir_all(&context).unwrap();
        std::fs::write(context.join("Dockerfile"), plan::dockerfile()).unwrap();
        let status = process::run_logged(&wslc, &plan::build_args(&tag, &context), |l| println!("{l}")).await.unwrap();
        assert!(status.success());

        let venv = "latent-studio-venv-test";
        // Files where ComfyUI and the custom nodes would put them; ~/.cache must land in the app volume
        let fill = "mkdir -p /app/input/latent-studio /app/custom_nodes/comfyui_controlnet_aux/ckpts /venv/lib \
            && test \"$(readlink /root/.cache)\" = /app/.cache && mkdir -p /app/.cache \
            && mkdir -p /root/.cache/huggingface && head -c 300000 /dev/zero > /root/.cache/huggingface/model.bin \
            && head -c 200000 /dev/zero > /app/input/latent-studio/abc.png \
            && head -c 100000 /dev/zero > /app/custom_nodes/comfyui_controlnet_aux/ckpts/x.pth \
            && head -c 50000 /dev/zero > /venv/lib/torch.so";
        let mut args: Vec<String> = vec!["run".into(), "--rm".into()];
        args.extend(plan::mount(plan::APP_VOLUME, "/app"));
        args.extend(plan::mount(venv, "/venv"));
        args.extend([plan::image_ref(&tag), "sh".into(), "-c".into(), fill.into()]);
        let status = process::run_logged(&wslc, &args, |l| println!("{l}")).await.unwrap();
        assert!(status.success(), "~/.cache is not the app volume's .cache");

        installed(dir.path(), 8188);
        let mut saved = SavedBackend::load(dir.path());
        saved.setup.as_mut().unwrap().venv_volume = venv.into();
        saved.save(dir.path()).unwrap();
        let (backend, _) = backend(dir.path().into(), Some(exe));
        let size = |usage: &StorageUsage, id: &str| usage.folders.iter().find(|f| f.id == id).unwrap().bytes;

        let before = backend.storage_usage().await.unwrap();
        println!("{before:?}");
        assert!(size(&before, "cache") >= 300_000);
        assert!(size(&before, "inputs") >= 200_000);
        assert!(size(&before, "preprocessors") >= 100_000);
        assert!(size(&before, "packages") >= 50_000);
        assert!(size(&before, "app") >= 600_000);

        let after = backend.clean_storage(vec!["cache".into(), "inputs".into(), "packages".into()]).await.unwrap();
        println!("{after:?}");
        assert!(size(&after, "cache") < 16_384);
        assert!(size(&after, "inputs") < 16_384);
        assert!(size(&after, "preprocessors") >= 100_000, "not asked for");
        assert!(size(&after, "packages") >= 50_000, "not removable");

        for args in [
            vec!["volume".to_string(), "rm".into(), plan::APP_VOLUME.into()],
            vec!["volume".into(), "rm".into(), venv.into()],
            vec!["image".into(), "rm".into(), plan::image_ref(&tag)],
        ] {
            process::run_quiet(&wslc, &args).await;
        }
    }

    /// Setup, start, a request to ComfyUI, stop, and removal, with a real wslc
    /// (or a Docker-compatible CLI) given in LATENT_STUDIO_WSLC.
    /// Optional: LATENT_STUDIO_MODELS (a ComfyUI-style models folder), LATENT_STUDIO_KEEP=1 to skip removal.
    #[tokio::test]
    #[ignore = "needs wslc or Docker, and downloads several GB"]
    async fn full_lifecycle() {
        let wslc = process::find_wslc().expect("set LATENT_STUDIO_WSLC");
        let dir = tempfile::tempdir().unwrap();
        let (backend, phases) = backend(dir.path().into(), Some(wslc));
        let settings = BackendSettings {
            models_dir: std::env::var("LATENT_STUDIO_MODELS").ok(),
            gpu: false,
            torch: TorchVariant::Cpu,
            ..BackendSettings::default()
        };
        backend.save_settings(settings).unwrap();

        backend.setup().await.expect("setup");
        assert_eq!(backend.status().phase, Phase::Stopped);
        let saved = SavedBackend::load(dir.path());
        assert_eq!(saved.setup.unwrap().image_tag, plan::image_tag());

        // Setup again is a quick no-op: the image exists and the packages are installed
        backend.setup().await.expect("second setup");

        let url = backend.start().await.expect("start");
        assert_eq!(backend.status().phase, Phase::Running);
        let body = reqwest::get(format!("{url}/object_info/CheckpointLoaderSimple"))
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        println!("checkpoints: {body}");
        assert!(body.contains("ckpt_name"));
        assert!(dir.path().join("Documents/LatentStudio/Config/extra_model_paths.yaml").is_file());

        backend.stop().await.unwrap();
        assert_eq!(backend.status().phase, Phase::Stopped);
        assert!(reqwest::get(format!("{url}/system_stats")).await.is_err());

        // Starting twice in a row works (the old container is gone)
        backend.start().await.expect("restart");
        backend.shutdown().await;
        assert!(backend.shared.lock().unwrap().run.is_none());
        backend.set_status(backend.idle_status(String::new()));

        if std::env::var("LATENT_STUDIO_KEEP").is_err() {
            backend.remove().await.unwrap();
            assert_eq!(backend.status().phase, Phase::NeedsSetup);
        }
        println!("phases: {:?}", phases.lock().unwrap());
    }
}
