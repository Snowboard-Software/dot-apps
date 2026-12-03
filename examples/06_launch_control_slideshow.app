<!doctype html>
<html lang="en">
<head>
  <title>Launch Control Deck</title>
  <meta name="category" content="Interactive Deck">
  <meta name="description" content="Interactive 3-slide executive launch deck with keyboard arrow navigation, external Python readiness scoring, gauge meter, and sign-off action.">
  <meta name="connection" content="warehouse">
  <theme preset="vivid"/>

  <filter name="region" type="select" label="Launch Region" column="region" table="orders"/>
  <filter name="readiness_buffer" type="slider" label="QA Buffer (%)" min="0" max="15" step="1" default="5"/>

  <query name="order_signals" type="raw-sql" connection="warehouse">
    SELECT
      product,
      ROUND(SUM(revenue), 0) AS revenue,
      ROUND(SUM(target_revenue), 0) AS target_revenue,
      SUM(deals) AS deals,
      SUM(won_deals) AS won_deals,
      ROUND((SUM(revenue) - SUM(cost)) / NULLIF(SUM(revenue), 0) * 100.0, 1) AS margin_pct
    FROM orders
    WHERE ($region IS NULL OR region = $region)
    GROUP BY 1
    ORDER BY revenue DESC
  </query>

  <query name="readiness" type="python" inputs="order_signals" uses="region,readiness_buffer" src="scripts/readiness_score.py"/>

  <query name="record_signoff" type="python" trigger="action" inputs="readiness" uses="region,readiness_buffer">
from dot import load_df, params, set_message

df = load_df("readiness")
score = float(df["readiness_score"].iloc[0]) if len(df) else 0.0
blockers = int(df["total_blockers"].iloc[0]) if len(df) else 0
region = params.get("region") or "Global"
raw_buf = params.get("readiness_buffer")
buf_val = 5.0 if raw_buf is None or raw_buf == "" else float(raw_buf)
buf = int(buf_val) if buf_val.is_integer() else buf_val
set_message(
    f"Session sign-off preview recorded for {region}: readiness {score:.1f}/100 with {blockers} open blocker(s) (QA buffer {buf}%)."
)
  </query>

  <style>
    .deck-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      padding: 0.65rem 0.85rem;
      border-radius: 0.75rem;
      border: 1px solid hsl(var(--border));
      background: hsl(var(--card));
    }
    .deck-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 0.4rem;
    }
    .deck-pill {
      padding: 0.35rem 0.75rem;
      border-radius: 9999px;
      font-size: 0.8rem;
      font-weight: 500;
      border: 1px solid hsl(var(--border));
      background: transparent;
      color: hsl(var(--foreground));
      cursor: pointer;
      transition: all 140ms ease;
    }
    .deck-pill.is-active {
      background: hsl(var(--primary));
      border-color: hsl(var(--primary));
      color: hsl(var(--primary-foreground, 0 0% 100%));
    }
    .deck-nav-btn {
      padding: 0.35rem 0.75rem;
      border-radius: 0.5rem;
      font-size: 0.8rem;
      font-weight: 500;
      border: 1px solid hsl(var(--border));
      background: hsl(var(--background));
      color: hsl(var(--foreground));
      cursor: pointer;
    }
    .deck-nav-btn:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }
    .deck-slide {
      display: none;
    }
    .deck-slide.is-active {
      display: block;
    }
  </style>
</head>
<body class="space-y-4 p-4 max-w-6xl mx-auto">
  <header class="flex flex-wrap items-center justify-between gap-3">
    <div class="space-y-1">
      <p class="text-xs font-semibold uppercase tracking-wider opacity-60">Interactive Executive Deck</p>
      <h1 class="text-2xl font-semibold tracking-tight">Launch Control Slideshow</h1>
      <p class="text-sm opacity-75">
        Use slide pills or Left/Right arrow keys to walk through launch readiness, workstream blockers, and final sign-off.
      </p>
    </div>
    <span id="deck-counter" class="text-xs font-mono opacity-70">Slide 1 / 3</span>
  </header>

  <div class="deck-toolbar">
    <div class="deck-pills" role="tablist" aria-label="Launch deck slides">
      <button type="button" class="deck-pill is-active" data-slide-target="0">1 · Readiness &amp; Gauge</button>
      <button type="button" class="deck-pill" data-slide-target="1">2 · Workstreams &amp; Blockers</button>
      <button type="button" class="deck-pill" data-slide-target="2">3 · Sign-off &amp; Action</button>
    </div>
    <div class="flex items-center gap-2">
      <button type="button" id="deck-prev" class="deck-nav-btn">← Prev</button>
      <button type="button" id="deck-next" class="deck-nav-btn">Next →</button>
    </div>
  </div>

  <filter-bar/>

  <!-- Slide 1: Launch Readiness & Gauge -->
  <section class="deck-slide is-active space-y-4" data-slide="0">
    <kpis source="readiness">
      <kpi col="readiness_score" title="Readiness Score" fmt="decimal" target="85" target-label="Launch gate"/>
      <kpi col="ready_count" title="Ready Workstreams" fmt="integer"/>
      <kpi col="at_risk_count" title="Needs Attention" fmt="integer"/>
      <kpi col="total_blockers" title="Open Blockers" fmt="integer"/>
    </kpis>

    <if source="readiness" when="total_blockers > 0">
      <alert type="warning" title="Active Launch Blockers Detected">
        There are currently <strong>{{readiness.total_blockers | integer}}</strong> open blocker(s) across at-risk workstreams. Advance to Slide 2 to inspect owners and completion status.
      </alert>
    </if>
    <if source="readiness" when="total_blockers == 0">
      <alert type="success" title="All Launch Gates Clear">
        Every workstream has cleared the readiness bar with zero open blockers. Ready for executive sign-off on Slide 3.
      </alert>
    </if>

    <grid cols="2">
      <chart source="readiness" type="gauge" col="readiness_score"
             min="0" max="100" target="85" fmt="decimal" height="280"
             title="Overall Launch Readiness"
             subtitle="Scored by scripts/readiness_score.py against the 85-point go-live gate."/>
      <md>
### Go / No-Go Criteria

- **Composite readiness:** **{{readiness.readiness_score | decimal:1}} / 100** (gate threshold: **85.0**).
- **Workstream health:** **{{readiness.ready_count | integer}}** workstream(s) green, **{{readiness.at_risk_count | integer}}** needing review.
- **Open blockers:** **{{readiness.total_blockers | integer}}** blocker(s) remaining under the current QA buffer.

Adjust the **QA Buffer** slider above to stress-test launch readiness live across all three slides.
      </md>
    </grid>
  </section>

  <!-- Slide 2: Workstream Progress & Blockers -->
  <section class="deck-slide space-y-4" data-slide="1">
    <grid cols="2">
      <chart source="readiness" type="bar-h" x="workstream" y="completion_pct"
             sort="desc" fmt="percent-unit" height="320"
             title="Workstream Completion (%)"
             subtitle="Weighted by revenue attainment, margin health, and QA buffer."/>
      <data-table source="readiness" title="Workstream Ownership &amp; Blockers" sort="completion_pct desc">
        <column col="workstream" label="Workstream"/>
        <column col="owner" label="Owner"/>
        <column col="completion_pct" label="Completion" fmt="percent-unit" bar/>
        <column col="blockers" label="Blockers" fmt="integer"/>
        <column col="status" label="Status"/>
      </data-table>
    </grid>
  </section>

  <!-- Slide 3: Sign-off & Action Log -->
  <section class="deck-slide space-y-4" data-slide="2">
    <md>
## Executive Sign-off Checklist

1. **Readiness score:** Verified at **{{readiness.readiness_score | decimal:1}} / 100** against the 85.0 launch gate.
2. **Blocker disposition:** **{{readiness.total_blockers | integer}}** active blocker(s) triaged with named workstream owners.
3. **Session preview:** Click **Record Launch Sign-off** below to dispatch the server-side Python action query and preview the sign-off confirmation (read-only demo mode — no external database write).
    </md>

    <div class="flex flex-wrap items-center gap-3">
      <button action="record_signoff"
              class="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-violet-700">
        Record Launch Sign-off
      </button>
      <span class="text-xs opacity-70">Triggers <code>record_signoff</code> Python action with a live session preview toast (no durable write).</span>
    </div>
  </section>

  <script>
    (function () {
      const slides = Array.from(document.querySelectorAll('.deck-slide'));
      const pills = Array.from(document.querySelectorAll('.deck-pill'));
      const prevBtn = document.getElementById('deck-prev');
      const nextBtn = document.getElementById('deck-next');
      const counter = document.getElementById('deck-counter');
      if (!slides.length) return;

      let active = 0;

      function goTo(index) {
        active = Math.max(0, Math.min(slides.length - 1, index));
        slides.forEach((el, idx) => el.classList.toggle('is-active', idx === active));
        pills.forEach((btn, idx) => btn.classList.toggle('is-active', idx === active));
        if (prevBtn) prevBtn.disabled = active === 0;
        if (nextBtn) nextBtn.disabled = active === slides.length - 1;
        if (counter) counter.textContent = `Slide ${active + 1} / ${slides.length}`;
        requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
      }

      pills.forEach((btn) => {
        btn.addEventListener('click', () => goTo(Number(btn.dataset.slideTarget || 0)));
      });
      if (prevBtn) prevBtn.addEventListener('click', () => goTo(active - 1));
      if (nextBtn) nextBtn.addEventListener('click', () => goTo(active + 1));

      if (window.__dotLaunchDeckKeyHandler) {
        window.removeEventListener('keydown', window.__dotLaunchDeckKeyHandler);
      }
      window.__dotLaunchDeckKeyHandler = function (ev) {
        const tag = (ev.target && ev.target.tagName) ? ev.target.tagName.toLowerCase() : '';
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || ev.metaKey || ev.ctrlKey || ev.altKey) {
          return;
        }
        if (ev.key === 'ArrowRight') goTo(active + 1);
        else if (ev.key === 'ArrowLeft') goTo(active - 1);
      };
      window.addEventListener('keydown', window.__dotLaunchDeckKeyHandler);
      goTo(0);
    })();
  </script>
</body>
</html>
