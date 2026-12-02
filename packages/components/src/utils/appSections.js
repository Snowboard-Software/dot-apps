/**
 * A section filter's value lives in the app-wide bag under the qualified key
 * `"{section}.{name}"`; the section's subtree and its SQL know only the bare name.
 * These helpers convert between the two views.
 */

/**
 * The params visible inside `sectionId`, by bare name: file-level plus the section's
 * own (shadowing); other sections' excluded. Null when the section owns no filters.
 */
export function sectionScope(appParams, sectionId) {
  if (!sectionId || !appParams) return null
  const owned = Object.entries(appParams).filter(([, p]) => p?.section === sectionId)
  if (owned.length === 0) return null

  const params = {}
  // Every section's qualified key is hidden from the subtree; the section's own
  // reappear under their bare names below.
  const qualified = new Set()
  for (const [key, p] of Object.entries(appParams)) {
    if (p?.section) qualified.add(key)
    else params[key] = p
  }
  const bareToKey = {}
  for (const [key, p] of owned) {
    params[p.name] = p
    bareToKey[p.name] = key
  }
  return { params, bareToKey, qualified }
}

/** Project the app-wide value bag into the section's bare-named view. */
export function scopeParamValues(paramValues, scope) {
  const values = {}
  for (const [key, value] of Object.entries(paramValues || {})) {
    if (!scope.qualified.has(key)) values[key] = value
  }
  for (const [bare, key] of Object.entries(scope.bareToKey)) {
    values[bare] = paramValues?.[key] ?? null
  }
  return values
}

/** Fold a section's bare-named values back into the app-wide bag. */
export function unscopeParamValues(paramValues, scope, next) {
  const merged = { ...(paramValues || {}) }
  for (const [name, value] of Object.entries(next || {})) {
    const qualified = scope.bareToKey[name]
    if (qualified) merged[qualified] = value
    else merged[name] = value
  }
  return merged
}
