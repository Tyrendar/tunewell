//! Client for a helper process that speaks line-delimited JSON on stdin/stdout:
//!
//!   -> {"id": 1, "method": "search", "params": {...}}
//!   <- {"id": 1, "ok": true, "result": ...} | {"id": 1, "ok": false, "error": {"code", "message"}}
//!
//! The process is started on first use and restarted transparently if it has
//! died. Requests are sent one at a time. A request that times out kills the
//! process, because a stuck helper would otherwise block every later request.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

#[derive(Debug, Clone)]
pub struct SidecarConfig {
    /// Short name used in log lines.
    pub name: &'static str,
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub envs: Vec<(String, String)>,
}

#[derive(Debug)]
pub enum SidecarError {
    /// The process could not be started.
    Spawn(std::io::Error),
    /// The process exited before answering.
    Exited,
    Timeout,
    /// The process answered with an error.
    Remote { code: String, message: String },
    /// The process answered with something that isn't a valid response.
    Protocol(String),
}

/// Sends one request to the music service and waits for its answer.
/// Desktop: a [`Sidecar`] process. Android: Python embedded in the app.
pub trait Service: Send + Sync + 'static {
    fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, SidecarError>;
}

impl Service for Sidecar {
    fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, SidecarError> {
        Sidecar::request(self, method, params, timeout)
    }
}

pub struct Sidecar {
    config: SidecarConfig,
    process: Mutex<Option<Process>>,
    next_id: AtomicU64,
}

impl Sidecar {
    pub fn new(config: SidecarConfig) -> Self {
        Self { config, process: Mutex::new(None), next_id: AtomicU64::new(1) }
    }

    /// Whether the service process is currently running (without starting it).
    #[cfg(test)]
    pub(crate) fn is_running(&self) -> bool {
        self.process.lock().unwrap_or_else(PoisonError::into_inner).as_mut().is_some_and(Process::is_running)
    }

    pub fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, SidecarError> {
        // A panic while holding the lock can't leave the Option in a bad state, so ignore poisoning.
        let mut slot = self.process.lock().unwrap_or_else(PoisonError::into_inner);

        if !slot.as_mut().is_some_and(Process::is_running) {
            *slot = None; // reap the dead process (Drop) before starting a new one
            *slot = Some(Process::spawn(&self.config).map_err(SidecarError::Spawn)?);
        }
        let process = slot.as_mut().expect("process was just ensured");

        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let mut line = json!({ "id": id, "method": method, "params": params }).to_string();
        line.push('\n');
        if process.stdin.write_all(line.as_bytes()).and_then(|()| process.stdin.flush()).is_err() {
            *slot = None;
            return Err(SidecarError::Exited);
        }

        let deadline = Instant::now() + timeout;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            match process.lines.recv_timeout(remaining) {
                Ok(line) => {
                    if let Some(result) = parse_response(self.config.name, &line, id) {
                        return result;
                    }
                    // Not ours (stale or noise): keep waiting.
                }
                Err(RecvTimeoutError::Timeout) => {
                    *slot = None;
                    return Err(SidecarError::Timeout);
                }
                Err(RecvTimeoutError::Disconnected) => {
                    *slot = None;
                    return Err(SidecarError::Exited);
                }
            }
        }
    }
}

/// Returns None for lines that aren't the response to `expected_id`.
pub(crate) fn parse_response(name: &str, line: &str, expected_id: u64) -> Option<Result<Value, SidecarError>> {
    let Ok(mut value) = serde_json::from_str::<Value>(line) else {
        log::warn!(target: "music-service", "[{name}] ignoring non-JSON output: {line}");
        return None;
    };
    if value.get("id").and_then(Value::as_u64) != Some(expected_id) {
        return None;
    }
    Some(match value.get("ok").and_then(Value::as_bool) {
        Some(true) => Ok(value.get_mut("result").map(Value::take).unwrap_or(Value::Null)),
        Some(false) => {
            let error = value.get("error");
            let field = |key: &str| error.and_then(|e| e.get(key)).and_then(Value::as_str).unwrap_or("").to_string();
            Err(SidecarError::Remote { code: field("code"), message: field("message") })
        }
        None => Err(SidecarError::Protocol(format!("response without \"ok\": {line}"))),
    })
}

struct Process {
    child: Child,
    stdin: ChildStdin,
    lines: Receiver<String>,
}

impl Process {
    fn spawn(config: &SidecarConfig) -> std::io::Result<Self> {
        let mut command = Command::new(&config.program);
        command
            .args(&config.args)
            .current_dir(&config.cwd)
            .envs(config.envs.iter().map(|(k, v)| (k, v)))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000; // no console window flashing up
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = command.spawn()?;
        let stdin = child.stdin.take().expect("stdin is piped");
        let stdout = child.stdout.take().expect("stdout is piped");
        let stderr = child.stderr.take().expect("stderr is piped");

        // Reader threads end on their own when the process exits (EOF).
        let (tx, lines) = mpsc::channel();
        std::thread::Builder::new().name(format!("{}-stdout", config.name)).spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if tx.send(line).is_err() {
                    break;
                }
            }
        })?;
        let name = config.name;
        std::thread::Builder::new().name(format!("{name}-stderr")).spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                // The music service's own messages (yt-dlp warnings, tracebacks) go to the log.
                log::warn!(target: "music-service", "[{name}] {line}");
            }
        })?;

        Ok(Self { child, stdin, lines })
    }

    fn is_running(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Config for the scripted fake service in test-fixtures/ (needs `npm run setup:python`).
    pub(crate) fn fake_config() -> SidecarConfig {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        SidecarConfig {
            name: "fake",
            program: crate::source::youtube::python_path(),
            args: vec![root.join("test-fixtures/fake_service.py").to_string_lossy().into_owned()],
            cwd: root,
            envs: vec![("PYTHONUNBUFFERED".into(), "1".into())],
        }
    }

    const T: Duration = Duration::from_secs(10);

    fn pid(sidecar: &Sidecar) -> u64 {
        sidecar.request("pid", json!({}), T).unwrap().as_u64().unwrap()
    }

    #[test]
    fn round_trip_including_unicode() {
        let sidecar = Sidecar::new(fake_config());
        let params = json!({ "title": "Ágætis byrjun", "n": 3 });
        assert_eq!(sidecar.request("echo", params.clone(), T).unwrap(), params);
    }

    #[test]
    fn reuses_one_process_across_requests() {
        let sidecar = Sidecar::new(fake_config());
        assert_eq!(pid(&sidecar), pid(&sidecar));
    }

    #[test]
    fn remote_errors_carry_code_and_message() {
        let sidecar = Sidecar::new(fake_config());
        match sidecar.request("fail", json!({ "code": "network", "message": "offline" }), T) {
            Err(SidecarError::Remote { code, message }) => assert_eq!((code.as_str(), message.as_str()), ("network", "offline")),
            other => panic!("expected Remote, got {other:?}"),
        }
    }

    #[test]
    fn timeout_kills_the_process_and_the_next_request_recovers() {
        let sidecar = Sidecar::new(fake_config());
        let before = pid(&sidecar);
        let started = Instant::now();
        let result = sidecar.request("sleep", json!({ "seconds": 5 }), Duration::from_millis(300));
        assert!(matches!(result, Err(SidecarError::Timeout)), "got {result:?}");
        assert!(started.elapsed() < Duration::from_secs(2), "timeout must not wait for the sleep");
        assert_ne!(pid(&sidecar), before, "a fresh process serves the next request");
    }

    #[test]
    fn crash_is_reported_and_the_next_request_restarts() {
        let sidecar = Sidecar::new(fake_config());
        let before = pid(&sidecar);
        assert!(matches!(sidecar.request("exit", json!({}), T), Err(SidecarError::Exited)));
        assert_ne!(pid(&sidecar), before);
    }

    #[test]
    fn noise_and_stale_responses_are_skipped() {
        let sidecar = Sidecar::new(fake_config());
        assert_eq!(sidecar.request("noise", json!({}), T).unwrap(), json!("real answer"));
    }

    #[test]
    fn missing_program_is_a_spawn_error() {
        let sidecar = Sidecar::new(SidecarConfig { program: "/definitely/not/here".into(), ..fake_config() });
        match sidecar.request("ping", json!({}), T) {
            Err(SidecarError::Spawn(e)) => assert_eq!(e.kind(), std::io::ErrorKind::NotFound),
            other => panic!("expected Spawn, got {other:?}"),
        }
    }
}
