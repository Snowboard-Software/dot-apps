import { isStaticBundleMode } from './staticBundle'

export function encodeAppPath(id) {
  return String(id || '')
    .split('/')
    .map(encodeURIComponent)
    .join('/')
}

function encodeAssetRelPath(relPath) {
  return String(relPath || '')
    .split('/')
    .map(seg => {
      try {
        return encodeURIComponent(decodeURIComponent(seg))
      } catch {
        return encodeURIComponent(seg)
      }
    })
    .join('/')
}

/**
 * Resolve asset-rewriting context from injected `appContext` (and fallback API base / static mode).
 * Returns null when rendering in static bundle mode or when no appId is active.
 */
export function resolveAssetUrlContext(appContext, fallbackApiBase = '') {
  const staticMode =
    appContext?.staticMode != null ? Boolean(appContext.staticMode) : isStaticBundleMode()
  if (staticMode) return null
  const appId = appContext?.appId || appContext?.activeAppId || null
  if (!appId) return null
  const rawBase = appContext?.apiBase ?? appContext?.baseUrl ?? fallbackApiBase ?? ''
  const apiBase = String(rawBase).replace(/\/+$/, '')
  return { appId: String(appId), apiBase, staticMode: false }
}

/**
 * Rewrite relative `assets/...` or `./assets/...` URLs to
 * `${apiBase}/api/apps/${encodeAppPath(appId)}/assets/${relAssetPath}` when rendering a live app.
 * Preserves absolute URLs (`http://`, `https://`, `data:`, `/...`, etc.) and skips static mode.
 */
export function rewriteRelativeAssetUrl(rawUrl, ctx) {
  if (!ctx || ctx.staticMode || !ctx.appId || typeof rawUrl !== 'string') return rawUrl
  const trimmed = rawUrl.trim()
  if (!trimmed) return rawUrl
  const match = trimmed.match(/^(?:\.\/)?assets\/([^?#]+)([?#].*)?$/)
  if (!match || !match[1]) return rawUrl
  const relPath = match[1]
  const suffix = match[2] || ''
  const base = String(ctx.apiBase || '').replace(/\/+$/, '')
  return `${base}/api/apps/${encodeAppPath(ctx.appId)}/assets/${encodeAssetRelPath(relPath)}${suffix}`
}

const CSS_URL_RE = /url\(\s*(?:(['"])([^'"]+)\1|([^)'"\s]+))\s*\)/gi

/**
 * Rewrite CSS `url("assets/...")`, `url('assets/...')`, and `url(assets/...)` references
 * inside inline `style` attributes or `<style>` blocks.
 */
export function rewriteCssAssetUrls(cssText, ctx) {
  if (!ctx || ctx.staticMode || !ctx.appId || typeof cssText !== 'string' || !/url\s*\(/i.test(cssText)) {
    return cssText
  }
  return cssText.replace(CSS_URL_RE, (full, quote, quotedUrl, bareUrl) => {
    const candidate = quotedUrl ?? bareUrl
    const rewritten = rewriteRelativeAssetUrl(candidate, ctx)
    if (rewritten === candidate) return full
    if (quote) return `url(${quote}${rewritten}${quote})`
    return /[\s()'"]/.test(rewritten) ? `url("${rewritten}")` : `url(${rewritten})`
  })
}

/**
 * Rewrite relative `assets/...` candidates inside an HTML `srcset` attribute.
 */
export function rewriteSrcsetAssetUrls(srcset, ctx) {
  if (
    !ctx ||
    ctx.staticMode ||
    !ctx.appId ||
    typeof srcset !== 'string' ||
    !/(?:^|[,\s])(?:\.\/)?assets\//.test(srcset)
  ) {
    return srcset
  }
  return srcset.replace(/(^|,)\s*((?:\.\/)?assets\/[^\s,]+)(\s+[^,]*)?/g, (full, sep, urlPart, descriptor = '') => {
    const rewritten = rewriteRelativeAssetUrl(urlPart, ctx)
    if (rewritten === urlPart) return full
    return `${sep}${sep ? ' ' : ''}${rewritten}${descriptor}`
  })
}

/**
 * Rewrite asset-bearing HTML attributes (`src`, `href`, `xlink:href`, `poster`, `srcset`, `style`)
 * on a cloned attrs object in place and return it.
 */
export function rewriteElementAssetAttrs(attrs, ctx) {
  if (!attrs || !ctx || ctx.staticMode || !ctx.appId) return attrs
  if (typeof attrs.src === 'string') {
    attrs.src = rewriteRelativeAssetUrl(attrs.src, ctx)
  }
  if (typeof attrs.href === 'string') {
    attrs.href = rewriteRelativeAssetUrl(attrs.href, ctx)
  }
  if (typeof attrs['xlink:href'] === 'string') {
    attrs['xlink:href'] = rewriteRelativeAssetUrl(attrs['xlink:href'], ctx)
  }
  if (typeof attrs.poster === 'string') {
    attrs.poster = rewriteRelativeAssetUrl(attrs.poster, ctx)
  }
  if (typeof attrs.srcset === 'string') {
    attrs.srcset = rewriteSrcsetAssetUrls(attrs.srcset, ctx)
  }
  if (typeof attrs.style === 'string') {
    attrs.style = rewriteCssAssetUrls(attrs.style, ctx)
  }
  return attrs
}
