import { ref } from 'vue'
import { MAX_STATE_BYTES } from '@/utils/appDataSdk'

// Browsers cap a `keepalive` request body at 64KB, well under MAX_STATE_BYTES.
// Past the cap the fetch is rejected outright, so an exit write must stay under
// it — see `queue()` and `flushOnExit()`.
const KEEPALIVE_MAX_BYTES = 64 * 1024

// Both limits are byte limits, but `String.length` counts UTF-16 code units —
// one CJK character is 1 unit and 3 UTF-8 bytes, so 30k of them measure as 30KB
// and encode to 90KB. `fetch` sends the UTF-8, so measure that.
const encoder = new TextEncoder()
const byteLength = s => encoder.encode(s).length
import { getBearerToken } from '@/utils/workspaceAuth'

/**
 * Per-viewer saved state behind `dot.store`. The sandboxed frame and the product
 * UI share it so an app cannot save in one and silently not the other; they
 * differ only in how bytes move, which is the `transport`.
 */

/** A workspace tab authenticates with a Bearer token rather than the parent-org
 *  cookie; without it the write is attributed to the wrong viewer. */
export function httpStateTransport(endpointFor) {
  const headers = (write = false) => {
    const h = write ? { 'Content-Type': 'text/plain;charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' } : {}
    const bearer = getBearerToken()
    if (bearer) h['Authorization'] = `Bearer ${bearer}`
    return h
  }
  // Drain the body even on errors: an unread response leaves the request
  // outstanding, which holds a connection and defeats networkidle waits.
  const settle = async res => {
    const text = await res.text().catch(() => '')
    let json = null
    try {
      json = JSON.parse(text)
    } catch {
      /* error bodies are not always JSON */
    }
    return { ok: res.ok, status: res.status, json }
  }
  return {
    async read() {
      const res = await fetch(endpointFor(), { credentials: 'same-origin', headers: headers() })
      return settle(res)
    },
    async write(body, { keepalive = false, signal } = {}) {
      const res = await fetch(endpointFor(), {
        method: 'POST',
        credentials: 'same-origin',
        headers: headers(true),
        body,
        keepalive,
        signal,
      })
      return settle(res)
    },
  }
}

/** Transport for the sandboxed frame: the host document makes the call. */
export function brokerStateTransport(broker) {
  const settle = res => ({ ok: res.ok, status: res.status, json: res.data })
  return {
    read: async () => settle(await broker.readState()),
    write: async (body, opts) => settle(await broker.writeState(body, opts)),
  }
}

/** `onPendingChange()` hears whenever what is saved but not yet written changes
 *  (`pendingBody()`): the app page's frame hands it to its page, which writes it on
 *  the way out (MemberAppFrame). */
export function useSavedAppState(transport, { onPendingChange = null } = {}) {
  const saved = ref(null)
  const error = ref(null)
  const dirty = new Set()
  const removed = new Set()
  let hydrated = false
  let timer = null
  // Bumped on every reset(). A request started before a bag swap must not be
  // allowed to land in the bag that replaced it — its payload belongs to a
  // different app entirely.
  let generation = 0

  // A patch, never the whole document: each surface holds a snapshot taken at
  // load, so sending all of it would let one tab delete another tab's keys.
  const patchBody = () => patchBodyWith()

  /** The body this write would carry, optionally folding extra keys back in.
   *
   *  `flushOnExit` needs to know how big the body *would* be before deciding
   *  whether cancelling the in-flight request buys anything — measuring after
   *  requeueing would be too late to change its mind. */
  const patchBodyWith = (extraDirty = [], extraRemoved = []) => {
    if (!saved.value) return null
    const patch = {}
    for (const k of [...dirty, ...extraDirty]) if (k in saved.value) patch[k] = saved.value[k]
    const remove = [...new Set([...removed, ...extraRemoved])]
    if (!Object.keys(patch).length && !remove.length) return null
    return JSON.stringify({ patch, remove })
  }

  async function hydrate() {
    hydrated = true
    if (!transport) {
      saved.value = {}
      return
    }
    const gen = generation
    try {
      const res = await transport.read()
      if (gen !== generation) return
      // Not ok = this viewer has no server-side state (anonymous frame, or no
      // access). Leave `saved` null so dot.store reports it can't persist.
      if (!res.ok) return
      saved.value = res.json?.state && typeof res.json.state === 'object' ? res.json.state : {}
    } catch {
      /* offline — reported through `persists` rather than thrown at the author */
    }
  }

  /** A key touched during the request is newer: restoring the old operation
   *  would put it in both `patch` and `remove`, and removals apply last. */
  function requeue(sending, removing) {
    const setDuring = new Set(dirty)
    const removedDuring = new Set(removed)
    sending.forEach(k => {
      if (!removedDuring.has(k)) dirty.add(k)
    })
    removing.forEach(k => {
      if (!setDuring.has(k)) removed.add(k)
    })
  }

  function queue(key, isRemoval) {
    if (isRemoval) removed.add(key)
    else {
      removed.delete(key)
      dirty.add(key)
    }
    if (timer) clearTimeout(timer)
    // An exit write is rejected above the keepalive cap, and on a real unload
    // `recover()` never gets to run — the document is already going away — so
    // the write would simply be lost. Flush the moment the pending patch
    // outgrows the cap. This narrows the exit body but cannot bound it:
    // `flushOnExit()` folds an aborted in-flight patch back in afterwards, so
    // it re-checks the size itself. `dirty` only holds keys touched since the
    // last flush, so this measures what changed, not the whole document.
    const pending = patchBody()
    if (pending && byteLength(pending) > KEEPALIVE_MAX_BYTES) {
      flush()
      return
    }
    timer = setTimeout(flush, 750)
    onPendingChange?.()
  }

  // One write at a time. The echo merge below protects keys still sitting in
  // `dirty` when the response lands; a second flush clears `dirty` first, so an
  // overlapping pair loses exactly that protection and the older echo rolls the
  // newer edit back — and can land last on the server too. The broker enforces
  // the same cap of one for `state-write`; `httpStateTransport` has no such
  // serialization of its own, so it belongs here.
  let drain = null
  let again = false
  // The snapshot a normal flush is currently carrying. `flushOnce()` clears
  // `dirty`/`removed` the moment it starts, so without this the exit path finds
  // nothing to resend for a write the browser is about to cancel on unload.
  let inFlight = null

  function flush() {
    timer = null
    if (drain) {
      again = true
      return drain
    }
    drain = (async () => {
      try {
        do {
          again = false
          await flushOnce()
        } while (again)
      } finally {
        drain = null
      }
    })()
    return drain
  }

  async function flushOnce() {
    if (!transport) {
      // Session-scoped (preview): the in-memory bag IS the store.
      dirty.clear()
      removed.clear()
      return
    }
    const body = patchBody()
    if (!body) return
    if (byteLength(body) > MAX_STATE_BYTES) {
      error.value = 'state_too_large'
      return
    }
    const sending = [...dirty]
    const removing = [...removed]
    dirty.clear()
    removed.clear()
    const gen = generation
    const rearm = () => requeue(sending, removing)
    // The broker serializes `state-write` itself; only the HTTP transport can
    // have a write in the air that the exit path needs to cancel.
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const mine = { sending, removing, controller, superseded: false }
    inFlight = mine
    onPendingChange?.()
    try {
      const res = await transport.write(body, { signal: controller?.signal })
      // Superseded by a bag swap: these keys belong to the app we left, so
      // neither converge them into the new bag nor rearm them for its endpoint.
      if (gen !== generation) return
      if (!res.ok) {
        rearm()
        error.value = res.status === 413 ? 'state_too_large' : res.status === 404 ? 'expired' : 'write_failed'
        return
      }
      const merged = res.json?.state
      if (merged && typeof merged === 'object' && saved.value) {
        // Keys written while this request was in flight are newer than the
        // snapshot the server just echoed. Converging onto the response would
        // roll them back, and the already-scheduled flush would then persist
        // the rolled-back value — a silent loss of the user's latest edit.
        const inFlightWrites = new Set([...dirty, ...removed])
        for (const k of Object.keys(saved.value)) {
          if (!(k in merged) && !inFlightWrites.has(k)) delete saved.value[k]
        }
        for (const [k, v] of Object.entries(merged)) {
          if (!inFlightWrites.has(k)) saved.value[k] = v
        }
      }
      error.value = null
    } catch {
      if (gen !== generation) return
      rearm()
      // The exit path aborted this deliberately and is resending the same keys
      // with newer values, so it is not a failure the author should see.
      if (!mine.superseded) error.value = 'write_failed'
    } finally {
      // Settled: the keys are either persisted, rearmed by `rearm()`, or
      // deliberately dropped after a bag swap. Nothing left for exit to rescue.
      if (inFlight === mine) inFlight = null
      onPendingChange?.()
    }
  }

  /** What an exit write would carry now: every key not yet known to be written, the
   *  one in flight included (the browser cancels it on unload). Null when nothing is. */
  function pendingBody() {
    if (!transport) return null
    return patchBodyWith(inFlight?.sending || [], inFlight?.removing || [])
  }

  /** keepalive caps the body at 64KB, under MAX_STATE_BYTES. `queue()` flushes
   *  early to keep the pending patch under it, but that guard runs when a key is
   *  touched and cannot see the aborted in-flight patch this folds back in below
   *  — so the size is re-checked here, and keepalive is dropped when the body
   *  would exceed it. Asking for keepalive over the cap is a guaranteed browser
   *  rejection, which on a real unload is silent lost work; a plain request at
   *  least completes on the visibilitychange path, where the document survives. */
  function flushOnExit() {
    if (!transport) return
    // A normal flush may still be in the air, and the browser cancels it on
    // unload. Its keys already left `dirty`, so fold them back before
    // snapshotting or they are the one copy nobody resends. Rewriting values
    // that did land is harmless — the server merges the patch.
    if (inFlight) {
      // Aborting is only right when we can replace it with something at least
      // as likely to land. It carries older values for these keys and would
      // otherwise be free to reach SQLite after the exit write and become the
      // durable last writer — so when the replacement fits in a keepalive
      // request, cancel and resend.
      //
      // When it does NOT fit, cancelling is strictly worse than leaving it
      // alone: keepalive is unavailable, so the replacement goes out as a
      // normal fetch issued *during unload*, which the browser is far more
      // likely to drop than the request already in flight. Let it finish and
      // leave its keys out of this write. Values edited since it left are
      // still queued and go out below.
      const replacement = patchBodyWith(inFlight.sending, inFlight.removing)
      if (replacement !== null && byteLength(replacement) <= KEEPALIVE_MAX_BYTES) {
        inFlight.superseded = true
        inFlight.controller?.abort()
        requeue(inFlight.sending, inFlight.removing)
      }
    }
    const body = patchBody()
    if (!body) return
    const sending = [...dirty]
    const removing = [...removed]
    dirty.clear()
    removed.clear()
    const gen = generation
    const recover = () => {
      if (gen !== generation) return
      requeue(sending, removing)
      if (timer) clearTimeout(timer)
      timer = setTimeout(flush, 750)
    }
    const keepalive = byteLength(body) <= KEEPALIVE_MAX_BYTES
    try {
      Promise.resolve(transport.write(body, { keepalive })).then(res => {
        if (!res?.ok) recover()
      }, recover)
    } catch {
      recover()
    }
    onPendingChange?.()
  }

  /** The slice of SDK context that backs `dot.store`. */
  const sdkContext = {
    get savedState() {
      return saved.value
    },
    get savedStateWritable() {
      return saved.value !== null && error.value !== 'expired'
    },
    get savedStateError() {
      return error.value
    },
    persistSavedState(key, isRemoval) {
      queue(key, isRemoval)
    },
    flushSavedState() {
      if (timer) clearTimeout(timer)
      return flush()
    },
  }

  /** Abandon this bag and load another app's.
   *
   *  Vue Router reuses one AppPage instance across `/apps/A` -> `/apps/B`, so
   *  without this B would read A's state and A's pending writes would be
   *  posted into B. `flushTo` is the OLD transport: pending work belongs to the
   *  app it was written in. */
  async function reset(flushTo) {
    if (timer) clearTimeout(timer)
    timer = null
    generation += 1
    const body = patchBody()
    if (body && flushTo) {
      try {
        await flushTo.write(body)
      } catch {
        /* the app being left is best-effort; never block the new one */
      }
    }
    dirty.clear()
    removed.clear()
    saved.value = null
    error.value = null
    hydrated = false
    onPendingChange?.()
    await hydrate()
  }

  return {
    saved,
    error,
    sdkContext,
    hydrate,
    reset,
    flush,
    flushOnExit,
    pendingBody,
    get isHydrated() {
      return hydrated
    },
  }
}
