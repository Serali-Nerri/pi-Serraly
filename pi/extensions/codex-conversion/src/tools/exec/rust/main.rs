use std::collections::HashMap;
use std::io::{BufWriter, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex as StdMutex};

use codex_exec_shim::local_process::LocalProcess;
use codex_exec_shim::protocol::*;
use codex_exec_shim::ProcessId;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, BufReader};

const STDOUT_BUFFER_CAPACITY: usize = 64 * 1024;

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Request {
    Exec { request_id: u64, process_id: String, argv: Vec<String>, cwd: String, env: HashMap<String, String>, tty: bool, pipe_stdin: bool, arg0: Option<String> },
    Read { request_id: u64, process_id: String, after_seq: Option<u64>, max_bytes: Option<usize>, wait_ms: Option<u64> },
    Write { request_id: u64, process_id: String, chunk: Vec<u8> },
    Terminate { request_id: u64, process_id: String },
    Shutdown { request_id: u64 },
}

#[derive(Debug, Serialize)]
struct Response<'a, T: Serialize> {
    request_id: u64,
    ok: bool,
    result: Option<&'a T>,
    error: Option<&'a str>,
}

#[derive(Debug, Serialize)]
struct ShutdownResult {
    shutdown: bool,
}

type SharedStdout = Arc<StdMutex<BufWriter<std::io::Stdout>>>;

fn write_response<T: Serialize>(stdout: &SharedStdout, request_id: u64, result: Result<T, String>) {
    let mut out = stdout.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let write_result = match &result {
        Ok(value) => serde_json::to_writer(&mut *out, &Response { request_id, ok: true, result: Some(value), error: None }),
        Err(error) => serde_json::to_writer(&mut *out, &Response::<()> { request_id, ok: false, result: None, error: Some(error.as_str()) }),
    };
    if write_result.is_ok() {
        let _ = out.write_all(b"\n");
        let _ = out.flush();
    }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let backend = LocalProcess::default();
    let stdout: SharedStdout = Arc::new(StdMutex::new(BufWriter::with_capacity(STDOUT_BUFFER_CAPACITY, std::io::stdout())));
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let mut shut_down = false;

    while let Some(line) = lines.next_line().await? {
        if line.trim().is_empty() { continue; }
        let request: Request = match serde_json::from_str(&line) {
            Ok(request) => request,
            Err(error) => {
                write_response(&stdout, 0, Err::<(), _>(format!("invalid request: {error}")));
                continue;
            }
        };
        match request {
            Request::Exec { request_id, process_id, argv, cwd, env, tty, pipe_stdin, arg0 } => {
                let backend = backend.clone();
                let stdout = Arc::clone(&stdout);
                tokio::spawn(async move {
                    let result = backend.exec(ExecParams { process_id: ProcessId::from(process_id), argv, cwd: PathBuf::from(cwd), env, tty, pipe_stdin, arg0 }).await.map_err(|e| e.to_string());
                    write_response(&stdout, request_id, result);
                });
            }
            Request::Read { request_id, process_id, after_seq, max_bytes, wait_ms } => {
                let backend = backend.clone();
                let stdout = Arc::clone(&stdout);
                tokio::spawn(async move {
                    let result = backend.exec_read(ReadParams { process_id: ProcessId::from(process_id), after_seq, max_bytes, wait_ms }).await.map_err(|e| e.to_string());
                    write_response(&stdout, request_id, result);
                });
            }
            Request::Write { request_id, process_id, chunk } => {
                let backend = backend.clone();
                let stdout = Arc::clone(&stdout);
                tokio::spawn(async move {
                    let result = backend.exec_write(WriteParams { process_id: ProcessId::from(process_id), chunk: chunk.into() }).await.map_err(|e| e.to_string());
                    write_response(&stdout, request_id, result);
                });
            }
            Request::Terminate { request_id, process_id } => {
                let backend = backend.clone();
                let stdout = Arc::clone(&stdout);
                tokio::spawn(async move {
                    let result = backend.terminate_process(TerminateParams { process_id: ProcessId::from(process_id) }).await.map_err(|e| e.to_string());
                    write_response(&stdout, request_id, result);
                });
            }
            Request::Shutdown { request_id } => {
                backend.shutdown().await;
                write_response(&stdout, request_id, Ok(ShutdownResult { shutdown: true }));
                shut_down = true;
                break;
            }
        }
    }
    if !shut_down {
        backend.shutdown().await;
    }
    Ok(())
}
