#![cfg(debug_assertions)]

use orion_butler_lib::memory::indexer::{
    advance_node_extractor_generation, begin_node_extractor_shutdown,
    enable_node_extractor_generation, extractor_lifecycle_snapshot,
    fence_advance_and_drain_node_extractors_for_test, reopen_node_extractors_after_for_test,
    reopen_node_extractors_for_test, reset_node_extractor_lifecycle_to_quiescent_for_test,
    spawn_node_extractor_for_test, spawn_node_extractor_process_global_for_test,
    spawn_node_extractor_process_global_with_control_for_test, ExtractorRunControl,
    ExtractorTestConfig,
};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};

static NEXT_DIR: AtomicUsize = AtomicUsize::new(1);
static LIFECYCLE_TEST_GUARD: OnceLock<Mutex<()>> = OnceLock::new();

const FIXTURE_HELPER: &str = r#"
import { basename } from 'node:path';
import { writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
const paths = process.argv.slice(2);
const name = basename(paths[0] ?? '');
const entry = (text) => ({ path: paths[0], text, error: null });
if (name.includes('orphan')) {
  const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'inherit'] });
  writeFileSync(`${paths[0]}.pid`, String(grandchild.pid));
  grandchild.unref();
} else if (name.includes('sleep')) {
  const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  writeFileSync(`${paths[0]}.pid`, String(grandchild.pid));
  await new Promise((resolve) => setTimeout(resolve, 5000));
}
if (name.includes('malformed')) process.stdout.write('not-json');
else if (name.includes('partial')) process.stdout.write('[');
else if (name.includes('nonzero')) process.exit(7);
else if (name.includes('signal')) process.kill(process.pid, 'SIGTERM');
else if (name.includes('stdout-limit')) process.stdout.write('x'.repeat(100000));
else if (name.includes('stderr-limit')) { process.stderr.write('x'.repeat(100000)); process.stdout.write(JSON.stringify([entry('ok')])); }
else if (name.includes('extracted-limit')) process.stdout.write(JSON.stringify([entry('x'.repeat(100000))]));
else if (name.includes('environment')) process.stdout.write(JSON.stringify([entry(JSON.stringify(process.env))]));
else process.stdout.write(JSON.stringify(paths.map((path) => ({ path, text: 'ok', error: null }))));
"#;

fn test_root(profile: &str) -> PathBuf {
    let id = NEXT_DIR.fetch_add(1, Ordering::SeqCst);
    let root =
        std::env::temp_dir().join(format!("orion-s56-{profile}-{}-{id}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    root
}

fn lifecycle_test_guard() -> std::sync::MutexGuard<'static, ()> {
    LIFECYCLE_TEST_GUARD
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn write_file(root: &Path, name: &str, bytes: &[u8]) -> PathBuf {
    let path = root.join(name);
    std::fs::write(&path, bytes).unwrap();
    path
}

fn fixture_config(root: &Path, helper: &Path) -> ExtractorTestConfig {
    let mut config = ExtractorTestConfig::new(root.to_path_buf(), helper.to_path_buf())
        .expect("canonical Node must be available for S56 executable proof");
    config.max_file_bytes = 1024;
    config.max_stdout_bytes = 4096;
    config.max_stderr_bytes = 4096;
    config.max_extracted_bytes = 1024;
    config.timeout = std::time::Duration::from_secs(5);
    config
}

fn path_str(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn wait_registered(control: &ExtractorRunControl) {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while !control.was_registered() && std::time::Instant::now() < deadline {
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    assert!(
        control.was_registered(),
        "child was not registered before work"
    );
}

#[cfg(unix)]
fn wait_descendant_receipt(input: &Path) -> i32 {
    let pid_path = PathBuf::from(format!("{}.pid", input.display()));
    let receipt_deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while std::time::Instant::now() < receipt_deadline {
        if let Ok(text) = std::fs::read_to_string(&pid_path) {
            let trimmed = text.trim();
            if let Ok(pid) = trimmed.parse() {
                return pid;
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    std::fs::read_to_string(&pid_path)
        .expect("fixture descendant PID receipt")
        .trim()
        .parse()
        .expect("fixture descendant PID receipt must be numeric")
}

#[cfg(windows)]
fn wait_descendant_receipt(input: &Path) -> i32 {
    let pid_path = PathBuf::from(format!("{}.pid", input.display()));
    let receipt_deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while std::time::Instant::now() < receipt_deadline {
        if let Ok(text) = std::fs::read_to_string(&pid_path) {
            let trimmed = text.trim();
            if let Ok(pid) = trimmed.parse() {
                return pid;
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    std::fs::read_to_string(&pid_path)
        .expect("fixture descendant PID receipt")
        .trim()
        .parse()
        .expect("fixture descendant PID receipt must be numeric")
}

#[cfg(not(any(unix, windows)))]
fn wait_descendant_receipt(_input: &Path) -> i32 {
    0
}

#[cfg(unix)]
fn assert_descendant_terminal(input: &Path) -> i32 {
    unsafe extern "C" {
        fn kill(pid: i32, signal: i32) -> i32;
    }
    const ESRCH: i32 = 3;
    let pid = wait_descendant_receipt(input);
    let terminal_deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while unsafe { kill(pid, 0) } == 0 && std::time::Instant::now() < terminal_deadline {
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    let _ = unsafe { kill(pid, 0) };
    assert_eq!(
        std::io::Error::last_os_error().raw_os_error(),
        Some(ESRCH),
        "descendant process survived cleanup"
    );
    pid
}

#[cfg(windows)]
fn assert_descendant_terminal(input: &Path) -> i32 {
    use std::os::windows::io::{AsRawHandle as _, FromRawHandle as _};

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn OpenProcess(
            desired_access: u32,
            inherit_handle: i32,
            process_id: u32,
        ) -> *mut std::ffi::c_void;
        fn WaitForSingleObject(handle: *mut std::ffi::c_void, milliseconds: u32) -> u32;
    }

    const SYNCHRONIZE: u32 = 0x0010_0000;
    const WAIT_OBJECT_0: u32 = 0;
    const WAIT_TIMEOUT: u32 = 258;
    const ERROR_INVALID_PARAMETER: i32 = 87;

    let pid = wait_descendant_receipt(input);
    let terminal_deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        let handle = unsafe { OpenProcess(SYNCHRONIZE, 0, pid as u32) };
        if handle.is_null() {
            assert_eq!(
                std::io::Error::last_os_error().raw_os_error(),
                Some(ERROR_INVALID_PARAMETER),
                "descendant process survived cleanup"
            );
            return pid;
        }
        let owned = unsafe { std::os::windows::io::OwnedHandle::from_raw_handle(handle.cast()) };
        let status = unsafe { WaitForSingleObject(owned.as_raw_handle().cast(), 0) };
        if status == WAIT_OBJECT_0 {
            return pid;
        }
        assert_eq!(
            status, WAIT_TIMEOUT,
            "unexpected wait status for descendant process"
        );
        if std::time::Instant::now() >= terminal_deadline {
            panic!("descendant process survived cleanup");
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
}

#[cfg(not(any(unix, windows)))]
fn assert_descendant_terminal(_input: &Path) -> i32 {
    0
}

#[cfg(unix)]
fn assert_process_group_absent(pgid: u32) {
    unsafe extern "C" {
        fn kill(pid: i32, signal: i32) -> i32;
    }
    const ESRCH: i32 = 3;
    let terminal_deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while unsafe { kill(-(pgid as i32), 0) } == 0 && std::time::Instant::now() < terminal_deadline {
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    let _ = unsafe { kill(-(pgid as i32), 0) };
    assert_eq!(
        std::io::Error::last_os_error().raw_os_error(),
        Some(ESRCH),
        "process group {pgid} survived cleanup"
    );
}

#[cfg(not(unix))]
fn assert_process_group_absent(_pgid: u32) {}

fn run_async_fault(
    input: &Path,
    config: ExtractorTestConfig,
    trigger: impl FnOnce(&ExtractorRunControl),
) {
    let control = ExtractorRunControl::new(41);
    let thread_control = control.clone();
    let input_owned = path_str(input);
    let worker = std::thread::spawn(move || {
        spawn_node_extractor_for_test(&[input_owned.as_str()], &thread_control, config)
    });
    wait_registered(&control);
    wait_descendant_receipt(input);
    trigger(&control);
    let error = worker.join().unwrap().unwrap_err();
    assert!(!error.is_empty());
    assert_descendant_terminal(input);
}

#[tokio::test(flavor = "current_thread")]
async fn fence_receipt_blocks_process_global_births_until_exact_reopen() {
    let _guard = lifecycle_test_guard();
    reset_node_extractor_lifecycle_to_quiescent_for_test();
    let start = extractor_lifecycle_snapshot();
    let receipt = fence_advance_and_drain_node_extractors_for_test()
        .await
        .expect("empty fence should still yield a receipt");
    let fenced = extractor_lifecycle_snapshot();
    assert!(fenced.fenced, "drain closes the process-global gate");
    assert_eq!(fenced.active, 0);
    assert_eq!(fenced.registered, 0);
    assert!(fenced.generation > start.generation);

    let root = test_root("receipt-fence");
    let helper = write_file(&root, "fixture-extract.mjs", FIXTURE_HELPER.as_bytes());
    let normal = write_file(&root, "valid.html", b"<p>valid</p>");
    assert!(spawn_node_extractor_process_global_for_test(
        &[path_str(&normal).as_str()],
        fixture_config(&root, &helper),
    )
    .is_err());
    assert_eq!(extractor_lifecycle_snapshot().births, fenced.births);

    let stale_receipt = receipt.clone();
    let reopened_generation =
        reopen_node_extractors_for_test(receipt).expect("matching receipt must reopen the gate");
    assert_eq!(reopened_generation, fenced.generation);
    assert!(!extractor_lifecycle_snapshot().fenced);

    let current_receipt = fence_advance_and_drain_node_extractors_for_test()
        .await
        .expect("second empty fence should yield a distinct receipt");
    assert!(
        reopen_node_extractors_for_test(stale_receipt).is_err(),
        "receipt from an earlier fence must fail closed"
    );
    assert!(
        extractor_lifecycle_snapshot().fenced,
        "stale receipt rejection must not reopen the current fence"
    );
    reopen_node_extractors_for_test(current_receipt)
        .expect("the current fence receipt must still reopen");
}

#[test]
fn drain_deadline_includes_time_queued_behind_a_saturated_blocking_pool() {
    let _guard = lifecycle_test_guard();
    reset_node_extractor_lifecycle_to_quiescent_for_test();
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .max_blocking_threads(1)
        .enable_time()
        .build()
        .expect("single-worker runtime");

    runtime.block_on(async {
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let blocker = tokio::task::spawn_blocking(move || {
            let _ = started_tx.send(());
            let _ = release_rx.recv();
        });
        started_rx.await.expect("blocking-pool saturator started");

        let started = std::time::Instant::now();
        let error = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            fence_advance_and_drain_node_extractors_for_test(),
        )
        .await
        .expect("drain API exceeded its queued-worker regression guard")
        .unwrap_err();
        assert!(error.contains("drain remained unconfirmed after deadline"));
        assert!(
            started.elapsed() < std::time::Duration::from_secs(4),
            "the API bound must include blocking-pool queue time"
        );
        assert!(extractor_lifecycle_snapshot().fenced);

        release_tx
            .send(())
            .expect("release blocking-pool saturator");
        blocker.await.expect("blocking-pool saturator join");
        let receipt = tokio::time::timeout(
            std::time::Duration::from_secs(1),
            fence_advance_and_drain_node_extractors_for_test(),
        )
        .await
        .expect("detached drain waiter did not finish after pool release")
        .expect("same fence should seal once its waiter is scheduled");
        reopen_node_extractors_for_test(receipt).expect("matching receipt must reopen");
    });
}

#[tokio::test(flavor = "current_thread")]
async fn reopen_after_callback_failure_leaves_gate_fenced_and_receipt_reusable() {
    let _guard = lifecycle_test_guard();
    reset_node_extractor_lifecycle_to_quiescent_for_test();
    let receipt = fence_advance_and_drain_node_extractors_for_test()
        .await
        .expect("empty fence should seal");
    let sealed = extractor_lifecycle_snapshot();

    let callback_error =
        reopen_node_extractors_after_for_test(receipt.clone(), || Err("ready failed".to_string()))
            .unwrap_err();
    assert!(callback_error.contains("ready failed"));
    let still_fenced = extractor_lifecycle_snapshot();
    assert!(still_fenced.fenced);
    assert_eq!(still_fenced.generation, sealed.generation);

    assert_eq!(advance_node_extractor_generation(), sealed.generation);
    enable_node_extractor_generation();
    let after_legacy_calls = extractor_lifecycle_snapshot();
    assert!(after_legacy_calls.fenced);
    assert_eq!(after_legacy_calls.generation, sealed.generation);

    let root = test_root("legacy-sealed-fence");
    let helper = write_file(&root, "fixture-extract.mjs", FIXTURE_HELPER.as_bytes());
    let normal = write_file(&root, "valid.html", b"<p>valid</p>");
    assert!(spawn_node_extractor_process_global_for_test(
        &[path_str(&normal).as_str()],
        fixture_config(&root, &helper),
    )
    .is_err());
    assert_eq!(extractor_lifecycle_snapshot().births, sealed.births);

    let joined_receipt = fence_advance_and_drain_node_extractors_for_test()
        .await
        .expect("retry should observe the original sealed receipt");
    assert_eq!(joined_receipt, receipt);
    reopen_node_extractors_for_test(receipt).expect("the uncorrupted original receipt must reopen");
}

#[tokio::test(flavor = "current_thread")]
async fn admitted_prebirth_run_blocks_drain_until_fence_wins_without_birth() {
    let _guard = lifecycle_test_guard();
    reset_node_extractor_lifecycle_to_quiescent_for_test();
    let root = test_root("admitted-prebirth");
    let helper = write_file(&root, "fixture-extract.mjs", FIXTURE_HELPER.as_bytes());
    let sleep = write_file(&root, "sleep-prebirth.html", b"x");
    let start = extractor_lifecycle_snapshot();

    let control = ExtractorRunControl::new(start.generation)
        .with_process_global()
        .with_prebirth_admission_pause();
    let worker_control = control.clone();
    let sleep_path = path_str(&sleep);
    let worker = std::thread::spawn(move || {
        spawn_node_extractor_process_global_with_control_for_test(
            &[sleep_path.as_str()],
            &worker_control,
            fixture_config(&root, &helper),
        )
    });

    let admitted_deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while extractor_lifecycle_snapshot().admitted == 0
        && std::time::Instant::now() < admitted_deadline
    {
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    assert_eq!(extractor_lifecycle_snapshot().admitted, 1);

    let drain = tokio::spawn(async { fence_advance_and_drain_node_extractors_for_test().await });
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert!(
        !drain.is_finished(),
        "fence must wait for the admitted prebirth row"
    );

    control.release_prebirth_admission_pause();
    let receipt = drain
        .await
        .expect("drain join")
        .expect("fence should complete after the admitted run resolves");
    assert!(
        worker.join().unwrap().is_err(),
        "fence-winning admission must fail before process birth"
    );
    let final_snapshot = extractor_lifecycle_snapshot();
    assert_eq!(final_snapshot.births, start.births);
    assert_eq!(final_snapshot.active, 0);
    assert_eq!(final_snapshot.registered, 0);
    assert_eq!(final_snapshot.admitted, 0);
    reopen_node_extractors_for_test(receipt).expect("matching receipt must reopen after drain");
}

#[tokio::test(flavor = "current_thread")]
async fn test_reset_refuses_to_clear_a_live_admission() {
    let _guard = lifecycle_test_guard();
    reset_node_extractor_lifecycle_to_quiescent_for_test();
    let root = test_root("reset-live-admission");
    let helper = write_file(&root, "fixture-extract.mjs", FIXTURE_HELPER.as_bytes());
    let sleep = write_file(&root, "sleep-reset-live-admission.html", b"x");
    let control = ExtractorRunControl::new(extractor_lifecycle_snapshot().generation)
        .with_process_global()
        .with_prebirth_admission_pause();
    let worker_control = control.clone();
    let sleep_path = path_str(&sleep);
    let worker = std::thread::spawn(move || {
        spawn_node_extractor_process_global_with_control_for_test(
            &[sleep_path.as_str()],
            &worker_control,
            fixture_config(&root, &helper),
        )
    });

    let admitted_deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while extractor_lifecycle_snapshot().admitted == 0
        && std::time::Instant::now() < admitted_deadline
    {
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    let before_reset = extractor_lifecycle_snapshot();
    assert_eq!(before_reset.admitted, 1);
    assert!(
        std::panic::catch_unwind(reset_node_extractor_lifecycle_to_quiescent_for_test).is_err()
    );
    let after_reset = extractor_lifecycle_snapshot();
    assert_eq!(after_reset.admitted, 1);
    assert_eq!(after_reset.generation, before_reset.generation);

    let drain = tokio::spawn(async { fence_advance_and_drain_node_extractors_for_test().await });
    control.release_prebirth_admission_pause();
    let receipt = drain
        .await
        .expect("drain join")
        .expect("fence should complete after the live admission resolves");
    assert!(worker.join().unwrap().is_err());
    reopen_node_extractors_for_test(receipt).expect("matching receipt must reopen");
}

#[tokio::test(flavor = "current_thread")]
async fn born_process_global_helper_drains_once_and_concurrent_callers_join_one_attempt() {
    let _guard = lifecycle_test_guard();
    reset_node_extractor_lifecycle_to_quiescent_for_test();
    let root = test_root("born-helper-drain");
    let helper = write_file(&root, "fixture-extract.mjs", FIXTURE_HELPER.as_bytes());
    let sleep = write_file(&root, "sleep-born-helper.html", b"x");
    let start = extractor_lifecycle_snapshot();
    let control = ExtractorRunControl::new(start.generation).with_process_global();
    let worker_control = control.clone();
    let sleep_path = path_str(&sleep);
    let worker = std::thread::spawn(move || {
        spawn_node_extractor_process_global_with_control_for_test(
            &[sleep_path.as_str()],
            &worker_control,
            fixture_config(&root, &helper),
        )
    });

    wait_registered(&control);
    let pgid = control
        .registered_pid()
        .expect("registered process-global helper pid");
    wait_descendant_receipt(&sleep);

    let first = tokio::spawn(async { fence_advance_and_drain_node_extractors_for_test().await });
    let second = tokio::spawn(async { fence_advance_and_drain_node_extractors_for_test().await });
    let first_receipt = first
        .await
        .expect("first drain join")
        .expect("first drain receipt");
    let second_receipt = second
        .await
        .expect("second drain join")
        .expect("second drain receipt");
    assert_eq!(first_receipt, second_receipt);
    assert!(
        worker.join().unwrap().is_err(),
        "fenced born helper must terminate with generation-loss error"
    );
    assert_eq!(control.exact_wait_count(), 1);
    assert_descendant_terminal(&sleep);
    assert_process_group_absent(pgid);
    let final_snapshot = extractor_lifecycle_snapshot();
    assert_eq!(final_snapshot.active, 0);
    assert_eq!(final_snapshot.registered, 0);
    assert_eq!(final_snapshot.admitted, 0);
    assert_eq!(
        final_snapshot.drain_attempts_started - start.drain_attempts_started,
        1
    );
    reopen_node_extractors_for_test(first_receipt.clone()).expect("matching receipt reopens");
    assert!(
        reopen_node_extractors_for_test(first_receipt).is_err(),
        "sealed receipt is single-use"
    );
}

#[tokio::test(flavor = "current_thread")]
async fn natural_leader_exit_with_inherited_pipe_delays_receipt_until_worker_finishes() {
    let _guard = lifecycle_test_guard();
    reset_node_extractor_lifecycle_to_quiescent_for_test();
    let root = test_root("natural-leader");
    let helper = write_file(&root, "fixture-extract.mjs", FIXTURE_HELPER.as_bytes());
    let orphan = write_file(&root, "orphan-natural.html", b"x");
    let control =
        ExtractorRunControl::new(extractor_lifecycle_snapshot().generation).with_process_global();
    let worker_control = control.clone();
    let orphan_path = path_str(&orphan);
    let worker = std::thread::spawn(move || {
        spawn_node_extractor_process_global_with_control_for_test(
            &[orphan_path.as_str()],
            &worker_control,
            fixture_config(&root, &helper),
        )
    });

    wait_registered(&control);
    let pgid = control
        .registered_pid()
        .expect("registered process-global helper pid");
    wait_descendant_receipt(&orphan);
    let drain = tokio::spawn(async { fence_advance_and_drain_node_extractors_for_test().await });
    let entries = worker.join().unwrap().unwrap();
    let receipt = drain.await.expect("drain join").expect("drain receipt");
    assert_eq!(entries[0].text.as_deref(), Some("ok"));
    assert_eq!(control.exact_wait_count(), 1);
    assert_descendant_terminal(&orphan);
    assert_process_group_absent(pgid);
    let final_snapshot = extractor_lifecycle_snapshot();
    assert_eq!(final_snapshot.active, 0);
    assert_eq!(final_snapshot.registered, 0);
    assert_eq!(final_snapshot.admitted, 0);
    reopen_node_extractors_for_test(receipt).expect("matching receipt reopens");
}

#[tokio::test(flavor = "current_thread")]
async fn delayed_reader_proof_keeps_same_fence_closed_until_later_retry_succeeds() {
    let _guard = lifecycle_test_guard();
    reset_node_extractor_lifecycle_to_quiescent_for_test();
    let root = test_root("delay-retry");
    let helper = write_file(&root, "fixture-extract.mjs", FIXTURE_HELPER.as_bytes());
    let orphan = write_file(&root, "orphan-delay-retry.html", b"x");
    let start = extractor_lifecycle_snapshot();
    let control = ExtractorRunControl::new(start.generation)
        .with_process_global()
        .with_post_wait_reader_delay(std::time::Duration::from_millis(3_500))
        .with_cleanup_confirmation_timeout(std::time::Duration::from_millis(500));
    let worker_control = control.clone();
    let orphan_path = path_str(&orphan);
    let worker = std::thread::spawn(move || {
        spawn_node_extractor_process_global_with_control_for_test(
            &[orphan_path.as_str()],
            &worker_control,
            fixture_config(&root, &helper),
        )
    });

    wait_registered(&control);
    wait_descendant_receipt(&orphan);
    let first_error = fence_advance_and_drain_node_extractors_for_test()
        .await
        .unwrap_err();
    assert!(
        first_error.contains("drain remained unconfirmed"),
        "expected bounded unconfirmed drain, got: {first_error}"
    );
    let fenced = extractor_lifecycle_snapshot();
    assert!(fenced.fenced);
    assert_eq!(
        fenced.drain_attempts_started - start.drain_attempts_started,
        1
    );
    assert!(
        worker.join().unwrap().is_err(),
        "worker must return bounded unconfirmed error while cleanup owner continues"
    );
    tokio::time::sleep(std::time::Duration::from_millis(700)).await;
    let receipt = fence_advance_and_drain_node_extractors_for_test()
        .await
        .expect("same fence should seal after delayed cleanup finishes");
    let final_snapshot = extractor_lifecycle_snapshot();
    assert_eq!(final_snapshot.active, 0);
    assert_eq!(final_snapshot.registered, 0);
    assert_eq!(final_snapshot.admitted, 0);
    assert_eq!(
        final_snapshot.drain_attempts_started - start.drain_attempts_started,
        1
    );
    assert_eq!(control.exact_wait_count(), 1);
    reopen_node_extractors_for_test(receipt).expect("matching receipt reopens");
}

#[tokio::test(flavor = "current_thread")]
async fn requester_cancellation_does_not_cancel_owned_cleanup_or_reopen_gate() {
    let _guard = lifecycle_test_guard();
    reset_node_extractor_lifecycle_to_quiescent_for_test();
    let root = test_root("requester-cancel");
    let helper = write_file(&root, "fixture-extract.mjs", FIXTURE_HELPER.as_bytes());
    let sleep = write_file(&root, "sleep-requester-cancel.html", b"x");
    let control =
        ExtractorRunControl::new(extractor_lifecycle_snapshot().generation).with_process_global();
    let worker_control = control.clone();
    let sleep_path = path_str(&sleep);
    let worker = std::thread::spawn(move || {
        spawn_node_extractor_process_global_with_control_for_test(
            &[sleep_path.as_str()],
            &worker_control,
            fixture_config(&root, &helper),
        )
    });

    wait_registered(&control);
    wait_descendant_receipt(&sleep);
    let abandoned =
        tokio::spawn(async { fence_advance_and_drain_node_extractors_for_test().await });
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    abandoned.abort();
    let _ = abandoned.await;

    assert!(
        worker.join().unwrap().is_err(),
        "cleanup must continue after requester cancellation"
    );
    let sealed = fence_advance_and_drain_node_extractors_for_test()
        .await
        .expect("subsequent waiter should observe the sealed receipt");
    let fenced = extractor_lifecycle_snapshot();
    assert!(
        fenced.fenced,
        "gate must remain closed until explicit reopen"
    );
    assert_eq!(fenced.active, 0);
    assert_eq!(fenced.registered, 0);
    assert_eq!(fenced.admitted, 0);
    reopen_node_extractors_for_test(sealed).expect("explicit reopen still required");
}

#[test]
fn exact_twenty_seven_s56_scenarios_execute_in_each_profile() {
    let _guard = lifecycle_test_guard();
    let manifest: serde_json::Value = serde_json::from_str(include_str!(
        "fixtures/wfs-permission-remediation/required-case-manifest.json"
    )).unwrap();
    let frozen = manifest["templates"]["local_document_extractor_scenarios"]
        .as_array()
        .expect("frozen S56 scenario list");
    let frozen_ids: BTreeSet<_> = frozen
        .iter()
        .map(|scenario| scenario["scenarioId"].as_str().unwrap())
        .collect();
    assert_eq!(frozen.len(), 27);
    assert_eq!(frozen_ids.len(), 27);

    let bundled_node = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("node/bin/node");
    let bundled_node_version = std::process::Command::new(&bundled_node)
        .arg("--version")
        .output()
        .expect("packaged S56 evidence requires bundled Node");
    assert!(bundled_node_version.status.success());
    assert_eq!(
        std::str::from_utf8(&bundled_node_version.stdout)
            .unwrap()
            .trim(),
        "v22.23.1"
    );

    for profile in ["sandboxed", "unrestricted"] {
        let profile_start = extractor_lifecycle_snapshot();
        let root = test_root(profile);
        let helper = write_file(&root, "fixture-extract.mjs", FIXTURE_HELPER.as_bytes());
        let normal = write_file(&root, "valid.html", b"<p>valid</p>");
        let environment = write_file(&root, "environment.html", b"<p>env</p>");
        let mut executed = BTreeSet::new();
        let mut cleanup_receipts = 0usize;

        let run = |path: &Path, control: &ExtractorRunControl, config: ExtractorTestConfig| {
            let owned = path_str(path);
            spawn_node_extractor_for_test(&[owned.as_str()], control, config)
        };

        let control = ExtractorRunControl::new(1);
        let entries = run(&normal, &control, fixture_config(&root, &helper)).unwrap();
        assert_eq!(entries[0].text.as_deref(), Some("ok"));
        assert!(control.was_registered());
        executed.insert("valid-canonical-spawn");

        let control = ExtractorRunControl::new(1).with_mandatory_floor_block();
        assert!(run(&normal, &control, fixture_config(&root, &helper)).is_err());
        assert!(!control.was_registered());
        executed.insert("mandatory-floor-prebirth-block");

        let control = ExtractorRunControl::new(1);
        assert!(
            spawn_node_extractor_for_test(&[], &control, fixture_config(&root, &helper)).is_err()
        );
        assert!(!control.was_registered());
        executed.insert("invalid-input");

        let outside = write_file(
            &std::env::temp_dir(),
            &format!("orion-s56-outside-{}.html", std::process::id()),
            b"x",
        );
        let control = ExtractorRunControl::new(1);
        assert!(run(&outside, &control, fixture_config(&root, &helper)).is_err());
        assert!(!control.was_registered());
        executed.insert("out-of-vault-path");

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let link = root.join("escape.html");
            symlink(&outside, &link).unwrap();
            let control = ExtractorRunControl::new(1);
            assert!(run(&link, &control, fixture_config(&root, &helper)).is_err());
            assert!(!control.was_registered());
        }
        executed.insert("symlink-escape");

        let directory = root.join("directory.html");
        std::fs::create_dir(&directory).unwrap();
        let control = ExtractorRunControl::new(1);
        assert!(run(&directory, &control, fixture_config(&root, &helper)).is_err());
        assert!(!control.was_registered());
        executed.insert("non-regular-input");

        let oversized = write_file(&root, "oversized.html", &vec![b'x'; 2048]);
        let control = ExtractorRunControl::new(1);
        assert!(run(&oversized, &control, fixture_config(&root, &helper)).is_err());
        assert!(!control.was_registered());
        executed.insert("oversized-input");

        let many: Vec<String> = (0..65).map(|_| path_str(&normal)).collect();
        let refs: Vec<&str> = many.iter().map(String::as_str).collect();
        let control = ExtractorRunControl::new(1);
        assert!(
            spawn_node_extractor_for_test(&refs, &control, fixture_config(&root, &helper)).is_err()
        );
        assert!(!control.was_registered());
        executed.insert("excessive-input-count");

        let mut config = fixture_config(&root, &helper);
        config.max_argv_bytes = 1;
        let control = ExtractorRunControl::new(1);
        assert!(run(&normal, &control, config).is_err());
        assert!(!control.was_registered());
        executed.insert("oversized-argv");

        let mut config = fixture_config(&root, &helper);
        config.expected_node_binary = helper.clone();
        let control = ExtractorRunControl::new(1);
        assert!(run(&normal, &control, config).is_err());
        assert!(!control.was_registered());
        executed.insert("substituted-node-binary");

        let other_helper = write_file(&root, "other-helper.mjs", b"process.exit(0)");
        let mut config = fixture_config(&root, &helper);
        config.expected_helper = other_helper;
        let control = ExtractorRunControl::new(1);
        assert!(run(&normal, &control, config).is_err());
        assert!(!control.was_registered());
        executed.insert("substituted-helper");

        let control = ExtractorRunControl::new(1).with_prebirth_timeout();
        assert!(run(&normal, &control, fixture_config(&root, &helper)).is_err());
        assert!(!control.was_registered());
        executed.insert("prebirth-timeout");

        let control = ExtractorRunControl::new(1);
        control.cancel();
        assert!(run(&normal, &control, fixture_config(&root, &helper)).is_err());
        assert!(!control.was_registered());
        executed.insert("prebirth-cancellation");

        let credential_key = "ORION_S56_CREDENTIAL_SENTINEL";
        let credential_sentinel = "must-not-cross-credential";
        std::env::set_var(credential_key, credential_sentinel);
        let control = ExtractorRunControl::new(1);
        let entries = run(&environment, &control, fixture_config(&root, &helper)).unwrap();
        assert!(!entries[0]
            .text
            .as_deref()
            .unwrap_or_default()
            .contains(credential_sentinel));
        std::env::remove_var(credential_key);
        executed.insert("dirty-parent-credential-sentinel-scrubbed-spawn");

        let loader_key = if cfg!(target_os = "macos") {
            "DYLD_ORION_S56_SENTINEL"
        } else {
            "LD_ORION_S56_SENTINEL"
        };
        let loader_sentinel = "must-not-cross-loader";
        std::env::set_var(loader_key, loader_sentinel);
        let control = ExtractorRunControl::new(1);
        let entries = run(&environment, &control, fixture_config(&root, &helper)).unwrap();
        assert!(!entries[0]
            .text
            .as_deref()
            .unwrap_or_default()
            .contains(loader_sentinel));
        std::env::remove_var(loader_key);
        executed.insert("dirty-parent-loader-sentinel-scrubbed-spawn");

        let timeout = write_file(&root, "sleep-timeout.html", b"x");
        let mut config = fixture_config(&root, &helper);
        config.timeout = std::time::Duration::from_millis(500);
        let control = ExtractorRunControl::new(1);
        assert!(run(&timeout, &control, config).is_err());
        assert!(control.was_registered());
        assert_descendant_terminal(&timeout);
        cleanup_receipts += 1;
        executed.insert("postbirth-timeout-cleanup");

        let cancel = write_file(&root, "sleep-cancel.html", b"x");
        run_async_fault(&cancel, fixture_config(&root, &helper), |control| {
            control.cancel()
        });
        cleanup_receipts += 1;
        executed.insert("postbirth-cancellation-cleanup");

        let shutdown = write_file(&root, "sleep-shutdown.html", b"x");
        run_async_fault(&shutdown, fixture_config(&root, &helper), |control| {
            control.shutdown()
        });
        cleanup_receipts += 1;
        executed.insert("parent-shutdown-cleanup");

        let generation = write_file(&root, "sleep-generation.html", b"x");
        run_async_fault(&generation, fixture_config(&root, &helper), |control| {
            control.lose_generation()
        });
        cleanup_receipts += 1;
        executed.insert("generation-loss-cleanup");

        for (scenario, name) in [
            ("malformed-output-cleanup", "malformed.html"),
            ("nonzero-exit-cleanup", "nonzero.html"),
            ("signal-exit-cleanup", "signal.html"),
            ("partial-read-cleanup", "partial.html"),
            ("stdout-limit-cleanup", "stdout-limit.html"),
            ("stderr-limit-cleanup", "stderr-limit.html"),
            ("extracted-output-limit-cleanup", "extracted-limit.html"),
        ] {
            let path = write_file(&root, name, b"x");
            let mut config = fixture_config(&root, &helper);
            if scenario == "stdout-limit-cleanup" || scenario == "stderr-limit-cleanup" {
                config.max_stdout_bytes = 128;
                config.max_stderr_bytes = 128;
            }
            let control = ExtractorRunControl::new(1);
            assert!(run(&path, &control, config).is_err(), "{scenario}");
            assert!(control.was_registered(), "{scenario} missing registration");
            executed.insert(scenario);
        }

        let concurrent = write_file(&root, "sleep-concurrency.html", b"x");
        let mut first_config = fixture_config(&root, &helper);
        first_config.max_concurrency = 1;
        let first_control = ExtractorRunControl::new(1);
        let worker_control = first_control.clone();
        let first_path = path_str(&concurrent);
        let worker = std::thread::spawn(move || {
            spawn_node_extractor_for_test(&[first_path.as_str()], &worker_control, first_config)
        });
        wait_registered(&first_control);
        let before = extractor_lifecycle_snapshot();
        let mut second_config = fixture_config(&root, &helper);
        second_config.max_concurrency = 1;
        let second_control = ExtractorRunControl::new(1);
        assert!(run(&normal, &second_control, second_config).is_err());
        let after = extractor_lifecycle_snapshot();
        assert_eq!(after.births, before.births);
        assert!(!second_control.was_registered());
        wait_descendant_receipt(&concurrent);
        first_control.cancel();
        assert!(worker.join().unwrap().is_err());
        assert_descendant_terminal(&concurrent);
        cleanup_receipts += 1;
        executed.insert("concurrency-limit-rejection");

        assert_eq!(executed, frozen_ids, "{profile} scenario closure drift");

        let inherited_pipe = write_file(&root, "orphan-inherited-pipe.html", b"x");
        let control = ExtractorRunControl::new(1);
        let entries = run(&inherited_pipe, &control, fixture_config(&root, &helper)).unwrap();
        assert_eq!(entries[0].text.as_deref(), Some("ok"));
        assert!(control.was_registered());
        assert_descendant_terminal(&inherited_pipe);
        cleanup_receipts += 1;

        begin_node_extractor_shutdown();
        let births_before_shutdown = extractor_lifecycle_snapshot().births;
        assert!(spawn_node_extractor_process_global_for_test(
            &[path_str(&normal).as_str()],
            fixture_config(&root, &helper),
        )
        .is_err());
        assert_eq!(
            extractor_lifecycle_snapshot().births,
            births_before_shutdown
        );
        enable_node_extractor_generation();

        let global_generation = write_file(&root, "sleep-global-generation.html", b"x");
        let global_path = path_str(&global_generation);
        let global_config = fixture_config(&root, &helper);
        let global_worker = std::thread::spawn(move || {
            spawn_node_extractor_process_global_for_test(&[global_path.as_str()], global_config)
        });
        let registration_deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while extractor_lifecycle_snapshot().registered == 0
            && std::time::Instant::now() < registration_deadline
        {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert_eq!(extractor_lifecycle_snapshot().registered, 1);
        wait_descendant_receipt(&global_generation);
        advance_node_extractor_generation();
        assert!(global_worker.join().unwrap().is_err());
        assert_descendant_terminal(&global_generation);
        cleanup_receipts += 1;

        let final_snapshot = extractor_lifecycle_snapshot();
        assert_eq!(final_snapshot.active, 0);
        assert_eq!(final_snapshot.registered, 0);
        assert_eq!(cleanup_receipts, 7);
        assert_eq!(
            final_snapshot.process_tree_terminations - profile_start.process_tree_terminations,
            final_snapshot.births - profile_start.births,
        );
        eprintln!(
            "[s56] profile={profile} scenarios={} cleanup_receipts={cleanup_receipts} births={} tree_terminations={}",
            executed.len(),
            final_snapshot.births - profile_start.births,
            final_snapshot.process_tree_terminations - profile_start.process_tree_terminations,
        );
        std::fs::remove_dir_all(&root).unwrap();
        let _ = std::fs::remove_file(outside);
    }
}

#[test]
fn structural_constructor_and_helper_guard_is_supplemental() {
    let rust = include_str!("../src/memory/indexer.rs");
    assert_eq!(
        rust.matches("std::process::Command::new(&node_bin)")
            .count(),
        1
    );
    assert!(rust.contains("command.process_group(0)"));
    for windows_job_contract in [
        "JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE",
        "CreateJobObjectW",
        "SetInformationJobObject",
        "AssignProcessToJobObject",
        "TerminateJobObject",
        "OwnedHandle::from_raw_handle",
        "job: std::os::windows::io::OwnedHandle",
        "CREATE_SUSPENDED",
        "NtResumeProcess",
        "_process_boundary.raw_job() as usize",
        "for (_, job_handle) in rows.values()",
        "process_group: std::cell::Cell<Option<i32>>",
        "impl Drop for ExtractorProcessBoundary",
    ] {
        assert!(
            rust.contains(windows_job_contract),
            "Windows Job Object contract missing {windows_job_contract}"
        );
    }
    assert!(!rust.contains("taskkill"));
    let assign = rust.find("process_boundary.assign(&child)").unwrap();
    let register = rust
        .find("let registration = match ExtractorRegistration::new(")
        .unwrap();
    let resume = rust.find("process_boundary.resume(&child)").unwrap();
    let observe = rust.find("let stdout = match child.stdout.take()").unwrap();
    assert!(assign < register && register < resume && resume < observe);
    let exact_wait = rust.find("let status = match self.child.wait()").unwrap();
    let disarm = rust
        .find("self.process_boundary.disarm_signal_authority();")
        .unwrap();
    let absence = rust
        .find("wait_for_boundary_absence(boundary_deadline)")
        .unwrap();
    let stdout_ready = rust
        .find("let stdout = match self.stdout_reader.take()")
        .unwrap();
    assert!(exact_wait < disarm && disarm < absence && absence < stdout_ready);
    assert!(rust.contains(".env_clear()"));
    assert!(rust.contains(".spawn()"));
    assert!(!rust.contains(".output()"));
    assert!(
        !rust.contains(".try_wait("),
        "managed extractor path must not use reaping try_wait"
    );
    for exact_terminal_contract in [
        "libc::waitid(",
        "libc::WNOWAIT",
        "WaitForSingleObject",
        "QueryInformationJobObject",
        "active_processes",
        "wait_for_boundary_absence(",
    ] {
        assert!(
            rust.contains(exact_terminal_contract),
            "exact terminal contract missing {exact_terminal_contract}"
        );
    }

    let lib = include_str!("../src/lib.rs");
    let shutdown = lib.find("fn run_shutdown").unwrap();
    let extractor_fence = lib[shutdown..]
        .find("memory::indexer::fence_advance_and_drain_node_extractors()")
        .unwrap();
    let extractor_failure = lib[shutdown..]
        .find("report.record_failure(\"NodeExtractor\", error)")
        .unwrap();
    let first_service_teardown = lib[shutdown..].find("// 1. CronService FIRST").unwrap();
    assert!(extractor_fence < extractor_failure && extractor_failure < first_service_teardown);
    assert!(!lib.contains("memory::indexer::begin_node_extractor_shutdown();"));
    assert!(!lib.contains("memory::indexer::enable_node_extractor_generation();"));

    let auth = include_str!("../src/commands/auth.rs");
    let extractor_fence = auth
        .find("crate::memory::indexer::fence_advance_and_drain_node_extractors()")
        .unwrap();
    let extractor_reopen = auth
        .find("crate::memory::indexer::reopen_node_extractors_after(")
        .unwrap();
    assert!(extractor_fence < extractor_reopen);
    assert!(!auth.contains("crate::memory::indexer::begin_node_extractor_shutdown()"));
    assert!(!auth.contains("crate::memory::indexer::advance_node_extractor_generation()"));
    assert!(!auth.contains("crate::memory::indexer::enable_node_extractor_generation()"));

    let helper = include_str!("../sidecar/memory/extract.mjs");
    for forbidden in [
        "fetch(",
        "node:http",
        "node:https",
        "child_process",
        "process.env",
    ] {
        assert!(
            !helper.contains(forbidden),
            "helper retained forbidden capability: {forbidden}"
        );
    }
}
