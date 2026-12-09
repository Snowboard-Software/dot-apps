#!/usr/bin/env python3
"""Reproducible coding-agent & runtime BI benchmark: Dot Apps vs Streamlit vs Evidence.

Runs 100% real, local measurements against examples/data/warehouse.duckdb:
  1. Authoring footprint (exact non-blank, non-comment LoC and file count)
  2. Live interaction latency in real Chromium via Playwright (5 trials, median ms)
     - View transform (Raw -> Rebase 100)
     - Filter change (Region: All -> EMEA)
  3. Browserless CI bug-catch rate across 5 injected realistic coding-agent bugs
     - Dot Apps: `dot-app validate --execute --json`
     - Streamlit: `python -m py_compile` + `ruff check`

Usage:
    uv run python benchmarks/agent-bi-bench/run_bench.py
"""

from __future__ import annotations

import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import duckdb

BENCH_DIR = Path(__file__).resolve().parent
REPO_ROOT = BENCH_DIR.parents[1]
APPS_DIR = BENCH_DIR / "apps"
DB_PATH = REPO_ROOT / "examples" / "data" / "warehouse.duckdb"
RESULTS_PATH = BENCH_DIR / "results.json"

DOT_PORT = 8531
STREAMLIT_PORT = 8532
TRIALS = 5


def count_loc(path: Path) -> int:
    """Count non-blank, non-comment lines of code."""
    suffix = path.suffix.lower()
    in_html_comment = False
    count = 0
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line:
            continue
        if suffix in (".py", ".yaml", ".yml"):
            if line.startswith("#"):
                continue
        elif suffix == ".sql":
            if line.startswith("--"):
                continue
        elif suffix in (".app", ".html", ".md"):
            if in_html_comment:
                if "-->" in line:
                    in_html_comment = False
                continue
            if line.startswith("<!--"):
                if "-->" not in line:
                    in_html_comment = True
                continue
        count += 1
    return count


def measure_authoring_footprint() -> dict[str, Any]:
    """Measure exact non-blank, non-comment LoC and file count for each framework."""
    suites: dict[str, list[Path]] = {
        "dot_apps": [
            APPS_DIR / "dot_apps" / "connections.yaml",
            APPS_DIR / "dot_apps" / "revenue_dashboard.app",
            APPS_DIR / "dot_apps" / "board_memo.app",
        ],
        "streamlit": [
            APPS_DIR / "streamlit" / "revenue_dashboard.py",
            APPS_DIR / "streamlit" / "board_memo.py",
        ],
        "evidence": [
            APPS_DIR / "evidence" / "sources" / "warehouse" / "connection.yaml",
            APPS_DIR / "evidence" / "sources" / "warehouse" / "orders.sql",
            APPS_DIR / "evidence" / "pages" / "index.md",
            APPS_DIR / "evidence" / "pages" / "memo.md",
        ],
    }

    result: dict[str, Any] = {}
    for framework, files in suites.items():
        file_stats = []
        total_loc = 0
        app_only_loc = 0
        for f in files:
            loc = count_loc(f)
            total_loc += loc
            is_config = f.suffix.lower() in (".yaml", ".yml")
            if not is_config:
                app_only_loc += loc
            file_stats.append(
                {
                    "path": str(f.relative_to(BENCH_DIR)),
                    "loc": loc,
                    "is_config": is_config,
                }
            )
        result[framework] = {
            "total_loc": total_loc,
            "app_only_loc": app_only_loc,
            "file_count": len(files),
            "files": file_stats,
        }
    return result


def find_playwright_python() -> str:
    """Locate a Python interpreter with Playwright + Chromium installed."""
    shot_scraper = Path("/Users/rick/.local/bin/shot-scraper")
    if shot_scraper.exists():
        first_line = shot_scraper.read_text(encoding="utf-8", errors="ignore").splitlines()[0]
        if first_line.startswith("#!"):
            candidate = first_line[2:].strip().split()[0]
            if Path(candidate).exists():
                return candidate
    return sys.executable


def wait_http(url: str, timeout: float = 30.0) -> None:
    deadline = time.monotonic() + timeout
    last_err: Exception | None = None
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2) as resp:
                if resp.status == 200:
                    return
        except Exception as exc:
            last_err = exc
        time.sleep(0.15)
    raise RuntimeError(f"Timed out waiting for {url}: {last_err}")


PLAYWRIGHT_HARNESS = r"""
import json
import statistics
import sys
from playwright.sync_api import sync_playwright

dot_url = sys.argv[1]
st_url = sys.argv[2]
trials = int(sys.argv[3])

WAIT_UPDATE_JS = '''([predicateSrc, timeoutMs]) => new Promise((resolve, reject) => {
  const pred = eval(predicateSrc);
  const startFallback = performance.now();
  const finish = () => {
    requestAnimationFrame(() => {
      const t0 = typeof window.__benchT0 === 'number' ? window.__benchT0 : startFallback;
      const elapsed = performance.now() - t0;
      window.__benchT0 = null;
      resolve(elapsed);
    });
  };
  if (pred()) {
    finish();
    return;
  }
  const obs = new MutationObserver(() => {
    if (pred()) {
      obs.disconnect();
      clearTimeout(timer);
      finish();
    }
  });
  obs.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
  const timer = setTimeout(() => {
    obs.disconnect();
    reject(new Error("Timed out waiting for DOM update"));
  }, timeoutMs);
})'''

ARM_TIMESTAMP_JS = '''() => {
  window.__benchT0 = null;
  const capture = () => {
    if (window.__benchT0 === null) {
      window.__benchT0 = performance.now();
    }
  };
  document.addEventListener('pointerdown', capture, { capture: true, once: true });
  document.addEventListener('click', capture, { capture: true, once: true });
}'''


def summarize(samples):
    return {
        "trials_ms": [round(x, 2) for x in samples],
        "median_ms": round(statistics.median(samples), 2),
        "mean_ms": round(statistics.mean(samples), 2),
        "min_ms": round(min(samples), 2),
        "max_ms": round(max(samples), 2),
    }


def bench_dot_apps(browser):
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    network_events = []
    page.on("request", lambda req: network_events.append(req.url))

    page.goto(dot_url, wait_until="networkidle")
    page.wait_for_selector("[data-dot-id='filter:region']", timeout=15000)
    page.wait_for_function("() => document.body.innerText.includes('$9.2M')", timeout=15000)
    page.wait_for_function(
        "() => Array.from(document.querySelectorAll('svg text')).some(t => (t.textContent || '').includes('$450K') || (t.textContent || '').includes('$400K'))",
        timeout=15000,
    )
    page.wait_for_timeout(400)

    is_rebased = "() => { const txts = Array.from(document.querySelectorAll('svg text')).map(t => (t.textContent||'').trim()); return txts.includes('100') && txts.includes('120') && !txts.includes('$450K'); }"
    is_raw = "() => { const txts = Array.from(document.querySelectorAll('svg text')).map(t => (t.textContent||'').trim()); return txts.includes('$450K') || txts.includes('$400K'); }"

    # 1. View transform: Raw -> Rebase 100 (1 warmup + N measured)
    view_samples = []
    view_requests = []
    for i in range(trials + 1):
        network_events.clear()
        page.evaluate(ARM_TIMESTAMP_JS)
        page.get_by_role("button", name="Rebase 100").click()
        elapsed = page.evaluate(WAIT_UPDATE_JS, [is_rebased, 10000])
        if i > 0:
            view_samples.append(elapsed)
            view_requests.append(len(network_events))
        # Reset back to Raw
        page.get_by_role("button", name="Raw").click()
        page.wait_for_function(is_raw, timeout=10000)
        page.wait_for_timeout(150)

    # 2. Filter change: Region All -> EMEA (1 warmup + N measured)
    is_emea = "() => { const txt = document.body.innerText; const svgs = Array.from(document.querySelectorAll('svg text')).map(t => (t.textContent||'').trim()); return txt.includes('$2.7M') && !txt.includes('$9.2M') && !svgs.includes('$450K'); }"
    is_all = "() => { const txt = document.body.innerText; const svgs = Array.from(document.querySelectorAll('svg text')).map(t => (t.textContent||'').trim()); return txt.includes('$9.2M') && (svgs.includes('$450K') || svgs.includes('$400K')); }"

    filter_samples = []
    filter_requests = []
    for i in range(trials + 1):
        # Open Region dropdown first so dropdown open animation is excluded identically across frameworks
        page.locator("[data-dot-id='filter:region']").click()
        popover = page.locator("[data-reka-popper-content-wrapper]")
        popover.wait_for(state="visible", timeout=5000)
        emea_opt = popover.locator("[role='option']:has-text('EMEA'), button:has-text('EMEA'), div:text-is('EMEA')").first
        emea_opt.wait_for(state="visible", timeout=5000)

        network_events.clear()
        page.evaluate(ARM_TIMESTAMP_JS)
        emea_opt.click()
        elapsed = page.evaluate(WAIT_UPDATE_JS, [is_emea, 10000])
        if i > 0:
            filter_samples.append(elapsed)
            filter_requests.append(len(network_events))

        # Reset Region back to All
        page.locator("[data-dot-id='filter:region']").click()
        popover.wait_for(state="visible", timeout=5000)
        clear_btn = popover.locator("[role='option']:has-text('All'), button:has-text('All'), button:has-text('Clear'), [role='option']:has-text('EMEA'), button:has-text('EMEA')").first
        clear_btn.wait_for(state="visible", timeout=5000)
        clear_btn.click()
        page.wait_for_function(is_all, timeout=10000)
        page.wait_for_timeout(200)

    page.close()
    return {
        "view_transform_rebase100": {
            **summarize(view_samples),
            "backend_requests_per_trial": view_requests,
        },
        "filter_region_emea": {
            **summarize(filter_samples),
            "backend_requests_per_trial": filter_requests,
        },
    }


def bench_streamlit(browser):
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    ws_frames = []

    def on_ws(ws):
        ws.on("framesent", lambda payload: ws_frames.append("sent"))

    page.on("websocket", on_ws)

    page.goto(st_url, wait_until="networkidle")
    page.wait_for_selector("[data-testid='stMetricValue']", timeout=20000)
    page.wait_for_selector(".js-plotly-plot .ytick text", timeout=20000)
    page.wait_for_function("() => document.querySelector(\"[data-testid='stMetricValue']\")?.innerText.includes('$9,208,268')", timeout=15000)
    page.wait_for_timeout(500)

    is_rebased = "() => { const p = document.querySelectorAll('.js-plotly-plot')[0]; if (!p) return false; const txts = Array.from(p.querySelectorAll('.ytick text')).map(t => (t.textContent||'').trim()); return txts.some(t => t === '100.0' || t === '120.0' || t === '100' || t === '120'); }"
    is_raw = "() => { const p = document.querySelectorAll('.js-plotly-plot')[0]; if (!p) return false; const txts = Array.from(p.querySelectorAll('.ytick text')).map(t => (t.textContent||'').trim()); return txts.some(t => t.startsWith('$')); }"

    # 1. View transform: Raw -> Rebase 100 (1 warmup + N measured)
    view_samples = []
    view_ws_frames = []
    for i in range(trials + 1):
        ws_frames.clear()
        page.evaluate(ARM_TIMESTAMP_JS)
        page.locator("button:has-text('Rebase 100')").click()
        elapsed = page.evaluate(WAIT_UPDATE_JS, [is_rebased, 15000])
        if i > 0:
            view_samples.append(elapsed)
            view_ws_frames.append(len(ws_frames))
        # Reset back to Raw
        page.locator("button:has-text('Raw')").click()
        page.wait_for_function(is_raw, timeout=15000)
        page.wait_for_timeout(200)

    # 2. Filter change: Region All -> EMEA (1 warmup + N measured)
    is_emea = "() => { const m = document.querySelector(\"[data-testid='stMetricValue']\")?.innerText || ''; const p = document.querySelectorAll('.js-plotly-plot')[0]; const txts = p ? Array.from(p.querySelectorAll('.ytick text')).map(t => (t.textContent||'').trim()) : []; return m.includes('$2,692,127') && !txts.includes('$400,000') && txts.length > 0; }"
    is_all = "() => { const m = document.querySelector(\"[data-testid='stMetricValue']\")?.innerText || ''; const p = document.querySelectorAll('.js-plotly-plot')[0]; const txts = p ? Array.from(p.querySelectorAll('.ytick text')).map(t => (t.textContent||'').trim()) : []; return m.includes('$9,208,268') && (txts.includes('$400,000') || txts.includes('$450,000') || txts.includes('$350,000')); }"

    filter_samples = []
    filter_ws_frames = []
    for i in range(trials + 1):
        # Open Region selectbox first (excluded from timer, identical to Dot Apps)
        page.locator("[data-testid='stSelectbox']").first.get_by_role("combobox").click()
        emea_opt = page.get_by_role("option", name="EMEA")
        emea_opt.wait_for(state="visible", timeout=5000)

        ws_frames.clear()
        page.evaluate(ARM_TIMESTAMP_JS)
        emea_opt.click()
        elapsed = page.evaluate(WAIT_UPDATE_JS, [is_emea, 15000])
        if i > 0:
            filter_samples.append(elapsed)
            filter_ws_frames.append(len(ws_frames))

        # Reset back to All
        page.locator("[data-testid='stSelectbox']").first.get_by_role("combobox").click()
        all_opt = page.get_by_role("option", name="All")
        all_opt.wait_for(state="visible", timeout=5000)
        all_opt.click()
        page.wait_for_function(is_all, timeout=15000)
        page.wait_for_timeout(250)

    page.close()
    return {
        "view_transform_rebase100": {
            **summarize(view_samples),
            "ws_frames_sent_per_trial": view_ws_frames,
        },
        "filter_region_emea": {
            **summarize(filter_samples),
            "ws_frames_sent_per_trial": filter_ws_frames,
        },
    }


with sync_playwright() as p:
    browser = p.chromium.launch()
    chromium_version = browser.version
    dot_res = bench_dot_apps(browser)
    st_res = bench_streamlit(browser)
    browser.close()

print(json.dumps({"chromium_version": chromium_version, "dot_apps": dot_res, "streamlit": st_res}))
"""


def measure_live_latency() -> dict[str, Any]:
    """Start Dot Apps (8531) and Streamlit (8532) and run Playwright Chromium latency trials."""
    dot_proc = subprocess.Popen(
        [
            "uv",
            "run",
            "dot-app",
            "serve",
            str(APPS_DIR / "dot_apps"),
            "--host",
            "127.0.0.1",
            "--port",
            str(DOT_PORT),
        ],
        cwd=str(REPO_ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    st_proc = subprocess.Popen(
        [
            "uv",
            "run",
            "--with",
            "streamlit",
            "--with",
            "duckdb",
            "--with",
            "plotly",
            "--with",
            "pandas",
            "streamlit",
            "run",
            str(APPS_DIR / "streamlit" / "revenue_dashboard.py"),
            "--server.address",
            "127.0.0.1",
            "--server.port",
            str(STREAMLIT_PORT),
            "--server.headless",
            "true",
            "--browser.gatherUsageStats",
            "false",
        ],
        cwd=str(REPO_ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )

    try:
        wait_http(f"http://127.0.0.1:{DOT_PORT}/health")
        wait_http(f"http://127.0.0.1:{STREAMLIT_PORT}/_stcore/health")

        pw_python = find_playwright_python()
        proc = subprocess.run(
            [
                pw_python,
                "-c",
                PLAYWRIGHT_HARNESS,
                f"http://127.0.0.1:{DOT_PORT}/app/revenue_dashboard",
                f"http://127.0.0.1:{STREAMLIT_PORT}",
                str(TRIALS),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"Playwright harness failed (rc={proc.returncode}):\n{proc.stderr}\n{proc.stdout}")
        data = json.loads(proc.stdout.strip().splitlines()[-1])
        data["methodology"] = (
            "Real Chromium (Playwright), 1 warmup + 5 measured trials per interaction; "
            "click-to-paint elapsed ms measured via capture-phase pointerdown/click timestamp "
            "to MutationObserver + requestAnimationFrame after visible DOM/SVG update. "
            "Dropdown open animation excluded identically for both frameworks."
        )
        return data
    finally:
        for proc in (dot_proc, st_proc):
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)


def measure_ci_bug_catch() -> dict[str, Any]:
    """Inject 5 realistic coding-agent bugs into temp copies and run headless CI checks."""
    bugs = [
        {
            "id": "sql_column_typo",
            "label": "SQL column typo (`SUM(revneue)`)",
            "dot_mutate": lambda text: text.replace(
                "ROUND(SUM(revenue), 0) AS total_revenue",
                "ROUND(SUM(revneue), 0) AS total_revenue",
                1,
            ),
            "st_mutate": lambda text: text.replace(
                "ROUND(SUM(revenue), 0) AS total_revenue",
                "ROUND(SUM(revneue), 0) AS total_revenue",
                1,
            ),
            "rename_db_col": False,
        },
        {
            "id": "broken_chart_binding",
            "label": "Broken chart column binding (`gross_rev`)",
            "dot_mutate": lambda text: text.replace('y="revenue,target"', 'y="gross_rev,target"', 1),
            "st_mutate": lambda text: text.replace('view_monthly["revenue"]', 'view_monthly["gross_rev"]', 1),
            "rename_db_col": False,
        },
        {
            "id": "invalid_chart_type",
            "label": "Invalid chart type (`bar-3d` / `stack-3d`)",
            "dot_mutate": lambda text: text.replace('type="stacked-bar"', 'type="bar-3d"', 1),
            "st_mutate": lambda text: text.replace('barmode="stack"', 'barmode="stack-3d"', 1),
            "rename_db_col": False,
        },
        {
            "id": "dangling_filter_ref",
            "label": "Dangling filter reference (`$regin` / `regin_val`)",
            "dot_mutate": lambda text: text.replace(
                "WHERE ($region IS NULL OR region = $region)",
                "WHERE ($regin IS NULL OR region = $regin)",
                1,
            ),
            "st_mutate": lambda text: text.replace(
                "sql_params = [region_val, region_val,",
                "sql_params = [regin_val, regin_val,",
                1,
            ),
            "rename_db_col": False,
        },
        {
            "id": "schema_rename",
            "label": "Warehouse schema rename (`revenue` -> `booked_revenue`)",
            "dot_mutate": lambda text: text,
            "st_mutate": lambda text: text,
            "rename_db_col": True,
        },
    ]

    dot_src = (APPS_DIR / "dot_apps" / "revenue_dashboard.app").read_text(encoding="utf-8")
    st_src = (APPS_DIR / "streamlit" / "revenue_dashboard.py").read_text(encoding="utf-8")

    dot_results = []
    st_results = []

    for bug in bugs:
        with tempfile.TemporaryDirectory(prefix=f"bench_{bug['id']}_") as td:
            td_path = Path(td)
            db_copy = td_path / "warehouse.duckdb"
            shutil.copy2(DB_PATH, db_copy)
            if bug["rename_db_col"]:
                con = duckdb.connect(str(db_copy))
                con.execute("ALTER TABLE orders RENAME COLUMN revenue TO booked_revenue")
                con.close()

            # --- Dot Apps headless validation ---
            dot_dir = td_path / "dot_app"
            dot_dir.mkdir()
            (dot_dir / "connections.yaml").write_text(
                f"connections:\n  warehouse:\n    type: duckdb\n    path: {db_copy}\n    read_only: true\n    default: true\n",
                encoding="utf-8",
            )
            mutated_dot = bug["dot_mutate"](dot_src)
            if not bug["rename_db_col"] and mutated_dot == dot_src:
                raise RuntimeError(f"Dot mutation for {bug['id']} was a no-op")
            (dot_dir / "revenue_dashboard.app").write_text(mutated_dot, encoding="utf-8")

            t0 = time.perf_counter()
            dot_proc = subprocess.run(
                ["uv", "run", "dot-app", "validate", "--execute", "--json", str(dot_dir)],
                cwd=str(REPO_ROOT),
                capture_output=True,
                text=True,
                check=False,
            )
            dot_ms = round((time.perf_counter() - t0) * 1000, 1)
            dot_caught = dot_proc.returncode != 0
            dot_diag = ""
            try:
                parsed = json.loads(dot_proc.stdout)
                if parsed.get("issues"):
                    first = parsed["issues"][0]
                    dot_diag = f"[{first.get('code') or 'SQL'}] line {first.get('line')}: {first.get('message', '').splitlines()[0]}"
            except json.JSONDecodeError:
                dot_diag = (dot_proc.stdout or dot_proc.stderr).strip()[:240]

            dot_results.append(
                {
                    "id": bug["id"],
                    "label": bug["label"],
                    "caught": dot_caught,
                    "exit_code": dot_proc.returncode,
                    "elapsed_ms": dot_ms,
                    "diagnostic": dot_diag,
                }
            )

            # --- Streamlit headless static CI (`py_compile` + `ruff check`) ---
            st_file = td_path / "revenue_dashboard.py"
            mutated_st = bug["st_mutate"](st_src).replace(
                'Path(__file__).resolve().parents[4] / "examples" / "data" / "warehouse.duckdb"',
                f"Path({str(db_copy)!r})",
            )
            if not bug["rename_db_col"] and mutated_st == st_src.replace(
                'Path(__file__).resolve().parents[4] / "examples" / "data" / "warehouse.duckdb"',
                f"Path({str(db_copy)!r})",
            ):
                raise RuntimeError(f"Streamlit mutation for {bug['id']} was a no-op")
            st_file.write_text(mutated_st, encoding="utf-8")

            t0 = time.perf_counter()
            pyc_proc = subprocess.run(
                ["uv", "run", "python", "-m", "py_compile", str(st_file)],
                cwd=str(REPO_ROOT),
                capture_output=True,
                text=True,
                check=False,
            )
            ruff_proc = subprocess.run(
                ["uv", "run", "ruff", "check", "--no-fix", str(st_file)],
                cwd=str(REPO_ROOT),
                capture_output=True,
                text=True,
                check=False,
            )
            st_ms = round((time.perf_counter() - t0) * 1000, 1)
            st_caught = (pyc_proc.returncode != 0) or (ruff_proc.returncode != 0)
            st_diag = ((pyc_proc.stderr or "") + (ruff_proc.stdout or "") + (ruff_proc.stderr or "")).strip()
            st_diag = st_diag.splitlines()[0] if st_diag else "Passed with 0 errors (bug uncaught)"

            st_results.append(
                {
                    "id": bug["id"],
                    "label": bug["label"],
                    "caught": st_caught,
                    "py_compile_rc": pyc_proc.returncode,
                    "ruff_rc": ruff_proc.returncode,
                    "elapsed_ms": st_ms,
                    "diagnostic": st_diag,
                }
            )

    return {
        "total_bugs": len(bugs),
        "dot_apps": {
            "command": "dot-app validate --execute --json",
            "caught_count": sum(1 for r in dot_results if r["caught"]),
            "total": len(bugs),
            "cases": dot_results,
        },
        "streamlit": {
            "command": "python -m py_compile && ruff check",
            "caught_count": sum(1 for r in st_results if r["caught"]),
            "total": len(bugs),
            "cases": st_results,
        },
    }


def collect_environment() -> dict[str, Any]:
    def cmd_out(cmd: list[str]) -> str:
        proc = subprocess.run(cmd, cwd=str(REPO_ROOT), capture_output=True, text=True, check=False)
        return (
            (proc.stdout or proc.stderr).strip().splitlines()[0] if (proc.stdout or proc.stderr).strip() else "unknown"
        )

    cpu = platform.processor() or "unknown"
    if platform.system() == "Darwin":
        brand = cmd_out(["sysctl", "-n", "machdep.cpu.brand_string"])
        if brand and brand != "unknown":
            cpu = brand

    return {
        "timestamp_utc": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "os": f"{platform.system()} {platform.mac_ver()[0] or platform.release()}",
        "arch": platform.machine(),
        "cpu": cpu,
        "cpu_count": os.cpu_count(),
        "python": platform.python_version(),
        "dot_apps": cmd_out(["uv", "run", "dot-app", "--version"]),
        "streamlit": cmd_out(
            [
                "uv",
                "run",
                "--with",
                "streamlit",
                "--with",
                "duckdb",
                "--with",
                "plotly",
                "--with",
                "pandas",
                "streamlit",
                "--version",
            ]
        ),
        "duckdb": duckdb.__version__,
        "ruff": cmd_out(["uv", "run", "ruff", "--version"]),
        "dataset": "examples/data/warehouse.duckdb (orders: 1,152 rows, 2025-01-15..2026-12-15)",
    }


def main() -> None:
    print("[1/4] Collecting environment metadata...")
    env = collect_environment()

    print("[2/4] Measuring authoring footprint (LoC & file count)...")
    footprint = measure_authoring_footprint()

    print("[3/4] Measuring browserless CI bug-catch rate (5 injected bugs)...")
    ci_catch = measure_ci_bug_catch()

    print(f"[4/4] Measuring live Chromium interaction latency ({TRIALS} trials each)...")
    latency = measure_live_latency()
    env["chromium"] = latency.pop("chromium_version", "unknown")

    results = {
        "environment": env,
        "authoring_footprint": footprint,
        "live_interaction_latency": latency,
        "browserless_ci_bug_catch": ci_catch,
    }
    RESULTS_PATH.write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")
    print(f"\nSaved results to {RESULTS_PATH}")
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
