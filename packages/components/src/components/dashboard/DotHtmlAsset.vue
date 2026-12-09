<template>
  <span ref="anchor" style="display: none" />
</template>

<script>
  import { scopeAppCss } from '@/utils/scopeAppCss'
  import { ensureAppFontsLoaded } from '@/utils/fontLoader'
  import { beginAppScriptOwner, endAppScriptOwner, disposeAppScriptListeners } from '@/utils/appDataSdk'
  import {
    beginAppInlineScript as _beginAppInlineScript,
    endAppInlineScript as _endAppInlineScript,
    isInjectingAppInlineScript as _isInjectingAppInlineScript,
  } from '@/utils/appScriptGate'
  import { APP_CONTEXT_KEY } from '@/composables/appContext'
  import { getApiBaseUrl } from '@/axiosInstance'
  import { resolveAssetUrlContext, rewriteCssAssetUrls, rewriteRelativeAssetUrl } from '@/utils/appAssetUrl'

  // Module-level queue ensures injected scripts execute in mount order
  // and that inline scripts wait for preceding external scripts to load.
  // document.createElement('script').async = false only orders externals;
  // inline scripts execute synchronously on insert, so without this queue
  // an inline initializer can run before its external library loads.
  let scriptChain = Promise.resolve()

  // Dedupe identical scripts that are still live in the DOM. Many libraries
  // (reveal.js, GSAP) install global singletons in their inline init code;
  // injecting the same script twice while a prior copy is still mounted
  // re-runs initialize() against the old instance and can trigger infinite
  // render loops (reveal.js: "too much recursion" in progress.js).
  //
  // Keyed by script content; each entry records the OWNING node id, so an
  // instance re-injecting its own edited script can tell "my prior copy"
  // (replace) from "another card's identical copy" (skip). The isConnected
  // liveness check frees keys when the owner's subtree unmounts (route
  // change), so the next tree re-runs its init — otherwise reveal slides
  // render stacked on top of each other.
  const injectedScripts = new Map()

  function _scriptKey(node) {
    // Attrs are part of the identity: two inline scripts can share a body and
    // differ only in attributes (id=, data-*, type=) — keying on text alone
    // skips the second as a "duplicate" and it never executes. Library
    // singletons (reveal.js et al.) keep deduping: identical init code across
    // cards carries identical (usually empty) attrs.
    return node.attrs?.src || `${JSON.stringify(node.attrs || {})}|${node.text || ''}`
  }

  // Set while an app inline <script> is mid-insert (it executes synchronously),
  // so the global window 'error' handler (errorTracking.js, wired in via
  // AppPreview) can attribute an uncaught throw to app content vs the host SPA.
  export function beginAppInlineScript(nodeId) {
    return _beginAppInlineScript(nodeId)
  }
  export function endAppInlineScript() {
    return _endAppInlineScript()
  }
  export function isInjectingAppInlineScript() {
    return _isInjectingAppInlineScript()
  }

  function _liveEntry(key) {
    const entry = injectedScripts.get(key)
    if (!entry) return null
    if (!entry.el.isConnected) {
      injectedScripts.delete(key)
      return null
    }
    return entry
  }

  // External stylesheet origins allowed through (e.g. reveal.css). Mirror of
  // ALLOWED_STYLE_ORIGINS in app/csp_allowlist.py and the nginx style-src — the
  // CSP is the real gate; this just stops us over-blocking a permitted CDN.
  // Their selectors are unscoped, but the host shell uses none of them.
  // Mirrors ALLOWED_STYLE_ORIGINS in app/csp_allowlist.py — keep in sync.
  const ALLOWED_EXTERNAL_STYLE_ORIGINS = [
    'https://cdn.jsdelivr.net',
    'https://unpkg.com',
    'https://cdnjs.cloudflare.com',
    'https://fonts.googleapis.com',
  ]

  function _isAllowedExternalStylesheet(href) {
    try {
      const u = new URL(href, window.location.href)
      return ALLOWED_EXTERNAL_STYLE_ORIGINS.includes(`${u.protocol}//${u.host}`)
    } catch {
      return false
    }
  }

  // WHATWG "JavaScript MIME type" list — a missing/empty `type` is also
  // classic JS. Only these run as a classic script sharing the document's
  // top-level lexical scope (and so are what need the block-scope wrapper
  // below): `type="module"` already gets its own per-script scope, and a
  // non-JS type (`application/json`, `text/template`, …) isn't executed at
  // all — wrapping either would corrupt it (module `import`/`export`
  // aren't valid inside a block; a JSON payload stops being valid JSON
  // once wrapped).
  //
  // Deliberately an exact-string allowlist, not MIME-parameter-stripping
  // ("essence") matching: verified against real Chromium AND Firefox
  // that neither actually executes a script whose `type` carries any parameter, e.g.
  // `text/javascript; charset=utf-8` — even a bare trailing `;` with no
  // parameter at all is enough to make both browsers treat the script as
  // not JavaScript and skip it entirely. So there's no real script for
  // such a type to wrap in the first place; matching this list exactly is
  // what real browsers actually do, not an approximation of it.
  const CLASSIC_JS_TYPES = new Set([
    '',
    'application/ecmascript',
    'application/javascript',
    'application/x-ecmascript',
    'application/x-javascript',
    'text/ecmascript',
    'text/javascript',
    'text/javascript1.0',
    'text/javascript1.1',
    'text/javascript1.2',
    'text/javascript1.3',
    'text/javascript1.4',
    'text/javascript1.5',
    'text/jscript',
    'text/livescript',
    'text/x-ecmascript',
    'text/x-javascript',
  ])

  function _isClassicScript(attrs) {
    return CLASSIC_JS_TYPES.has(
      String(attrs?.type || '')
        .trim()
        .toLowerCase()
    )
  }

  export default {
    name: 'DotHtmlAsset',
    // Provided by the surface that serves the build (AppPreview, AppPage,
    // EmbedAppPage) as a computed ref of `scriptGateFor(app)`; the Options API
    // unwraps it here. Absent on surfaces that never serve a verdict, so the
    // default runs scripts.
    inject: {
      appScriptGate: { default: null },
      appContext: { from: APP_CONTEXT_KEY, default: null },
    },
    props: {
      node: { type: Object, required: true },
    },
    data() {
      return { injectedEl: null, ownedKey: null, gen: 0 }
    },
    computed: {
      // Identity of what we inject — tag + ALL attrs + body. When the author
      // edits the body (CSS/JS/href) OR any attribute (media, rel, type,
      // data-dot-unscoped, …) this changes and the watcher reconciles. The node
      // keeps its structural id across the edit, so Vue patches this instance in
      // place rather than remounting — without the watcher the edit would never
      // reach the DOM (the original bug).
      assetUrlContext() {
        return resolveAssetUrlContext(this.appContext, getApiBaseUrl() ?? '')
      },
      assetSignature() {
        const ctx = this.assetUrlContext
        const ctxKey = ctx ? `${ctx.apiBase}|${ctx.appId}` : ''
        return `${ctxKey}|${this.node.tag}|${JSON.stringify(this.node.attrs || {})}|${this.node.text || ''}`
      },
    },
    watch: {
      assetSignature() {
        this._teardownInjected()
        this._mountAsset()
      },
    },
    mounted() {
      this._mountAsset()
    },
    beforeUnmount() {
      // Unblock the script chain if we're unmounting mid-load (the removed
      // element's load/error would never fire, stranding later injections).
      if (this._pendingResolve) this._pendingResolve()
      // Styles/links have no side effects — remove them. Scripts are left
      // in place: removing the tag doesn't tear down any global singleton
      // it installed, and the subtree removal that unmounts us also
      // disconnects the tag, so _liveEntry frees its key on the next check.
      const tag = this.node.tag
      if ((tag === 'style' || tag === 'link') && this.injectedEl) {
        this.injectedEl.remove()
      }
      // A script node deleted from the doc must not keep firing data
      // listeners; on whole-surface teardown this is redundant with
      // uninstallAppDataSdk, which clears every registration anyway.
      if (tag === 'script') disposeAppScriptListeners(this.node.id)
      this.injectedEl = null
    },
    methods: {
      _mountAsset() {
        const tag = this.node.tag
        if (!['script', 'style', 'link'].includes(tag)) return

        if (tag === 'style' || tag === 'link') {
          // External stylesheets can't be scoped (their CSS isn't ours to
          // rewrite) and would leak globally into the host shell — defeating
          // the author-CSS scoping guarantee. Block them; authors use Tailwind,
          // inline <style> (auto-scoped), or <theme font=>. Non-stylesheet
          // <link> (preconnect, icon, …) applies no styles and is harmless.
          if (
            tag === 'link' &&
            /stylesheet/i.test(this.node.attrs?.rel || '') &&
            !_isAllowedExternalStylesheet(this.node.attrs?.href || '')
          ) {
            console.warn(
              '[dot-html-asset] blocked external stylesheet <link> (cannot be scoped):',
              this.node.attrs?.href
            )
            return
          }
          this._inject()
          return
        }

        // A build the render check proved unresponsive keeps its styles and
        // runs none of its scripts: every viewer's tab would hang the same way
        // its author's did. The surface shows the notice.
        if (this.appScriptGate?.blocked) {
          console.warn('[dot-html-asset] script paused:', this.appScriptGate.message)
          return
        }

        // Skip re-inject only if an identical script owned by ANOTHER node
        // is still live. Our own edited script reaches here only after
        // _teardownInjected evicted the old key, so it always re-runs.
        const key = _scriptKey(this.node)
        const entry = _liveEntry(key)
        if (entry && entry.ownerId !== this.node.id) return

        // Guard rapid re-edits: a newer edit bumps `gen`, so a queued injection
        // that's been superseded bails instead of running stale code (and never
        // injects an orphan element that would leak in the dedupe Map).
        const gen = ++this.gen
        scriptChain = scriptChain.then(() => {
          if (gen !== this.gen) return
          return this._injectScriptAndWait(key)
        })
      },
      _teardownInjected() {
        // Unblock the script chain if a queued/loading script is awaiting load,
        // so removing it here doesn't strand later injections behind it.
        if (this._pendingResolve) this._pendingResolve()
        // The outgoing script's dot.onData/dot.data registrations die with it;
        // the replacement injection re-registers under the same node id.
        if (this.node.tag === 'script') disposeAppScriptListeners(this.node.id)
        if (this.ownedKey) {
          const entry = injectedScripts.get(this.ownedKey)
          if (entry && entry.el === this.injectedEl) injectedScripts.delete(this.ownedKey)
          this.ownedKey = null
        }
        if (this.injectedEl) {
          this.injectedEl.remove()
          this.injectedEl = null
        }
      },
      _buildElement() {
        const tag = this.node.tag
        const el = document.createElement(tag)
        const assetCtx = this.assetUrlContext
        for (const [k, v] of Object.entries(this.node.attrs || {})) {
          try {
            const val = (k === 'src' || k === 'href') && typeof v === 'string' ? rewriteRelativeAssetUrl(v, assetCtx) : v
            el.setAttribute(k, val)
          } catch {
            // Skip invalid attribute names rather than breaking the whole app.
          }
        }
        if (this.node.text && (tag === 'script' || tag === 'style')) {
          if (tag === 'style') {
            // Scope author <style> selectors to the app so they can't leak
            // into the host shell. Opt out per-block with <style data-dot-unscoped>.
            const cssWithAssets = rewriteCssAssetUrls(this.node.text, assetCtx)
            el.textContent = !('data-dot-unscoped' in (this.node.attrs || {}))
              ? scopeAppCss(cssWithAssets)
              : cssWithAssets
            ensureAppFontsLoaded(this.node.text)
          } else if (!el.src && _isClassicScript(this.node.attrs)) {
            // Give each inline classic script its own lexical scope by
            // wrapping it in a bare block. Classic <script> tags share ONE
            // top-level lexical-declarations record across the whole
            // document, so two cards independently declaring the same
            // top-level const/let (e.g. the report skill's `const esc = ...`
            // escaping helper) throw "redeclaration of const esc" at parse
            // time and kill both cards' scripts — this is what broke apps
            // after publish.
            //
            // A block statement — not a function wrapper — is deliberate:
            // const/let/class declared inside `{ ... }` are block-scoped and
            // so can't collide across cards, but `var` and (in sloppy mode)
            // function declarations still hoist past the block to the
            // script's top level and so still become `window.name`, exactly
            // as an unwrapped classic script would — an existing app whose
            // script intentionally exports a helper to a later <script> or
            // an inline event-handler attribute keeps working. `this` stays
            // `window` too, since a block has no `this` binding of its own.
            // Verified against real Chromium (see PR discussion).
            //
            // Caveat: a leading `'use strict'` inside the body is no longer
            // a directive prologue once nested in a block (those only apply
            // at Script/Function/Module top level), so it becomes an inert
            // string-literal statement instead of activating strict mode —
            // also verified. No shipped app content uses `'use strict'`
            // today (see app/skills/app/*.md), so this doesn't regress any
            // real script, but a future strict-mode author script would
            // silently run sloppy instead.
            el.textContent = `{\n${this.node.text}\n}`
          } else {
            // External <script src> (the browser ignores inline text once
            // src is set) or a non-classic type (`module`, `application/
            // json`, …): nothing here needs isolating, so preserve the text
            // verbatim rather than falling through with no textContent at
            // all — a module never gets a body to execute, and a JSON/data
            // block loses its payload for any `JSON.parse(script.textContent)`
            // consumer, if this branch is skipped.
            el.textContent = this.node.text
          }
        }
        return el
      },
      _inject() {
        const el = this._buildElement()
        const anchor = this.$refs.anchor
        if (anchor && anchor.parentNode) {
          anchor.parentNode.insertBefore(el, anchor)
          this.injectedEl = el
        }
      },
      _injectScriptAndWait(key) {
        return new Promise(resolve => {
          // Settle the chain at most once. Tracked on the instance so teardown
          // or unmount can unblock the queue if the element is removed mid-load
          // — otherwise a removed external <script> never fires load/error and
          // every later injection stays chained behind it until a reload.
          let settled = false
          const settle = () => {
            if (settled) return
            settled = true
            if (this._pendingResolve === settle) this._pendingResolve = null
            resolve()
          }
          this._pendingResolve = settle
          const anchor = this.$refs.anchor
          if (!anchor || !anchor.parentNode) {
            settle()
            return
          }
          const el = this._buildElement()
          const hasSrc = !!el.src
          if (hasSrc) {
            el.onload = settle
            el.onerror = () => {
              console.warn('[dot-html-asset] script failed to load:', el.src)
              settle()
            }
          }
          if (!hasSrc) {
            beginAppInlineScript(this.node.id)
            beginAppScriptOwner(this.node.id)
          }
          try {
            anchor.parentNode.insertBefore(el, anchor) // inline scripts run synchronously here
          } finally {
            if (!hasSrc) {
              endAppInlineScript()
              endAppScriptOwner()
            }
          }
          this.injectedEl = el
          if (key) {
            injectedScripts.set(key, { el, ownerId: this.node.id })
            this.ownedKey = key
          }
          if (!hasSrc) {
            // Inline scripts execute synchronously on insert.
            settle()
          }
        })
      },
    },
  }
</script>
