#!/usr/bin/env python3
"""Generate a publication-grade editorial summary PNG from benchmarks/agent-bi-bench/results.json.

Saves identical 2x retina (2800x1280 px, 1400x640 @2x) PNGs to:
  - benchmarks/agent-bi-bench/benchmark_summary.png
  - docs/screenshots/benchmark_summary.png

Usage:
    uv run --with matplotlib python benchmarks/agent-bi-bench/generate_chart.py
"""

from __future__ import annotations

import json
from pathlib import Path

import matplotlib.patches as mpatches
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch

BENCH_DIR = Path(__file__).resolve().parent
REPO_ROOT = BENCH_DIR.parents[1]
RESULTS_PATH = BENCH_DIR / "results.json"
OUT_BENCH = BENCH_DIR / "benchmark_summary.png"
OUT_DOCS = REPO_ROOT / "docs" / "screenshots" / "benchmark_summary.png"

# Dot Apps editorial palette
BG_WHITE = "#FFFFFF"
CARD_BG = "#F5F4F2"
CARD_BORDER = "#E7E5E4"
TEXT_PRIMARY = "#1C1917"
TEXT_SECONDARY = "#57534E"
TEXT_MUTED = "#78716C"
GRID_LINE = "#E7E5E4"

DOT_BLUE = "#245A8D"
DOT_BLUE_LIGHT = "#E8F0F7"
ST_AMBER = "#D88A2E"
EV_STONE = "#78716C"
MISS_DOT = "#D6D3D1"


def draw_rounded_bar(
    ax: plt.Axes,
    x: float,
    y: float,
    w: float,
    h: float,
    color: str,
    radius: float = 0.0,
    zorder: int = 3,
) -> None:
    if radius <= 0:
        rect = mpatches.Rectangle((x, y), w, h, facecolor=color, edgecolor="none", zorder=zorder)
        ax.add_patch(rect)
        return
    # Compensate for axis aspect ratio so rounded corners are circular in screen pixels
    xlim = ax.get_xlim()
    ylim = ax.get_ylim()
    bbox = ax.get_position()
    fig_w, fig_h = ax.figure.get_size_inches()
    px_per_x = (bbox.width * fig_w) / (xlim[1] - xlim[0])
    px_per_y = (bbox.height * fig_h) / (ylim[1] - ylim[0])
    aspect = px_per_y / px_per_x
    patch = FancyBboxPatch(
        (x, y),
        w,
        h,
        boxstyle=f"round,pad=0,rounding_size={radius}",
        mutation_aspect=aspect,
        facecolor=color,
        edgecolor="none",
        zorder=zorder,
    )
    ax.add_patch(patch)


def main() -> None:
    data = json.loads(RESULTS_PATH.read_text(encoding="utf-8"))
    env = data["environment"]
    fp = data["authoring_footprint"]
    lat = data["live_interaction_latency"]
    ci = data["browserless_ci_bug_catch"]

    plt.rcParams.update(
        {
            "font.family": "sans-serif",
            "font.sans-serif": ["Inter", "SF Pro Display", "Helvetica Neue", "Arial", "DejaVu Sans"],
            "axes.edgecolor": CARD_BORDER,
            "text.color": TEXT_PRIMARY,
        }
    )

    # 1400 x 640 @ 2x retina = 2800 x 1280 px
    fig = plt.figure(figsize=(14.0, 6.4), dpi=200, facecolor=BG_WHITE)

    # --- Header ---
    fig.text(
        0.036,
        0.935,
        "AGENT-BI-BENCH  ·  REAL LOCAL RUNTIME & CI BENCHMARK",
        fontsize=8.5,
        fontweight="bold",
        color=DOT_BLUE,
        va="top",
    )
    fig.text(
        0.036,
        0.895,
        "Dot Apps vs. Streamlit vs. Evidence — 5-Task Executive BI Suite",
        fontsize=18.0,
        fontweight="bold",
        color=TEXT_PRIMARY,
        va="top",
    )
    fig.text(
        0.036,
        0.838,
        f"DuckDB ({env['duckdb']}, 1,152 rows)  ·  Playwright Chromium {env['chromium'].split('.')[0]} (5 trials, median)  ·  {env['cpu']} ({env['os']})",
        fontsize=9.8,
        color=TEXT_SECONDARY,
        va="top",
    )

    # Top-right compact legend
    legend_handles = [
        mpatches.Patch(color=DOT_BLUE, label="Dot Apps (.app)"),
        mpatches.Patch(color=ST_AMBER, label="Streamlit 1.68"),
        mpatches.Patch(color=EV_STONE, label="Evidence (SQL+MD)"),
    ]
    fig.legend(
        handles=legend_handles,
        loc="upper right",
        bbox_to_anchor=(0.966, 0.922),
        ncol=3,
        frameon=True,
        facecolor=CARD_BG,
        edgecolor=CARD_BORDER,
        fontsize=9.0,
        handlelength=1.1,
        handleheight=0.9,
        columnspacing=1.2,
        borderpad=0.55,
    )

    # Subtle header divider
    line_ax = fig.add_axes([0.036, 0.798, 0.928, 0.002])
    line_ax.set_facecolor(CARD_BORDER)
    line_ax.set_xticks([])
    line_ax.set_yticks([])
    for spine in line_ax.spines.values():
        spine.set_visible(False)

    # --- Three Editorial Card Backdrops ---
    card_specs = [
        (0.036, 0.11, 0.285, 0.655),
        (0.343, 0.11, 0.315, 0.655),
        (0.680, 0.11, 0.284, 0.655),
    ]
    for cx, cy, cw, ch in card_specs:
        bg_ax = fig.add_axes([cx, cy, cw, ch], zorder=0)
        bg_ax.set_xlim(0, 1)
        bg_ax.set_ylim(0, 1)
        bg_ax.axis("off")
        card = FancyBboxPatch(
            (0.004, 0.006),
            0.992,
            0.988,
            boxstyle="round,pad=0,rounding_size=0.025",
            facecolor=CARD_BG,
            edgecolor=CARD_BORDER,
            linewidth=1.1,
        )
        bg_ax.add_patch(card)

    # =========================================================================
    # PANEL 1: Authoring Footprint (LoC, lower is better)
    # =========================================================================
    dot_loc = fp["dot_apps"]["total_loc"]
    ev_loc = fp["evidence"]["total_loc"]
    st_loc = fp["streamlit"]["total_loc"]
    pct_less = round((1 - dot_loc / st_loc) * 100)

    fig.text(0.055, 0.735, "1. Authoring Footprint", fontsize=12.0, fontweight="bold", color=TEXT_PRIMARY, va="top")
    fig.text(
        0.055,
        0.695,
        "Non-blank, non-comment LoC · lower is better",
        fontsize=8.6,
        color=TEXT_MUTED,
        va="top",
    )

    ax1 = fig.add_axes([0.055, 0.23, 0.248, 0.42], facecolor=CARD_BG)
    ax1.set_xlim(0, st_loc * 1.34)
    ax1.set_ylim(-0.55, 2.8)
    ax1.axis("off")

    bars_p1 = [
        (2.05, "Dot Apps", f"{dot_loc} LoC", DOT_BLUE, dot_loc, f"\u2212{pct_less}% vs Streamlit"),
        (1.05, "Evidence", f"{ev_loc} LoC", EV_STONE, ev_loc, f"{fp['evidence']['file_count']} files · static SQL"),
        (
            0.05,
            "Streamlit",
            f"{st_loc} LoC",
            ST_AMBER,
            st_loc,
            f"{fp['streamlit']['file_count']} files · Python+Plotly",
        ),
    ]
    for y_pos, name, val_lbl, color, val, note in bars_p1:
        ax1.text(0, y_pos + 0.40, name, fontsize=9.8, fontweight="bold", color=TEXT_PRIMARY, va="bottom")
        ax1.text(
            st_loc * 1.32,
            y_pos + 0.40,
            note,
            fontsize=8.0,
            color=DOT_BLUE if name == "Dot Apps" else TEXT_MUTED,
            fontweight="bold" if name == "Dot Apps" else "normal",
            ha="right",
            va="bottom",
        )
        draw_rounded_bar(ax1, 0, y_pos, val, 0.31, color, radius=0.05, zorder=3)
        ax1.text(
            val + 10,
            y_pos + 0.155,
            val_lbl,
            fontsize=9.6,
            fontweight="bold",
            color=color if name != "Evidence" else TEXT_PRIMARY,
            va="center",
            ha="left",
        )

    # Bottom takeaway pill in Panel 1
    fig.text(
        0.055,
        0.145,
        f"Dot Apps implements all 5 tasks in {dot_loc} LoC ({fp['dot_apps']['app_only_loc']} app + 6 config),\n"
        f"vs. {ev_loc} LoC in Evidence and {st_loc} LoC in Streamlit.",
        fontsize=8.0,
        color=TEXT_SECONDARY,
        va="bottom",
        linespacing=1.35,
    )

    # =========================================================================
    # PANEL 2: Live Interaction Latency (median ms, lower is better)
    # =========================================================================
    dot_view = lat["dot_apps"]["view_transform_rebase100"]["median_ms"]
    st_view = lat["streamlit"]["view_transform_rebase100"]["median_ms"]
    dot_filt = lat["dot_apps"]["filter_region_emea"]["median_ms"]
    st_filt = lat["streamlit"]["filter_region_emea"]["median_ms"]
    view_x = st_view / dot_view
    filt_x = st_filt / dot_filt

    fig.text(0.362, 0.735, "2. Live Chromium Latency", fontsize=12.0, fontweight="bold", color=TEXT_PRIMARY, va="top")
    fig.text(
        0.362,
        0.695,
        "Median click-to-paint ms (5 trials) · lower is better",
        fontsize=8.6,
        color=TEXT_MUTED,
        va="top",
    )

    ax2 = fig.add_axes([0.362, 0.24, 0.278, 0.41], facecolor=CARD_BG)
    max_ms = max(st_view, st_filt) * 1.32
    ax2.set_xlim(0, max_ms)
    ax2.set_ylim(-0.35, 2.35)
    ax2.axis("off")

    groups = [
        (
            1.35,
            "View Transform (Rebase 100)",
            f"{view_x:.1f}\u00d7 faster",
            dot_view,
            st_view,
            "0 backend queries",
        ),
        (
            0.05,
            "Filter Change (Region = EMEA)",
            f"{filt_x:.1f}\u00d7 faster",
            dot_filt,
            st_filt,
            "1 parallel SSE stream",
        ),
    ]

    for base_y, title, badge, d_ms, s_ms, sub_note in groups:
        ax2.text(0, base_y + 0.76, title, fontsize=9.6, fontweight="bold", color=TEXT_PRIMARY, va="bottom")
        # Speedup badge
        ax2.text(
            max_ms * 0.99,
            base_y + 0.78,
            badge,
            fontsize=8.3,
            fontweight="bold",
            color=DOT_BLUE,
            ha="right",
            va="bottom",
            bbox={"boxstyle": "round,pad=0.25", "facecolor": DOT_BLUE_LIGHT, "edgecolor": "none"},
        )
        # Dot Apps bar (top of pair)
        bar_h = 0.26
        draw_rounded_bar(ax2, 0, base_y + 0.36, max(d_ms, 2.8), bar_h, DOT_BLUE, radius=0.05, zorder=3)
        ax2.text(
            max(d_ms, 2.8) + 3.2,
            base_y + 0.36 + bar_h / 2,
            f"{d_ms:.1f} ms  ({sub_note})",
            fontsize=8.6,
            fontweight="bold",
            color=DOT_BLUE,
            va="center",
        )
        # Streamlit bar (bottom of pair)
        draw_rounded_bar(ax2, 0, base_y + 0.02, s_ms, bar_h, ST_AMBER, radius=0.05, zorder=3)
        ax2.text(
            s_ms + 3.2,
            base_y + 0.02 + bar_h / 2,
            f"{s_ms:.1f} ms",
            fontsize=8.8,
            fontweight="bold",
            color="#A86618",
            va="center",
        )

    fig.text(
        0.362,
        0.145,
        'Dot Apps runs scope="view" transforms in-browser (0 HTTP calls);\n'
        "Streamlit triggers a WebSocket Python rerun on every toggle.",
        fontsize=8.0,
        color=TEXT_SECONDARY,
        va="bottom",
        linespacing=1.35,
    )

    # =========================================================================
    # PANEL 3: Browserless CI Bug Catch Rate (/5, higher is better)
    # =========================================================================
    dot_caught = ci["dot_apps"]["caught_count"]
    st_caught = ci["streamlit"]["caught_count"]
    total_bugs = ci["total_bugs"]

    fig.text(
        0.699, 0.735, "3. Browserless CI Bug Catch", fontsize=12.0, fontweight="bold", color=TEXT_PRIMARY, va="top"
    )
    fig.text(
        0.699,
        0.695,
        "5 injected coding-agent bugs · higher is better",
        fontsize=8.6,
        color=TEXT_MUTED,
        va="top",
    )

    # Top headline bars in Panel 3
    ax3_top = fig.add_axes([0.699, 0.50, 0.247, 0.155], facecolor=CARD_BG)
    ax3_top.set_xlim(0, 6.4)
    ax3_top.set_ylim(-0.1, 1.95)
    ax3_top.axis("off")

    # Dot Apps 5/5 bar
    ax3_top.text(0, 1.50, "dot-app validate --execute", fontsize=8.4, fontweight="bold", color=TEXT_PRIMARY)
    draw_rounded_bar(ax3_top, 0, 1.04, 5.0, 0.34, "#E7E5E4", radius=0.07, zorder=1)
    draw_rounded_bar(ax3_top, 0, 1.04, dot_caught, 0.34, DOT_BLUE, radius=0.07, zorder=3)
    ax3_top.text(
        5.22, 1.21, f"{dot_caught} / {total_bugs}", fontsize=10.5, fontweight="bold", color=DOT_BLUE, va="center"
    )

    # Streamlit 1/5 bar
    ax3_top.text(0, 0.56, "py_compile + ruff check", fontsize=8.4, fontweight="bold", color=TEXT_PRIMARY)
    draw_rounded_bar(ax3_top, 0, 0.10, 5.0, 0.34, "#E7E5E4", radius=0.07, zorder=1)
    draw_rounded_bar(ax3_top, 0, 0.10, st_caught, 0.34, ST_AMBER, radius=0.07, zorder=3)
    ax3_top.text(
        5.22, 0.27, f"{st_caught} / {total_bugs}", fontsize=10.5, fontweight="bold", color="#A86618", va="center"
    )

    # 5-bug checklist matrix below
    ax3_mat = fig.add_axes([0.699, 0.228, 0.247, 0.255], facecolor=CARD_BG)
    ax3_mat.set_xlim(0, 10)
    ax3_mat.set_ylim(-0.4, 5.6)
    ax3_mat.axis("off")

    ax3_mat.text(0.0, 5.15, "Injected Agent Mistake", fontsize=7.9, fontweight="bold", color=TEXT_MUTED)
    ax3_mat.text(7.2, 5.15, "Dot", fontsize=7.9, fontweight="bold", color=DOT_BLUE, ha="center")
    ax3_mat.text(9.0, 5.15, "ST", fontsize=7.9, fontweight="bold", color="#A86618", ha="center")
    ax3_mat.plot([0, 9.8], [4.85, 4.85], color=CARD_BORDER, linewidth=1.0)

    short_labels = {
        "sql_column_typo": "SQL column typo",
        "broken_chart_binding": "Chart column binding",
        "invalid_chart_type": "Invalid chart type",
        "dangling_filter_ref": "Undefined filter param",
        "schema_rename": "DB schema rename",
    }
    dot_by_id = {c["id"]: c["caught"] for c in ci["dot_apps"]["cases"]}
    st_by_id = {c["id"]: c["caught"] for c in ci["streamlit"]["cases"]}

    for idx, case in enumerate(ci["dot_apps"]["cases"]):
        y = 4.1 - idx * 0.96
        cid = case["id"]
        ax3_mat.text(0.0, y, short_labels[cid], fontsize=8.5, color=TEXT_PRIMARY, va="center")
        # Dot Apps status dot
        d_ok = dot_by_id[cid]
        ax3_mat.scatter([7.2], [y], s=95, color=DOT_BLUE if d_ok else MISS_DOT, zorder=4)
        ax3_mat.text(
            7.2,
            y,
            "\u2713" if d_ok else "\u00d7",
            fontsize=7.2,
            fontweight="bold",
            color="#FFFFFF" if d_ok else TEXT_MUTED,
            ha="center",
            va="center",
            zorder=5,
        )
        # Streamlit status dot
        s_ok = st_by_id[cid]
        ax3_mat.scatter([9.0], [y], s=95, color=ST_AMBER if s_ok else MISS_DOT, zorder=4)
        ax3_mat.text(
            9.0,
            y,
            "\u2713" if s_ok else "\u00d7",
            fontsize=7.2,
            fontweight="bold",
            color="#FFFFFF" if s_ok else TEXT_MUTED,
            ha="center",
            va="center",
            zorder=5,
        )
        if idx < 4:
            ax3_mat.plot([0, 9.8], [y - 0.48, y - 0.48], color="#ECEAE7", linewidth=0.7)

    fig.text(
        0.699,
        0.145,
        "ruff catches undefined Python vars (1/5); dot-app validates\n"
        "SQL, chart bindings, types & warehouse schema (5/5).",
        fontsize=8.0,
        color=TEXT_SECONDARY,
        va="bottom",
        linespacing=1.35,
    )

    # --- Footer ---
    fig.text(
        0.036,
        0.048,
        "Source: benchmarks/agent-bi-bench/results.json  ·  Reproduce: uv run python benchmarks/agent-bi-bench/run_bench.py",
        fontsize=8.2,
        color=TEXT_MUTED,
        va="bottom",
    )
    fig.text(
        0.964,
        0.048,
        "Evidence uses build-time DuckDB-WASM extraction (omitted from live server latency)",
        fontsize=8.2,
        color=TEXT_MUTED,
        ha="right",
        va="bottom",
    )

    OUT_DOCS.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(OUT_BENCH, dpi=200, facecolor=BG_WHITE)
    fig.savefig(OUT_DOCS, dpi=200, facecolor=BG_WHITE)
    plt.close(fig)
    print(f"Wrote {OUT_BENCH} and {OUT_DOCS}")


if __name__ == "__main__":
    main()
