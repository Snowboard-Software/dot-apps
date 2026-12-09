#!/usr/bin/env python3
"""Reproducible AI coding-agent creation time & cost benchmark (v3 — 4-App Suite): Dot Apps vs. Streamlit.

Runs real headless Codex CLI (`gpt-6.2-sol`, `medium` reasoning effort) in clean,
isolated workspaces against `examples/data/warehouse.duckdb` to build a 4-app suite
covering BI dashboards, narrative reporting, simulation, and an operational
Python + CSV upload + write-back action lab that naturally favors Streamlit's
imperative structure. Every trial is independently verified in headless Chromium.

4-App Suite (100% identical specification for both frameworks):
  1. `revenue_dashboard`: Live Region/Segment/Product filters, 4 KPIs with sparklines,
     Monthly Revenue vs. Target with interactive view transforms (Raw / Rebase 100 /
     % change, Smooth 1..6 mo, Linear / Log), Stacked Bar by Product, cross-filtering
     Region x Product Margin Heatmap, and Tabbed Performance Hierarchy (Region -> Segment
     -> Product) + Quarterly Pivot table.
  2. `board_memo`: Narrative executive board memo with live formatted metrics, 4 KPIs,
     Quarterly Segment Margin Heatmap, and Regional scorecard table.
  3. `arr_simulator`: Interactive Python + Plotly ARR Growth Simulator with live sliders
     (Starting ARR, Growth %, Churn %, Horizon 12/24/36), 3 projection KPIs, Plotly
     confidence-band fan chart, and monthly projection table.
  4. `pricing_cohort_lab` (Streamlit-favored hybrid Python/operational app): DuckDB-backed
     Pricing & Elasticity Scenario Lab with Segment filter, Price Change % & Elasticity
     sliders, Volume-Cap toggle, optional per-product CSV override upload, conditional
     negative-impact warning alert, `Log Scenario` write-back button appending to
     `./scenario_log.json`, 4 KPIs, Plotly Baseline vs. Projected Revenue chart, and
     per-product scenario breakdown table.

Usage:
    uv run python benchmarks/agent-bi-bench/run_creation_bench.py --trials 2
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import shutil
import socket
import statistics
import subprocess
import sys
import tempfile
import time
import urllib.request
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

BENCH_DIR = Path(__file__).resolve().parent
REPO_ROOT = BENCH_DIR.parents[1]
DB_PATH = REPO_ROOT / "examples" / "data" / "warehouse.duckdb"
OUT_PATH = BENCH_DIR / "creation_results.json"

DEFAULT_CODEX_PATHS = [
    Path("/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"),
    Path("/opt/homebrew/bin/codex"),
    Path("/usr/local/bin/codex"),
]

# Published OpenAI API standard pricing (<=272K context) in USD per 1M tokens
MODEL_PRICING_PER_1M: dict[str, dict[str, float]] = {
    "gpt-6.2-sol": {
        "input": 2.00,
        "cached_input": 0.10,
        "output": 10.00,
    },
    "gpt-6.2-astra": {
        "input": 8.00,
        "cached_input": 0.40,
        "output": 40.00,
    },
}

SHARED_SPEC = """Build a 4-app executive BI, Python simulation & pricing scenario suite backed by `./data/warehouse.duckdb`.
Work strictly inside the current workspace directory; do NOT read or search files outside this directory (other than running the provided CLI/Python binaries).

Database schema (table `orders`, 1,152 rows, 2025-01-15 to 2026-12-15):
- `order_id` (VARCHAR)
- `order_date` (DATE)
- `region` (VARCHAR: 'North America', 'EMEA', 'APAC', 'LATAM')
- `segment` (VARCHAR: 'Enterprise', 'Mid-Market', 'SMB')
- `product` (VARCHAR: 'Core Platform', 'Analytics Pro', 'Semantic Engine', 'Embedded SDK')
- `revenue` (DOUBLE)
- `target_revenue` (DOUBLE)
- `cost` (DOUBLE)
- `deals` (BIGINT)
- `won_deals` (BIGINT)

Metric definitions (over all matching rows in `orders`):
- Total Revenue: `SUM(revenue)` (unfiltered: ~$9.2M / $9,208,268; EMEA: ~$2.69M / $2,692,127)
- Gross Margin: `SUM(revenue - cost) / NULLIF(SUM(revenue), 0)` (unfiltered: ~72.1%)
- Won Deals: `SUM(won_deals)` (unfiltered: 4,156)
- Avg Deal Size: `SUM(revenue) / NULLIF(SUM(won_deals), 0)` (unfiltered: ~$2,216)

Deliverables (4 files in the current workspace):
1. Main Executive Revenue Dashboard (`{dash_file}`):
   - Live filters for `Region` (All + 4 regions), `Segment` (All + 3 segments), and `Product` (All + 4 products) updating all KPIs, charts, and tables.
   - 4 KPI cards with monthly sparklines: Total Revenue, Gross Margin, Won Deals, Avg Deal Size.
   - Monthly Revenue vs. Target (`target_revenue`) line chart (`DATE_TRUNC('month', order_date)`) with interactive view controls:
     - Basis selector: `Raw`, `Rebase 100`, `% change`
     - Trailing moving-average smoothing slider `Smooth (mo)` from 1 to 6
     - Y-axis scale toggle: `Linear` / `Log`
   - Monthly Revenue by Product stacked bar chart.
   - Region x Product Gross Margin heatmap that cross-filters the dashboard by `product` on click.
   - Tabbed bottom section with two tabs:
     - Tab 1 (`Performance Hierarchy`): grouped hierarchy by `region -> segment -> product` showing Revenue, Target, `% vs Target`, and Gross Margin.
     - Tab 2 (`Quarterly Pivot`): Region x Quarter (`YYYY-Q#`) Revenue pivot table.
2. Narrative Executive Board Memo (`{memo_file}`):
   - Executive narrative prose embedding live formatted Total Revenue and Gross Margin figures from DuckDB.
   - 4 headline KPIs.
   - Quarterly Segment Gross Margin heatmap.
   - Regional performance scorecard table (`region`, `revenue`, `target_revenue`, `gross_margin`).
3. Interactive Python & Plotly ARR Growth Simulator (`{sim_file}`):
   - Live controls: `Starting ARR ($k)` slider (500..5000, step 100, default 1500), `Monthly Growth (%)` slider (0..20, step 0.5, default 8.0), `Monthly Churn (%)` slider (0..10, step 0.5, default 1.5), and `Horizon (mo)` selector (12, 24, 36; default 24).
   - Monthly compound projection using `net_rate = (growth - churn) / 100.0`, with downside (`net_rate - 0.015`) and upside (`net_rate + 0.015`) confidence bands over months `M01..M{{horizon}}`.
   - 3 KPI cards: `Projected Ending ARR` (default ~$6.8M), `Ending MRR` (`ending_arr / 12`), and `ARR Multiple` (`ending_arr / starting_arr`, e.g. `4.5x`).
   - Plotly confidence-band fan chart (`Projected ARR` line + shaded downside/upside band).
   - Monthly projection table (`Month`, `Projected ARR`, `Downside`, `Upside`, `Net New MRR`).
4. Interactive Pricing & Elasticity Scenario Lab (`{lab_file}`):
   - Loads baseline product revenue & cost from `./data/warehouse.duckdb` filtered by `Segment` (`All`, `Enterprise`, `Mid-Market`, `SMB`).
   - Live controls: `Segment` select (default All), `Price Change (%)` slider (-20..30, step 2.5, default 5.0), `Price Elasticity` slider (-2.0..0.0, step 0.1, default -0.6), `Volume Cap (-40% floor)` toggle (default true), and optional `Custom Overrides CSV` file upload (accepts `.csv` with `product,price_change_pct` columns overriding the global slider for matching products).
   - Python pricing model per product:
     - `price_mult = 1.0 + (pct / 100.0)`
     - `vol_mult = 1.0 + elasticity * (pct / 100.0)` (clamped to `max(0.60, vol_mult)` when Volume Cap toggle is true, else `max(0.0, vol_mult)`)
     - `projected_revenue = baseline_revenue * price_mult * vol_mult`
     - `projected_cost = baseline_cost * vol_mult`
     - `net_impact = projected_revenue - baseline_revenue`
     - `projected_margin = (projected_revenue - projected_cost) / projected_revenue` (at defaults: Baseline ~$9.2M, Projected ~$9.4M, Net Impact ~+$170K, Projected Margin ~73.4%).
   - 4 KPIs: `Baseline Revenue`, `Projected Revenue`, `Net Revenue Impact`, `Projected Gross Margin`.
   - Conditional warning banner/alert shown whenever `net_impact < 0`.
   - Interactive Plotly grouped bar chart comparing Baseline vs. Projected Revenue by Product.
   - Per-product breakdown table (`product`, `baseline_revenue`, `projected_revenue`, `net_impact`, `projected_margin`).
   - `Log Scenario` action button that appends a JSON entry (`timestamp`, `segment`, `price_change_pct`, `elasticity`, `baseline_revenue`, `projected_revenue`, `net_impact`) to `./scenario_log.json` and displays a confirmation message.
"""


def find_codex() -> str:
    which = shutil.which("codex")
    if which:
        return which
    for candidate in DEFAULT_CODEX_PATHS:
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    raise FileNotFoundError("Codex CLI not found. Set --codex /path/to/codex.")


def find_playwright_python() -> str:
    shot_scraper = Path("/Users/rick/.local/bin/shot-scraper")
    if shot_scraper.exists():
        first = shot_scraper.read_text(encoding="utf-8", errors="ignore").splitlines()[0]
        if first.startswith("#!"):
            candidate = first[2:].strip().split()[0]
            if Path(candidate).exists():
                return candidate
    return sys.executable


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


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


def count_loc(path: Path) -> int:
    if not path.is_file():
        return 0
    suffix = path.suffix.lower()
    in_html_comment = False
    count = 0
    for raw in path.read_text(encoding="utf-8", errors="ignore").splitlines():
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


def ensure_streamlit_venv(venv_dir: Path) -> dict[str, str]:
    """Pre-install Streamlit + DuckDB + Plotly + Ruff once so trials pay 0 install latency."""
    py = venv_dir / "bin" / "python"
    st = venv_dir / "bin" / "streamlit"
    ruff = venv_dir / "bin" / "ruff"
    if not (py.exists() and st.exists() and ruff.exists()):
        print(f"Preparing pre-installed Streamlit venv at {venv_dir}...", flush=True)
        subprocess.run(["uv", "venv", "--python", "3.12", str(venv_dir)], check=True)
        subprocess.run(
            [
                "uv",
                "pip",
                "install",
                "--python",
                str(py),
                "streamlit",
                "duckdb",
                "pandas",
                "plotly",
                "ruff",
                "pytest",
            ],
            check=True,
        )
    ver = subprocess.check_output([str(st), "--version"], text=True).strip()
    return {"python": str(py), "streamlit": str(st), "ruff": str(ruff), "version": ver}


def compute_cost_usd(
    model: str,
    input_tokens: int,
    cached_input_tokens: int,
    output_tokens: int,
) -> float:
    rates = MODEL_PRICING_PER_1M[model]
    uncached = max(0, input_tokens - cached_input_tokens)
    return (
        (uncached / 1_000_000.0) * rates["input"]
        + (cached_input_tokens / 1_000_000.0) * rates["cached_input"]
        + (output_tokens / 1_000_000.0) * rates["output"]
    )


def parse_codex_jsonl(raw_stdout: str) -> dict[str, Any]:
    input_tokens = 0
    cached_input_tokens = 0
    output_tokens = 0
    reasoning_output_tokens = 0
    tool_calls = 0
    file_changes = 0
    turns = 0
    errors: list[str] = []

    for line in raw_stdout.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            evt = json.loads(line)
        except json.JSONDecodeError:
            continue
        etype = evt.get("type")
        if etype == "turn.completed":
            turns += 1
            usage = evt.get("usage") or {}
            input_tokens += int(usage.get("input_tokens", 0) or 0)
            cached_input_tokens += int(usage.get("cached_input_tokens", 0) or 0)
            output_tokens += int(usage.get("output_tokens", 0) or 0)
            reasoning_output_tokens += int(usage.get("reasoning_output_tokens", 0) or 0)
        elif etype == "item.completed":
            item = evt.get("item") or {}
            itype = item.get("type")
            if itype == "command_execution":
                tool_calls += 1
            elif itype == "file_change":
                file_changes += 1
            elif itype == "error":
                errors.append(str(item.get("message", "")))
        elif etype == "error":
            errors.append(str(evt.get("message", "")))

    return {
        "turns": turns,
        "command_executions": tool_calls,
        "file_changes": file_changes,
        "input_tokens": input_tokens,
        "cached_input_tokens": cached_input_tokens,
        "uncached_input_tokens": max(0, input_tokens - cached_input_tokens),
        "output_tokens": output_tokens,
        "reasoning_output_tokens": reasoning_output_tokens,
        "errors": errors,
    }


VERIFY_BROWSER_SCRIPT = r"""
import json
import re
import sys
from playwright.sync_api import sync_playwright

framework = sys.argv[1]
urls = json.loads(sys.argv[2])

out = {"pages": [], "all_passed": True}

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    for label, url in urls:
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        page_errors = []
        page.on("pageerror", lambda err: page_errors.append(str(err)))
        try:
            page.goto(url, wait_until="domcontentloaded", timeout=25000)
            if label == "arr_simulator":
                page.wait_for_function(
                    "() => /6\\.8|6,79|6,80|6\\.79/.test(document.body.innerText)",
                    timeout=25000,
                )
            elif label == "pricing_cohort_lab":
                page.wait_for_function(
                    "() => /9\\.4|9,378|9\\.38/.test(document.body.innerText) && /73\\.4|73\\.39/.test(document.body.innerText) && /Log Scenario/i.test(document.body.innerText)",
                    timeout=25000,
                )
            elif label == "revenue_dashboard":
                page.wait_for_function(
                    "() => /9\\.2|9,208/.test(document.body.innerText) && /72\\.1/.test(document.body.innerText) && /Pivot|Quarterly/i.test(document.body.innerText)",
                    timeout=25000,
                )
            else:
                page.wait_for_function(
                    "() => /9\\.2|9,208/.test(document.body.innerText) && /72\\.1/.test(document.body.innerText)",
                    timeout=25000,
                )

            if framework == "dot_apps":
                error_banners = page.locator(".app-error-banner, .error-banner, [data-error='true']").count()
                has_charts = page.locator(".js-plotly-plot, svg").count() >= 1
            else:
                error_banners = page.locator("[data-testid='stException'], .stException").count()
                has_charts = page.locator(".js-plotly-plot, svg").count() >= 1

            body_text = page.inner_text("body")
            if label == "arr_simulator":
                has_metrics = bool(re.search(r"6\.8|6,79|6,80|6\.79", body_text))
                has_extra = bool(re.search(r"M01|M24|Projected", body_text, re.I))
            elif label == "pricing_cohort_lab":
                has_metrics = bool(re.search(r"9\.4|9,378|9\.38", body_text)) and bool(
                    re.search(r"73\.4|73\.39", body_text)
                )
                has_extra = bool(re.search(r"Log Scenario", body_text, re.I))
            elif label == "revenue_dashboard":
                has_metrics = bool(re.search(r"9\.2|9,208", body_text)) and ("72.1" in body_text)
                has_extra = bool(re.search(r"Pivot|Quarterly", body_text, re.I)) and bool(
                    re.search(r"Hierarchy|Performance", body_text, re.I)
                )
            else:
                has_metrics = bool(re.search(r"9\.2|9,208", body_text)) and ("72.1" in body_text)
                has_extra = True

            passed = (len(page_errors) == 0) and (error_banners == 0) and has_metrics and has_charts and has_extra
            out["pages"].append({
                "label": label,
                "url": url,
                "passed": passed,
                "page_errors": page_errors[:3],
                "error_banners": error_banners,
                "has_metrics": has_metrics,
                "has_charts": has_charts,
                "has_extra": has_extra,
            })
            if not passed:
                out["all_passed"] = False
        except Exception as exc:
            out["pages"].append({
                "label": label,
                "url": url,
                "passed": False,
                "exception": str(exc)[:300],
                "page_errors": page_errors[:3],
            })
            out["all_passed"] = False
        finally:
            page.close()
    browser.close()

print(json.dumps(out))
"""


def verify_dot_apps_workspace(trial_dir: Path, dot_app_bin: str, pw_python: str) -> dict[str, Any]:
    expected = [
        trial_dir / "revenue_dashboard.app",
        trial_dir / "board_memo.app",
        trial_dir / "arr_simulator.app",
        trial_dir / "pricing_cohort_lab.app",
    ]
    if not all(f.is_file() for f in expected):
        return {"all_passed": False, "reason": "Missing one or more expected .app files"}

    val = subprocess.run(
        [dot_app_bin, "validate", "--execute", "--smoke-filters", "--json", str(trial_dir)],
        capture_output=True,
        text=True,
        timeout=90,
    )
    port = free_port()
    proc = subprocess.Popen(
        [dot_app_bin, "serve", str(trial_dir), "--host", "127.0.0.1", "--port", str(port)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        wait_http(f"http://127.0.0.1:{port}/api/apps", timeout=25.0)
        urls = [
            ["revenue_dashboard", f"http://127.0.0.1:{port}/app/revenue_dashboard"],
            ["board_memo", f"http://127.0.0.1:{port}/app/board_memo"],
            ["arr_simulator", f"http://127.0.0.1:{port}/app/arr_simulator"],
            ["pricing_cohort_lab", f"http://127.0.0.1:{port}/app/pricing_cohort_lab"],
        ]
        res = subprocess.run(
            [pw_python, "-c", VERIFY_BROWSER_SCRIPT, "dot_apps", json.dumps(urls)],
            capture_output=True,
            text=True,
            timeout=120,
        )
        data = json.loads(res.stdout.strip().splitlines()[-1])
        data["cli_validate_exit_code"] = val.returncode
        return data
    except Exception as exc:
        return {"all_passed": False, "reason": str(exc)[:300], "cli_validate_exit_code": val.returncode}
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


def verify_streamlit_workspace(trial_dir: Path, st_env: dict[str, str], pw_python: str) -> dict[str, Any]:
    scripts = [
        ("revenue_dashboard", trial_dir / "revenue_dashboard.py"),
        ("board_memo", trial_dir / "board_memo.py"),
        ("arr_simulator", trial_dir / "arr_simulator.py"),
        ("pricing_cohort_lab", trial_dir / "pricing_cohort_lab.py"),
    ]
    if not all(p.is_file() for _, p in scripts):
        return {"all_passed": False, "reason": "Missing one or more expected .py files"}

    pages_out = []
    all_passed = True
    for label, script in scripts:
        port = free_port()
        proc = subprocess.Popen(
            [
                st_env["streamlit"],
                "run",
                str(script),
                "--server.port",
                str(port),
                "--server.headless",
                "true",
                "--browser.gatherUsageStats",
                "false",
            ],
            cwd=str(trial_dir),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            wait_http(f"http://127.0.0.1:{port}/_stcore/health", timeout=25.0)
            urls = [[label, f"http://127.0.0.1:{port}"]]
            res = subprocess.run(
                [pw_python, "-c", VERIFY_BROWSER_SCRIPT, "streamlit", json.dumps(urls)],
                capture_output=True,
                text=True,
                timeout=90,
            )
            data = json.loads(res.stdout.strip().splitlines()[-1])
            pages_out.extend(data.get("pages", []))
            if not data.get("all_passed"):
                all_passed = False
        except Exception as exc:
            pages_out.append({"label": label, "passed": False, "exception": str(exc)[:300]})
            all_passed = False
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
    return {"all_passed": all_passed, "pages": pages_out}


def run_single_trial(
    framework: str,
    trial_idx: int,
    codex_bin: str,
    model: str,
    reasoning_effort: str,
    dot_app_bin: str,
    st_env: dict[str, str],
    pw_python: str,
) -> dict[str, Any]:
    trial_dir = Path(tempfile.mkdtemp(prefix=f"dot-bench-v3-{framework}-t{trial_idx}-"))
    try:
        (trial_dir / "data").mkdir(parents=True, exist_ok=True)
        shutil.copy2(DB_PATH, trial_dir / "data" / "warehouse.duckdb")

        if framework == "dot_apps":
            subprocess.run(
                [dot_app_bin, "init", str(trial_dir), "--with-skill"],
                check=True,
                capture_output=True,
                text=True,
            )
            for existing_app in trial_dir.glob("*.app"):
                existing_app.unlink()
            (trial_dir / "connections.yaml").write_text(
                "connections:\n  warehouse:\n    type: duckdb\n    path: ./data/warehouse.duckdb\n    read_only: true\n    default: true\n",
                encoding="utf-8",
            )
            prompt = (
                SHARED_SPEC.format(
                    dash_file="revenue_dashboard.app",
                    memo_file="board_memo.app",
                    sim_file="arr_simulator.app",
                    lab_file="pricing_cohort_lab.app",
                )
                + f"\nEnvironment:\n"
                f"- Workspace is initialized with `connections.yaml` pointing to `./data/warehouse.duckdb` "
                f"and the Dot Apps skill at `.agents/skills/dot-app/SKILL.md`.\n"
                f"- Read `.agents/skills/dot-app/SKILL.md` first for exact `.app` syntax.\n"
                f"- Verify all 4 apps in one command using:\n"
                f"  `{dot_app_bin} validate --execute --smoke-filters .`\n"
                f"- Iterate until it exits 0 with expected headline values, then reply DONE.\n"
            )
        else:
            prompt = (
                SHARED_SPEC.format(
                    dash_file="revenue_dashboard.py",
                    memo_file="board_memo.py",
                    sim_file="arr_simulator.py",
                    lab_file="pricing_cohort_lab.py",
                )
                + f"\nEnvironment:\n"
                f"- Pre-installed Python (`streamlit`, `duckdb`, `pandas`, `plotly`, `pytest`): `{st_env['python']}`\n"
                f"- Pre-installed Ruff linter: `{st_env['ruff']}`\n"
                f"- Verify all 4 apps with `{st_env['python']} -m py_compile`, `{st_env['ruff']} check`, "
                f"and `streamlit.testing.v1.AppTest.from_file(...)` (asserting 0 exceptions) until clean, then reply DONE.\n"
            )

        t0 = time.monotonic()
        proc = subprocess.run(
            [
                codex_bin,
                "exec",
                "--json",
                "--skip-git-repo-check",
                "--sandbox",
                "workspace-write",
                "--cd",
                str(trial_dir),
                "-m",
                model,
                "-c",
                f'model_reasoning_effort="{reasoning_effort}"',
                prompt,
            ],
            capture_output=True,
            text=True,
            timeout=420,
        )
        wall_time_s = round(time.monotonic() - t0, 2)

        usage = parse_codex_jsonl(proc.stdout)
        cost_usd = round(
            compute_cost_usd(
                model,
                usage["input_tokens"],
                usage["cached_input_tokens"],
                usage["output_tokens"],
            ),
            4,
        )

        if framework == "dot_apps":
            files = [
                trial_dir / "revenue_dashboard.app",
                trial_dir / "board_memo.app",
                trial_dir / "arr_simulator.app",
                trial_dir / "pricing_cohort_lab.app",
            ]
            verify = verify_dot_apps_workspace(trial_dir, dot_app_bin, pw_python)
        else:
            files = [
                trial_dir / "revenue_dashboard.py",
                trial_dir / "board_memo.py",
                trial_dir / "arr_simulator.py",
                trial_dir / "pricing_cohort_lab.py",
            ]
            verify = verify_streamlit_workspace(trial_dir, st_env, pw_python)

        loc = sum(count_loc(f) for f in files)
        file_locs = {f.name: count_loc(f) for f in files}

        result = {
            "trial": trial_idx,
            "framework": framework,
            "exit_code": proc.returncode,
            "wall_time_s": wall_time_s,
            "api_cost_usd": cost_usd,
            "loc": loc,
            "file_locs": file_locs,
            "browser_verified": bool(verify.get("all_passed")),
            "verify_details": verify,
            **usage,
        }
        print(
            f"  [{framework} trial {trial_idx}] time={wall_time_s:.1f}s "
            f"cost=${cost_usd:.4f} cmds={usage['command_executions']} "
            f"out_tok={usage['output_tokens']} loc={loc} verified={result['browser_verified']}",
            flush=True,
        )
        return result
    finally:
        shutil.rmtree(trial_dir, ignore_errors=True)


def summarize_arm(trials: list[dict[str, Any]]) -> dict[str, Any]:
    times = [t["wall_time_s"] for t in trials]
    costs = [t["api_cost_usd"] for t in trials]
    locs = [t["loc"] for t in trials]
    out_toks = [t["output_tokens"] for t in trials]
    in_toks = [t["input_tokens"] for t in trials]
    cached_toks = [t["cached_input_tokens"] for t in trials]
    cmds = [t["command_executions"] for t in trials]
    passed = sum(1 for t in trials if t["browser_verified"])
    return {
        "trials": len(trials),
        "browser_verified_passed": passed,
        "browser_verified_rate": round(passed / len(trials), 3) if trials else 0.0,
        "median_wall_time_s": round(statistics.median(times), 2),
        "mean_wall_time_s": round(statistics.mean(times), 2),
        "median_api_cost_usd": round(statistics.median(costs), 4),
        "mean_api_cost_usd": round(statistics.mean(costs), 4),
        "median_loc": round(statistics.median(locs)),
        "median_output_tokens": round(statistics.median(out_toks)),
        "median_input_tokens": round(statistics.median(in_toks)),
        "median_cached_input_tokens": round(statistics.median(cached_toks)),
        "median_command_executions": round(statistics.median(cmds)),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Run harder 4-app coding-agent creation time & cost benchmark.")
    parser.add_argument("--trials", type=int, default=3, help="Number of trials per framework (default: 3)")
    parser.add_argument("--model", type=str, default="gpt-6.2-sol", help="Codex model slug")
    parser.add_argument("--reasoning", type=str, default="medium", help="Codex model_reasoning_effort")
    parser.add_argument("--codex", type=str, default="", help="Optional path to codex binary")
    parser.add_argument("--out", type=str, default="", help="Optional output JSON path")
    args = parser.parse_args()

    codex_bin = args.codex or find_codex()
    codex_ver = subprocess.check_output([codex_bin, "--version"], text=True).strip()
    dot_app_bin = str(REPO_ROOT / ".venv" / "bin" / "dot-app")
    dot_ver = subprocess.check_output([dot_app_bin, "--version"], text=True).strip()
    pw_python = find_playwright_python()
    st_env = ensure_streamlit_venv(Path("/tmp/dot-apps-bench-st-venv"))
    out_path = Path(args.out) if args.out else OUT_PATH

    print(
        f"Running v3 4-app suite ({args.trials} alternating trials/framework) "
        f"with {codex_ver} (model={args.model}, reasoning={args.reasoning})...",
        flush=True,
    )

    all_trials: dict[str, list[dict[str, Any]]] = {"dot_apps": [], "streamlit": []}
    for i in range(1, args.trials + 1):
        order = ["dot_apps", "streamlit"] if i % 2 == 1 else ["streamlit", "dot_apps"]
        for fw in order:
            res = run_single_trial(
                framework=fw,
                trial_idx=i,
                codex_bin=codex_bin,
                model=args.model,
                reasoning_effort=args.reasoning,
                dot_app_bin=dot_app_bin,
                st_env=st_env,
                pw_python=pw_python,
            )
            all_trials[fw].append(res)

    summary = {
        "dot_apps": summarize_arm(all_trials["dot_apps"]),
        "streamlit": summarize_arm(all_trials["streamlit"]),
    }

    payload = {
        "benchmark_version": "v3_4app_suite",
        "generated_at": datetime.now(UTC).isoformat(),
        "environment": {
            "platform": f"{platform.system()} {platform.release()} ({platform.machine()})",
            "codex_cli": codex_ver,
            "model": args.model,
            "reasoning_effort": args.reasoning,
            "pricing_usd_per_1m_tokens": MODEL_PRICING_PER_1M[args.model],
            "dot_apps": dot_ver,
            "streamlit": st_env["version"],
        },
        "summary": summary,
        "trials": all_trials,
    }
    out_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print(f"\nSaved v3 creation benchmark results to {out_path}", flush=True)
    print(json.dumps(summary, indent=2), flush=True)


if __name__ == "__main__":
    main()
