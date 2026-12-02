import { reactive, ref } from 'vue'
import { TAB_TAGS, TABS_TAGS, shownTabId, tabEntryId } from '@/utils/dotTabs'

// Whether each query's result on the member page is this run's own, and what the viewer
// should expect while it is not. A card reads the state of its `source` (and its
// `spark-source`) through the app context (AppPage); a surface that provides nothing
// (embed, preview, MCP) renders exactly as before.
//
// States: 'current' (this run's result, or an answer such as a failure card), 'confirming'
// (on screen while the run checks it: same inputs, at most an hour old and from today, so
// expect the same numbers), 'outdated' (expect different numbers: other filters or
// version, reason 'inputs', or older, reason 'age'), 'kept' (the run ended without a
// fresh result, the last good one for the same inputs stays), 'mismatched' (the run
// ended while the card still showed other filters), 'missing' (the run ended and nothing
// ever arrived). No entry while a run is in flight is 'pending'.

const CONFIRMING_MAX_AGE_MS = 60 * 60 * 1000
const SLOW_AFTER_MS = 60 * 1000
const CARD_TAGS = new Set(['chart', 'kpi', 'data-table', 'dot-chart-card', 'dot-table-card'])
// How far each state is from current, so a card reading two queries shows the worse.
const RANK = { current: 0, kept: 1, pending: 2, confirming: 3, outdated: 4, mismatched: 5, missing: 6 }
const NOT_CURRENT = new Set(['pending', 'confirming', 'outdated'])

/**
 * How a result computed at `computedAt` looks while it is checked: 'confirming' only within
 * the hour and on the same calendar day in the viewer's own timezone (a relative date such as
 * "last 7 days" is a different window tomorrow), 'outdated' otherwise.
 */
export function tierFor(computedAt, now = Date.now()) {
  const t = typeof computedAt === 'number' ? computedAt : Date.parse(computedAt)
  if (Number.isNaN(t)) return { state: 'outdated', reason: 'age' }
  const sameDay = new Date(t).toDateString() === new Date(now).toDateString()
  return sameDay && now - t >= -CONFIRMING_MAX_AGE_MS && now - t <= CONFIRMING_MAX_AGE_MS
    ? { state: 'confirming' }
    : { state: 'outdated', reason: 'age' }
}

/** `gesture`: open | replace | filter | version | refresh | retry. */
export function beginEntries(entries, gesture, datasets, now = Date.now()) {
  const next = {}
  if (gesture === 'open') return next
  for (const [name, ds] of Object.entries(datasets || {})) {
    if (!ds) continue
    const prev = entries[name]
    const computedAt = ds.computed_at || prev?.computedAt || null
    if (gesture === 'refresh' || gesture === 'retry') {
      // A card still showing other filters stays so: only its own result can settle it.
      if (prev?.state === 'mismatched' || (prev?.state === 'outdated' && prev.reason === 'inputs')) {
        next[name] = { state: 'outdated', reason: 'inputs', computedAt }
      } else {
        next[name] = { ...tierFor(computedAt ?? now, now), computedAt }
      }
    } else {
      next[name] = { state: 'outdated', reason: 'inputs', computedAt }
    }
  }
  return next
}

/** The entry a dataset that arrived in this run gives its query. */
export function entryForDataset(prev, ds, now = Date.now()) {
  if (ds?.stale === 'revalidating') {
    return { ...tierFor(ds.computed_at, now), computedAt: ds.computed_at || null, painted: true }
  }
  if (ds?.stale === 'fallback') return { state: 'kept', computedAt: ds.computed_at || null }
  return {
    state: 'current',
    computedAt: ds?.computed_at || new Date(now).toISOString(),
    settledFrom: prev?.state || null,
    // Shown first from an earlier result in this run, and these rows differ from it.
    changed: !!prev?.painted,
  }
}

/** What is left unsettled when a run ends, done or interrupted. */
export function settleEntries(entries, queryNames) {
  const next = { ...entries }
  for (const name of queryNames || []) {
    const entry = next[name]
    if (!entry) next[name] = { state: 'missing' }
    else if (entry.state === 'outdated' && entry.reason === 'inputs') next[name] = { ...entry, state: 'mismatched' }
    else if (entry.state === 'confirming' || entry.state === 'outdated') next[name] = { ...entry, state: 'kept' }
  }
  return next
}

/** One state for a card reading `states` (its source and spark source): the worst one. */
export function worstState(states) {
  let worst = null
  for (const state of states) {
    if (state && (worst === null || RANK[state.state] > RANK[worst.state])) worst = state
  }
  return worst
}

/**
 * Every card of a document as `{ id, sources, shown }`: its artifact key, the queries it
 * reads, and whether the viewer can see it with `choices` (the page's tab choices, as
 * appLanes/tabPull reads them): outside any `<tabs>`, or on the chosen tab of each, the
 * default where none is chosen.
 */
export function documentCards(node, out = [], choices = {}, shown = true) {
  if (!node) return out
  const sources = [node.attrs?.source, node.attrs?.['spark-source']].filter(Boolean)
  if (CARD_TAGS.has(node.tag) && sources.length) {
    out.push({ id: node.attrs?.id || node.attrs?.source, sources, shown })
  }
  const children = (node.children || []).filter(Boolean)
  let pick = null
  if (TABS_TAGS.has(node.tag)) {
    const ids = children.filter(child => TAB_TAGS.has(child.tag)).map(tabEntryId)
    pick = shownTabId(node, ids, choices)
  }
  let tabIndex = 0
  for (const child of children) {
    const onTab = pick !== null && TAB_TAGS.has(child.tag)
    const visible = shown && (!onTab || tabEntryId(child, tabIndex) === pick)
    if (onTab) tabIndex += 1
    documentCards(child, out, choices, visible)
  }
  return out
}

/** Every card of a document as the queries it reads. */
export function cardSources(node) {
  return documentCards(node).map(card => card.sources)
}

/** Whether the document runs scripts of its own, which may draw from any dataset. */
export function hasAuthorScript(node) {
  if (!node) return false
  if (node.tag === 'script') return true
  return (node.children || []).some(hasAuthorScript)
}

/**
 * The one run-outcome line for the notice line, or null. Counted in cards, not queries,
 * and with tab `choices` only the cards the viewer can find on screen: a card that did not
 * update on another tab is mentioned only when no card on screen did.
 */
export function runOutcomeText(entries, body, choices = null) {
  const counts = { mismatched: 0, kept: 0, missing: 0 }
  let elsewhere = 0
  for (const card of documentCards(body, [], choices || {})) {
    const state = worstState(card.sources.map(name => entries[name]))?.state
    if (!(state in counts)) continue
    if (choices && !card.shown) elsewhere += 1
    else counts[state] += 1
  }
  const kinds = Object.keys(counts).filter(kind => counts[kind])
  if (!kinds.length) {
    if (!elsewhere) return null
    return elsewhere === 1 ? "A card on another tab didn't update." : "Some cards on other tabs didn't update."
  }
  const total = kinds.reduce((sum, kind) => sum + counts[kind], 0)
  const cards = n => (n === 1 ? '1 card' : `${n} cards`)
  if (kinds.length > 1) return `${cards(total)} didn't update.`
  const kind = kinds[0]
  const one = total === 1
  if (kind === 'mismatched') return `${cards(total)} still ${one ? 'shows' : 'show'} the previous filters.`
  if (kind === 'kept') return `${cards(total)} couldn't refresh.`
  return `${cards(total)} didn't load.`
}

/** The member page's per-query freshness, held by the app store for the run on screen. */
export function useDatasetFreshness() {
  const entries = reactive({})
  // A run is in flight: a query with no entry is pending.
  const running = ref(false)
  // The run has gone on long enough that a card still waiting says so.
  const slow = ref(false)
  // The run began with data on screen (a refresh, retry, filter or version), so its end may be announced.
  let beganWithData = false
  // The queries this run answers: only these read as pending while it is in flight (an
  // on-demand query runs on a drill, never in a run).
  let expected = new Set()
  // This run's queries shown first from an earlier result, and those whose fresh rows differed.
  let paintedNames = new Set()
  let changedNames = new Set()
  let slowTimer = null

  const replaceAll = next => {
    for (const key of Object.keys(entries)) if (!(key in next)) delete entries[key]
    Object.assign(entries, next)
  }
  const stopSlow = () => {
    clearTimeout(slowTimer)
    slowTimer = null
    slow.value = false
  }

  return {
    entries,
    running,
    slow,
    begin(gesture, datasets, queryNames = []) {
      paintedNames = new Set()
      changedNames = new Set()
      expected = new Set(queryNames)
      replaceAll(beginEntries(entries, gesture, datasets))
      beganWithData = ['filter', 'version', 'refresh', 'retry'].includes(gesture) && Object.keys(entries).length > 0
      running.value = true
      stopSlow()
      slowTimer = setTimeout(() => {
        slow.value = true
      }, SLOW_AFTER_MS)
    },
    /** A structure that replaced what was on screen: nothing of it is shown any more. */
    cleared() {
      replaceAll({})
    },
    /** The queries the structure on screen says this run answers. */
    expect(queryNames) {
      expected = new Set(queryNames)
    },
    dataset(name, ds) {
      const entry = entryForDataset(entries[name], ds)
      if (entry.painted) paintedNames.add(name)
      if (entry.changed && ds?.status === 'completed') changedNames.add(name)
      entries[name] = entry
    },
    confirmed(name, computedAt) {
      const prev = entries[name]
      entries[name] = {
        state: 'current',
        computedAt: computedAt || new Date().toISOString(),
        settledFrom: prev?.state || null,
        changed: false,
      }
    },
    settle(queryNames) {
      replaceAll(settleEntries(entries, queryNames))
      running.value = false
      stopSlow()
    },
    reset() {
      replaceAll({})
      running.value = false
      beganWithData = false
      expected = new Set()
      stopSlow()
    },
    /** The state of one query on screen, or null where nothing is tracked. */
    stateOf(name) {
      if (!name) return null
      return entries[name] || (running.value && expected.has(name) ? { state: 'pending' } : null)
    },
    /**
     * Whether the run that just ended should be announced as "Dashboard updated": it began
     * with data on screen or showed earlier results first, and every card got its own.
     */
    updatedEverything(body) {
      return (beganWithData || paintedNames.size > 0) && !runOutcomeText(entries, body)
    },
    /** The oldest result shown first that is still waiting for its own, or null. */
    paintedSince() {
      const times = Object.values(entries)
        .filter(entry => entry.painted && NOT_CURRENT.has(entry.state))
        .map(entry => Date.parse(entry.computedAt))
        .filter(t => !Number.isNaN(t))
      return times.length ? Math.min(...times) : null
    },
    /** Cards this run showed from an earlier result, and those whose numbers then changed. */
    cardCounts(body) {
      let stale = 0
      let changed = 0
      for (const sources of cardSources(body)) {
        if (sources.some(name => paintedNames.has(name))) stale += 1
        if (sources.some(name => changedNames.has(name))) changed += 1
      }
      return { staleCards: stale, changedCards: changed }
    },
  }
}
