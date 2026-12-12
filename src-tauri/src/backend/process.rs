//! Running wslc: finding it, and running a command with its output sent to the log.

use std::path::PathBuf;
use std::process::{ExitStatus, Stdio};

use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::{Child, Command};

/// Environment variable with the path of the wslc executable. Used on other systems for tests,
/// with a Docker-compatible CLI in place of wslc.
pub const WSLC_ENV: &str = "LATENT_STUDIO_WSLC";

/// wslc.exe: the override, the WSL install folder, then PATH
pub fn find_wslc() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os(WSLC_ENV).map(PathBuf::from) {
        return path.is_file().then_some(path);
    }
    if !cfg!(windows) {
        return None;
    }
    let program_files = std::env::var_os("ProgramFiles").map(PathBuf::from);
    let installed = program_files.map(|dir| dir.join("WSL").join("wslc.exe"));
    installed.filter(|path| path.is_file()).or_else(|| {
        std::env::var_os("PATH").and_then(|paths| {
            std::env::split_paths(&paths)
                .map(|dir| dir.join("wslc.exe"))
                .find(|path| path.is_file())
        })
    })
}

/// wslc.exe and the session its commands run in
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Wslc {
    pub exe: PathBuf,
    /// `--session <name>`; None: wslc's default session (and Docker in tests)
    pub session: Option<&'static str>,
}

impl Wslc {
    pub fn new(exe: PathBuf, session: Option<&'static str>) -> Self {
        Self { exe, session }
    }
}

pub fn command(wslc: &Wslc, args: &[String]) -> Command {
    let mut command = Command::new(&wslc.exe);
    if let Some(session) = wslc.session {
        command.arg("--session").arg(session);
    }
    command.args(args).stdin(Stdio::null());
    #[cfg(windows)]
    {
        // No console window for each wslc call
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// The command line as shown in the log; long arguments (the setup script) are shortened
pub fn describe(args: &[String]) -> String {
    let shown: Vec<String> = args
        .iter()
        .map(|arg| {
            if arg.contains('\n') || arg.len() > 120 {
                "<script>".to_string()
            } else if arg.contains(' ') {
                format!("\"{arg}\"")
            } else {
                arg.clone()
            }
        })
        .collect();
    format!("wslc {}", shown.join(" "))
}

/// Spawns with stdout and stderr sent line by line to `log`
pub fn spawn_logged(
    wslc: &Wslc,
    args: &[String],
    log: impl Fn(String) + Clone + Send + 'static,
) -> std::io::Result<Child> {
    let mut child = command(wslc, args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    if let Some(stdout) = child.stdout.take() {
        tokio::spawn(forward_lines(stdout, log.clone()));
    }
    if let Some(stderr) = child.stderr.take() {
        tokio::spawn(forward_lines(stderr, log));
    }
    Ok(child)
}

/// Runs to the end with the output in the log
pub async fn run_logged(
    wslc: &Wslc,
    args: &[String],
    log: impl Fn(String) + Clone + Send + 'static,
) -> Result<ExitStatus, String> {
    log(format!("> {}", describe(args)));
    let mut child = spawn_logged(wslc, args, log).map_err(|e| format!("Could not run wslc: {e}"))?;
    child.wait().await.map_err(|e| e.to_string())
}

/// Runs without logging the output; true when it exits with 0
pub async fn run_quiet(wslc: &Wslc, args: &[String]) -> bool {
    let output = command(wslc, args).stdout(Stdio::null()).stderr(Stdio::null()).status().await;
    output.is_ok_and(|status| status.success())
}

/// Runs to the end and returns stdout when it exits with 0
pub async fn run_output(wslc: &Wslc, args: &[String]) -> Result<String, String> {
    let output = command(wslc, args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .output()
        .await
        .map_err(|e| format!("Could not run wslc: {e}"))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        let error = strip_ansi(String::from_utf8_lossy(&output.stderr).trim());
        Err(if error.is_empty() { format!("{} failed ({})", describe(args), output.status) } else { error })
    }
}

/// Splits on `\n` and `\r`; of the parts of a line that a progress bar rewrites, keeps the last
async fn forward_lines(stream: impl AsyncRead + Unpin, log: impl Fn(String)) {
    let mut reader = BufReader::new(stream);
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        match reader.read_until(b'\n', &mut buffer).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let text = String::from_utf8_lossy(&buffer);
                let line = text
                    .trim_end_matches(['\n', '\r'])
                    .rsplit('\r')
                    .find(|part| !part.trim().is_empty())
                    .unwrap_or("");
                let line = strip_ansi(line);
                if !line.trim().is_empty() {
                    log(line);
                }
            }
        }
    }
}

/// Removes terminal color codes (ESC [ ... letter)
pub fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' && chars.peek() == Some(&'[') {
            chars.next();
            for c in chars.by_ref() {
                if c.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn describe_shortens_scripts() {
        let args = vec!["run".to_string(), "a b".to_string(), "set -e\necho".to_string()];
        assert_eq!(describe(&args), "wslc run \"a b\" <script>");
    }

    #[test]
    fn strip_ansi_removes_colors() {
        assert_eq!(strip_ansi("\u{1b}[32mok\u{1b}[0m done"), "ok done");
    }
}
