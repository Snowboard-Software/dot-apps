import { reactive } from 'vue'
import { encodeAppPath } from '@/utils/appAssetUrl'
import { isStaticBundleMode } from '@/utils/staticBundle'

/**
 * Shell/module-level saved-state write queue shared across `DotApp` mounts.
 *
 * Keeping pending writes, per-key local revisions, in-flight flush counts, and
 * unacknowledged write errors at module scope ensures that navigating back to
 * the Gallery (unmounting `DotApp`) while a flush fails (e.g. HTTP 503) never
 * drops the unacknowledged write or its error: reopening the app immediately
 * re-applies the pending value, retains the error until acknowledged, and
 * retries the write cleanly.
 */
export const pendingStateWritesByApp = new Map() // appId -> Map<key, { value, isDelete, base, rev }>
export const localKeyRevByApp = new Map() // appId -> Map<key, number>
export const inFlightFlushCountByApp = new Map() // appId -> active flush count
export const lastWriteErrorByApp = reactive(new Map()) // appId -> string

let statePersistTimer = null
let stateFlushPromise = null

export function getLocalKeyRev(appId, key) {
  return localKeyRevByApp.get(appId)?.get(key) || 0
}

export function bumpLocalKeyRev(appId, key) {
  let revs = localKeyRevByApp.get(appId)
  if (!revs) {
    revs = new Map()
    localKeyRevByApp.set(appId, revs)
  }
  const next = (revs.get(key) || 0) + 1
  revs.set(key, next)
  return next
}

export function snapshotLocalKeyRevs(appId) {
  return new Map(localKeyRevByApp.get(appId) || [])
}

export function getPendingWrites(appId) {
  return pendingStateWritesByApp.get(appId) || null
}

export function hasPendingWrites(appId) {
  const map = pendingStateWritesByApp.get(appId)
  return Boolean(map && map.size > 0)
}

export function getLastWriteError(appId) {
  if (!appId) return null
  return lastWriteErrorByApp.get(appId) ?? null
}

function incInFlightFlush(appId) {
  inFlightFlushCountByApp.set(appId, (inFlightFlushCountByApp.get(appId) || 0) + 1)
}

function decInFlightFlush(appId) {
  const next = (inFlightFlushCountByApp.get(appId) || 1) - 1
  if (next <= 0) inFlightFlushCountByApp.delete(appId)
  else inFlightFlushCountByApp.set(appId, next)
}

export function isFlushInFlight(appId) {
  return inFlightFlushCountByApp.has(appId)
}

export function waitForInFlightFlush(appId) {
  if (!appId || !inFlightFlushCountByApp.has(appId) || !stateFlushPromise) {
    return Promise.resolve()
  }
  return stateFlushPromise.catch(() => {})
}

export function queueSavedStateWrite(appId, key, { value = null, isDelete = false, base = '', debounceMs = 250 } = {}) {
  if (!appId || isStaticBundleMode()) return 0
  const rev = bumpLocalKeyRev(appId, key)
  let appMap = pendingStateWritesByApp.get(appId)
  if (!appMap) {
    appMap = new Map()
    pendingStateWritesByApp.set(appId, appMap)
  }
  appMap.set(key, {
    value: isDelete ? null : value,
    isDelete: !!isDelete,
    base,
    rev,
  })
  clearTimeout(statePersistTimer)
  statePersistTimer = setTimeout(() => {
    flushSavedState()
  }, debounceMs)
  return rev
}

export function flushSavedState(targetAppId = null, { keepalive = false } = {}) {
  if (isStaticBundleMode()) {
    clearTimeout(statePersistTimer)
    statePersistTimer = null
    pendingStateWritesByApp.clear()
    lastWriteErrorByApp.clear()
    return stateFlushPromise || Promise.resolve()
  }

  if (targetAppId != null) {
    const hasOtherPending = [...pendingStateWritesByApp.entries()].some(
      ([appId, map]) => appId !== targetAppId && map && map.size > 0
    )
    if (!hasOtherPending) {
      clearTimeout(statePersistTimer)
      statePersistTimer = null
    }
  } else {
    clearTimeout(statePersistTimer)
    statePersistTimer = null
  }

  const trackedAppIds =
    targetAppId != null
      ? pendingStateWritesByApp.get(targetAppId)?.size
        ? [targetAppId]
        : []
      : [...pendingStateWritesByApp.entries()]
          .filter(([, map]) => map && map.size > 0)
          .map(([appId]) => appId)

  if (!trackedAppIds.length) {
    return stateFlushPromise || Promise.resolve()
  }

  for (const appId of trackedAppIds) {
    incInFlightFlush(appId)
  }

  const run = async () => {
    try {
      const batches = []
      if (targetAppId != null) {
        const map = pendingStateWritesByApp.get(targetAppId)
        if (map && map.size) {
          batches.push({ appId: targetAppId, entries: [...map.entries()].map(([k, v]) => [k, { ...v }]) })
        }
      } else {
        for (const [appId, map] of pendingStateWritesByApp.entries()) {
          if (map && map.size) {
            batches.push({ appId, entries: [...map.entries()].map(([k, v]) => [k, { ...v }]) })
          }
        }
      }

      for (const { appId: batchAppId, entries } of batches) {
        incInFlightFlush(batchAppId)
        try {
          let lastError = null
          for (const [key, { value, isDelete, base, rev }] of entries) {
            try {
              const fetchOpts = {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ key, value: isDelete ? null : value, delete: !!isDelete }),
                credentials: 'same-origin',
              }
              if (keepalive) fetchOpts.keepalive = true
              const res = await fetch(`${base}/api/apps/${encodeAppPath(batchAppId)}/state`, fetchOpts)
              if (!res.ok) {
                const errBody = await res.json().catch(() => null)
                throw new Error(errBody?.detail || errBody?.error || `Failed to persist state (HTTP ${res.status})`)
              }
              const currentAppMap = pendingStateWritesByApp.get(batchAppId)
              const currentEntry = currentAppMap?.get(key)
              if (currentEntry && currentEntry.rev === rev) {
                currentAppMap.delete(key)
                if (currentAppMap.size === 0) {
                  pendingStateWritesByApp.delete(batchAppId)
                }
              }
            } catch (err) {
              // Retain the failed/unacknowledged key in pendingStateWritesByApp
              // for retry and continue flushing the remaining keys in the batch.
              lastError = err
            }
          }
          if (lastError) {
            lastWriteErrorByApp.set(batchAppId, lastError?.message || 'Failed to persist state')
          } else {
            lastWriteErrorByApp.delete(batchAppId)
          }
        } finally {
          decInFlightFlush(batchAppId)
        }
      }
    } finally {
      for (const appId of trackedAppIds) {
        decInFlightFlush(appId)
      }
    }
  }

  const nextPromise = stateFlushPromise ? stateFlushPromise.then(run, run) : run()
  stateFlushPromise = nextPromise
  return nextPromise.finally(() => {
    if (stateFlushPromise === nextPromise) stateFlushPromise = null
  })
}

export function resetSavedStateQueue() {
  clearTimeout(statePersistTimer)
  statePersistTimer = null
  stateFlushPromise = null
  pendingStateWritesByApp.clear()
  localKeyRevByApp.clear()
  inFlightFlushCountByApp.clear()
  lastWriteErrorByApp.clear()
}
