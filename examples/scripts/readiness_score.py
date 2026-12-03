"""Compute launch readiness score, blocker counts, and workstream breakdown from warehouse order signals."""

import pandas as pd
from dot import load_df, params, save_df

signals = load_df("order_signals")
raw_buffer = params.get("readiness_buffer")
qa_buffer = 5.0 if raw_buffer is None or raw_buffer == "" else float(raw_buffer)

WORKSTREAM_META = {
    "Core Platform": ("Infra & Reliability", "Hannah M."),
    "Semantic Engine": ("Semantic Layer & Malloy", "Devon K."),
    "Analytics Pro": ("BI & Visualization Kit", "Priya S."),
    "Embedded SDK": ("SDK & Security Review", "Tomasz R."),
}

if signals.empty:
    save_df(
        pd.DataFrame(
            [
                {
                    "workstream": "No active workstreams",
                    "product": "N/A",
                    "owner": "Unassigned",
                    "completion_pct": 0.0,
                    "blockers": 1,
                    "status": "Blocked",
                    "revenue_at_stake": 0.0,
                    "readiness_score": 0.0,
                    "total_blockers": 1,
                    "ready_count": 0,
                    "at_risk_count": 1,
                    "target_score": 85.0,
                }
            ]
        )
    )
else:
    rows = []
    for rec in signals.to_dict("records"):
        product = str(rec.get("product") or "Platform")
        ws_name, owner = WORKSTREAM_META.get(product, (product, "Launch Ops"))
        raw_rev = rec.get("revenue")
        rev = 0.0 if raw_rev is None or raw_rev == "" or pd.isna(raw_rev) else float(raw_rev)
        raw_tgt = rec.get("target_revenue")
        tgt = 1.0 if raw_tgt is None or raw_tgt == "" or pd.isna(raw_tgt) else float(raw_tgt)
        raw_margin = rec.get("margin_pct")
        if raw_margin is None or raw_margin == "" or pd.isna(raw_margin):
            margin_pct = 50.0
        else:
            margin_pct = float(raw_margin)
        attainment = min(1.15, rev / max(tgt, 1.0))

        # Blend plan attainment and margin health into a 0-100 launch completion score, minus QA safety buffer
        raw_score = (attainment * 72.0) + (min(margin_pct, 80.0) * 0.38) - (qa_buffer * 0.65)
        completion = round(max(42.0, min(99.0, raw_score)), 1)

        if completion >= 88.0:
            blockers = 0
            status = "Ready"
        elif completion >= 80.0:
            blockers = 1
            status = "At Risk"
        else:
            blockers = 2
            status = "Blocked"

        rows.append(
            {
                "workstream": ws_name,
                "product": product,
                "owner": owner,
                "completion_pct": completion,
                "blockers": blockers,
                "status": status,
                "revenue_at_stake": round(rev, 0),
            }
        )

    df = pd.DataFrame(rows).sort_values("completion_pct", ascending=False).reset_index(drop=True)
    overall_score = round(float(df["completion_pct"].mean()), 1)
    total_blockers = int(df["blockers"].sum())
    ready_count = int((df["status"] == "Ready").sum())
    at_risk_count = int((df["status"] != "Ready").sum())

    df["readiness_score"] = overall_score
    df["total_blockers"] = total_blockers
    df["ready_count"] = ready_count
    df["at_risk_count"] = at_risk_count
    df["target_score"] = 85.0
    save_df(df)
