#!/usr/bin/env python3
"""Reproducible AI coding-agent creation time & cost benchmark: Dot Apps vs. Streamlit.

Runs real headless Codex CLI (`gpt-6.2-sol`, `medium` reasoning effort) in clean,
isolated workspaces against `examples/data/warehouse.duckdb` to build the same
5-task executive BI suite from scratch, then independently verifies every output
in real headless Chromium via Playwright.

Measures per trial (alternating Dot Apps and Streamlit to avoid time-of-day drift):
  - Wall-clock creation time (seconds, from agent launch to verified completion)
  - Tool executions & token usage (input, cached input, output, reasoning)
  - API-equivalent USD cost at published OpenAI `gpt-6.2-sol` standard list rates
    ($2.00 / 1M uncached input, $0.10 / 1M cached input, $10.00 / 1M output)
  - Generated non-blank, non-comment LoC
  - Independent Playwright Chromium pass/fail check on both generated pages

Usage:
    uv run python benchmarks/agent-bi-bench/run_creation_bench.py --trials 3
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

# Published OpenAI API standard pricing (<=272K context) for gpt-6.2-sol (USD per 1M tokens)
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

SHARED_SPEC = """Build a 2-page executive BI suite backed by the local DuckDB file `./data/warehouse.duckdb`.

Database schema (table `orders`, 1,152 rows, 2025-01-15 to 2026-12-15):
- `order_id` (VARCHAR)
- `order_date` (DATE)
- `region` (VARCHAR: 'North America', 'EMEA', 'APAC', 'LATAM')
- `segment` (VARCHAR: 'Enterprise', 'Mid-Market', 'SMB')
- `product` (VARCHAR: 'Core Platform', 'Analytics Pro', 'Semantic Engine', 'Embedded SDK')
- `status` (VARCHAR: 'won', 'lost', 'open')
- `revenue` (DOUBLE)
- `target` (DOUBLE)
- `cost` (DOUBLE)

Metric definitions (computed over all rows in `orders` matching active filters, except Won Deals):
- Total Revenue: `SUM(revenue)` (expected unfiltered: ~$9.2M / $9,208,268)
- Gross Margin: `SUM(revenue - cost) / NULLIF(SUM(revenue), 0)` (expected unfiltered: ~72.1%)
- Won Deals: `COUNT(*) FILTER (WHERE status = 'won')`
- Avg Deal Size: `AVG(revenue)`

Deliverables (2 files in the current workspace):
1. Main Executive Revenue Dashboard (`{dash_file}`):
   - Live filters for `Region` (All + the 4 regions) and `Segment` (All + the 3 segments) that update all KPIs and charts.
   - 4 KPI cards: Total Revenue, Gross Margin, Won Deals, Avg Deal Size.
   - Monthly Revenue vs. Target line chart (`DATE_TRUNC('month', order_date)`) with interactive view controls:
     - Basis selector: `Raw`, `Rebase 100`, `% change`
     - Trailing moving-average smoothing slider `Smooth (mo)` from 1 to 6
     - Y-axis scale toggle: `Linear` / `Log`
   - Monthly Revenue by Product stacked bar chart.
   - Region x Product Gross Margin heatmap that cross-filters the dashboard by `product` on click.
2. Narrative Executive Board Memo (`{memo_file}`):
   - Executive narrative prose embedding live formatted Total Revenue and Gross Margin values from DuckDB.
   - 4 headline KPIs.
   - Quarterly Segment Gross Margin heatmap.
   - Regional performance scorecard table (`region`, `revenue`, `target`, `gross_margin`).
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
            if framework == "dot_apps":
                page.wait_for_function(
                    "() => /9\\.2|9,208/.test(document.body.innerText) && /72\\.1/.test(document.body.innerText)",
                    timeout=20000,
                )
                error_banners = page.locator(".app-error-banner, .error-banner, [data-error='true']").count()
                has_charts = page.locator("svg").count() >= 2
            else:
                page.wait_for_function(
                    "() => /9\\.2|9,208/.test(document.body.innerText) && /72\\.1/.test(document.body.innerText)",
                    timeout=25000,
                )
                error_banners = page.locator("[data-testid='stException'], .stException").count()
                has_charts = page.locator(".js-plotly-plot, svg").count() >= 2

            body_text = page.inner_text("body")
            has_rev = ("9.2" in body_text) or ("9,208" in body_text)
            has_margin = "72.1" in body_text
            passed = (len(page_errors) == 0) and (error_banners == 0) and has_rev and has_margin and has_charts
            out["pages"].append({
                "label": label,
                "url": url,
                "passed": passed,
                "page_errors": page_errors[:3],
                "error_banners": error_banners,
                "has_rev": has_rev,
                "has_margin": has_margin,
                "has_charts": has_charts,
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
    dash = trial_dir / "revenue_dashboard.app"
    memo = trial_dir / "board_memo.app"
    if not dash.is_file() or not memo.is_file():
        return {"all_passed": False, "reason": "Missing expected .app files"}

    # Validate headlessly first
    val = subprocess.run(
        [dot_app_bin, "validate", "--execute", "--json", str(trial_dir)],
        capture_output=True,
        text=True,
        timeout=60,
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
        ]
        res = subprocess.run(
            [pw_python, "-c", VERIFY_BROWSER_SCRIPT, "dot_apps", json.dumps(urls)],
            capture_output=True,
            text=True,
            timeout=60,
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
    dash = trial_dir / "revenue_dashboard.py"
    memo = trial_dir / "board_memo.py"
    if not dash.is_file() or not memo.is_file():
        return {"all_passed": False, "reason": "Missing expected .py files"}

    pages_out = []
    all_passed = True
    for label, script in [("revenue_dashboard", dash), ("board_memo", memo)]:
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
                timeout=60,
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
    trial_dir = Path(tempfile.mkdtemp(prefix=f"dot-bench-{framework}-t{trial_idx}-"))
    try:
        (trial_dir / "data").mkdir(parents=True, exist_ok=True)
        shutil.copy2(DB_PATH, trial_dir / "data" / "warehouse.duckdb")

        if framework == "dot_apps":
            # Standard user onboarding: `dot-app init --with-skill`
            subprocess.run(
                [dot_app_bin, "init", str(trial_dir), "--with-skill"],
                check=True,
                capture_output=True,
                text=True,
            )
            # Remove any starter sample .app files and configure connections.yaml for ./data/warehouse.duckdb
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
                )
                + f"\nEnvironment:\n"
                f"- This workspace is already initialized with `connections.yaml` pointing to `./data/warehouse.duckdb` "
                f"and the Dot Apps skill at `.agents/skills/dot-app/SKILL.md`.\n"
                f"- Read `.agents/skills/dot-app/SKILL.md` first so you use valid `.app` syntax.\n"
                f"- After writing `revenue_dashboard.app` and `board_memo.app`, validate them using:\n"
                f"  `{dot_app_bin} validate --execute .`\n"
                f"- Iterate until `validate --execute` passes with 0 errors, then reply DONE.\n"
            )
        else:
            prompt = (
                SHARED_SPEC.format(
                    dash_file="revenue_dashboard.py",
                    memo_file="board_memo.py",
                )
                + f"\nEnvironment:\n"
                f"- Pre-installed Python with `streamlit`, `duckdb`, `pandas`, `plotly`, `pytest`: `{st_env['python']}`\n"
                f"- Pre-installed Ruff linter: `{st_env['ruff']}`\n"
                f"- After writing `revenue_dashboard.py` and `board_memo.py`, verify both files with:\n"
                f"  `{st_env['python']} -m py_compile revenue_dashboard.py board_memo.py`, "
                f"`{st_env['ruff']} check revenue_dashboard.py board_memo.py`, and "
                f"`streamlit.testing.v1.AppTest.from_file(...)` (asserting no exceptions) until 0 errors.\n"
                f"- Once verified cleanly, reply DONE.\n"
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
            timeout=300,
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
            files = [trial_dir / "revenue_dashboard.app", trial_dir / "board_memo.app"]
            verify = verify_dot_apps_workspace(trial_dir, dot_app_bin, pw_python)
        else:
            files = [trial_dir / "revenue_dashboard.py", trial_dir / "board_memo.py"]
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
            f"cost=${cost_usd:.4f} out_tok={usage['output_tokens']} "
            f"loc={loc} verified={result['browser_verified']}",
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
    parser = argparse.ArgumentParser(description="Run real coding-agent creation time & cost benchmark.")
    parser.add_argument("--trials", type=int, default=3, help="Number of trials per framework (default: 3)")
    parser.add_argument("--model", type=str, default="gpt-6.2-sol", help="Codex model slug")
    parser.add_argument("--reasoning", type=str, default="medium", help="Codex model_reasoning_effort")
    parser.add_argument("--codex", type=str, default="", help="Optional path to codex binary")
    args = parser.parse_args()

    codex_bin = args.codex or find_codex()
    codex_ver = subprocess.check_output([codex_bin, "--version"], text=True).strip()
    dot_app_bin = str(REPO_ROOT / ".venv" / "bin" / "dot-app")
    dot_ver = subprocess.check_output([dot_app_bin, "--version"], text=True).strip()
    pw_python = find_playwright_python()
    st_env = ensure_streamlit_venv(Path("/tmp/dot-apps-bench-st-venv"))

    print(
        f"Running {args.trials} alternating trials/framework with {codex_ver} "
        f"(model={args.model}, reasoning={args.reasoning})...",
        flush=True,
    )

    all_trials: dict[str, list[dict[str, Any]]] = {"dot_apps": [], "streamlit": []}
    for i in range(1, args.trials + 1):
        # Alternate starting order on even/odd trials to eliminate ordering bias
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
    OUT_PATH.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print(f"\nSaved creation benchmark results to {OUT_PATH}", flush=True)
    print(json.dumps(summary, indent=2), flush=True)


if __name__ == "__main__":
    main()
