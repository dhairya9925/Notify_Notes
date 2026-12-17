#!/usr/bin/env python3
"""
Phase 6 benchmark & regression check for Notify Notes:
1. Measures cold startup latency and idle RSS memory of the release `notify-notes-daemon`.
2. Measures frontend entry bundle size and verifies CodeMirror, Excalidraw, and Mermaid
   stay isolated in lazy-loaded chunks.
"""

import gzip
import os
import pathlib
import subprocess
import sys
import tempfile
import time

ROOT = pathlib.Path(__file__).resolve().parent.parent
DAEMON_BIN = ROOT / "target" / "release" / "notify-notes-daemon"
CLI_BIN = ROOT / "target" / "release" / "notesapp"
DIST_ASSETS = ROOT / "dist" / "assets"

MAX_DAEMON_RSS_MIB = 25.0
MAX_DAEMON_STARTUP_MS = 1000.0
MAX_ENTRY_JS_KIB = 350.0
MAX_ENTRY_JS_GZIP_KIB = 110.0


def read_vm_rss_kib(pid: int) -> int:
    with open(f"/proc/{pid}/status", "r", encoding="utf-8") as fh:
        for line in fh:
            if line.startswith("VmRSS:"):
                return int(line.split()[1])
    raise RuntimeError(f"VmRSS not found for PID {pid}")


def benchmark_daemon() -> tuple[float, float]:
    if not DAEMON_BIN.exists() or not CLI_BIN.exists():
        raise FileNotFoundError(
            "Release binaries missing. Run `cargo build --release --workspace` first."
        )

    with tempfile.TemporaryDirectory(prefix="nn-bench-") as tmp:
        tmp_path = pathlib.Path(tmp)
        env = os.environ.copy()
        env["NOTIFY_NOTES_DATA_DIR"] = str(tmp_path / "data")
        env["NOTIFY_NOTES_CONFIG_DIR"] = str(tmp_path / "config")
        env["DBUS_SESSION_BUS_ADDRESS"] = "unix:path=/nonexistent"
        sock_path = tmp_path / "daemon.sock"
        env["NOTIFY_NOTES_SOCKET"] = str(sock_path)

        t0 = time.perf_counter()
        proc = subprocess.Popen(
            [str(DAEMON_BIN)],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            startup_ms = None
            for _ in range(200):
                if sock_path.exists():
                    res = subprocess.run(
                        [str(CLI_BIN), "--socket", str(sock_path), "status"],
                        env=env,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        check=False,
                    )
                    if res.returncode == 0:
                        startup_ms = (time.perf_counter() - t0) * 1000.0
                        break
                time.sleep(0.01)

            if startup_ms is None:
                raise RuntimeError("Daemon did not respond within 2s")

            time.sleep(0.5)
            rss_kib = read_vm_rss_kib(proc.pid)
            rss_mib = rss_kib / 1024.0
            return startup_ms, rss_mib
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


def benchmark_frontend_bundles() -> dict[str, tuple[float, float]]:
    if not DIST_ASSETS.exists():
        raise FileNotFoundError("dist/assets missing. Run `pnpm build` first.")

    report: dict[str, tuple[float, float]] = {}
    for p in sorted(DIST_ASSETS.glob("*.js")):
        raw = p.read_bytes()
        gz = gzip.compress(raw)
        name = p.name
        for key in ("index-", "codemirror-", "excalidraw-", "mermaid-", "markdown-"):
            if name.startswith(key) and key != "index-":
                report[key.rstrip("-")] = (len(raw) / 1024.0, len(gz) / 1024.0)
        if name.startswith("index-") and len(raw) < 450_000:
            # Main app entry bundle (distinct from Excalidraw's own internal index chunk)
            report["app-entry"] = (len(raw) / 1024.0, len(gz) / 1024.0)
    return report


def main() -> int:
    startup_ms, rss_mib = benchmark_daemon()
    bundles = benchmark_frontend_bundles()

    print("=== Notify Notes Benchmark & Regression Check ===")
    print(f"Daemon cold startup : {startup_ms:.1f} ms (budget <= {MAX_DAEMON_STARTUP_MS:.0f} ms)")
    print(f"Daemon idle VmRSS   : {rss_mib:.2f} MiB (budget <= {MAX_DAEMON_RSS_MIB:.1f} MiB)")

    if "app-entry" not in bundles:
        print("ERROR: Could not locate main app-entry bundle in dist/assets", file=sys.stderr)
        return 1

    entry_kib, entry_gz_kib = bundles["app-entry"]
    print(
        f"UI entry JS bundle  : {entry_kib:.1f} KiB raw / {entry_gz_kib:.1f} KiB gzip "
        f"(budget <= {MAX_ENTRY_JS_KIB:.0f} KiB / {MAX_ENTRY_JS_GZIP_KIB:.0f} KiB)"
    )

    for lazy_name in ("markdown", "codemirror", "mermaid", "excalidraw"):
        if lazy_name not in bundles:
            print(f"ERROR: Expected lazy chunk '{lazy_name}' missing!", file=sys.stderr)
            return 1
        raw_kib, gz_kib = bundles[lazy_name]
        print(f"Lazy chunk [{lazy_name:10s}]: {raw_kib:.1f} KiB raw / {gz_kib:.1f} KiB gzip")

    failed = False
    if rss_mib > MAX_DAEMON_RSS_MIB:
        print(f"REGRESSION: Daemon VmRSS {rss_mib:.2f} MiB > {MAX_DAEMON_RSS_MIB} MiB", file=sys.stderr)
        failed = True
    if startup_ms > MAX_DAEMON_STARTUP_MS:
        print(f"REGRESSION: Daemon startup {startup_ms:.1f} ms > {MAX_DAEMON_STARTUP_MS} ms", file=sys.stderr)
        failed = True
    if entry_kib > MAX_ENTRY_JS_KIB or entry_gz_kib > MAX_ENTRY_JS_GZIP_KIB:
        print("REGRESSION: UI entry bundle exceeded budget", file=sys.stderr)
        failed = True

    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())

