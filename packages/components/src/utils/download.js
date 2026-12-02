import { getActiveBroker } from '@/composables/useSandboxBroker'

// Revoked later, not at once: a browser may read the URL after click() returns.
const REVOKE_AFTER_MS = 40000

/**
 * Trigger a browser download of a Blob via a temporary anchor element.
 */
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS)
}

/**
 * The file name, without extension, for a chart titled `title`: its words in
 * any script, with markup and punctuation dropped. Every renderer's download
 * uses it, so one chart saves under one name wherever it is drawn.
 */
export function chartFileStem(title) {
  const stem = String(title || '')
    .normalize('NFC')
    // A line break is markup too ("Revenue<br>by region"): keep the words apart.
    // Only a tag is markup: "x < y and y > z" keeps the words between.
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    // An entity is the character it stands for, so "Caf&#233;" keeps its
    // letter; a named one ("A &amp; B") is punctuation and parts the words.
    .replace(/&(?:#(\d+)|#x([\da-f]+)|\w+);/gi, (_, decimal, hex) => {
      const point = decimal ? Number(decimal) : hex ? parseInt(hex, 16) : NaN
      return point <= 0x10ffff ? String.fromCodePoint(point) : ' '
    })
    .replace(/[^\p{L}\p{M}\p{N}\s_-]+/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
  // File systems cap a name at 255 bytes, and a CJK character takes three.
  let name = ''
  for (const char of stem) {
    if (new TextEncoder().encode(name + char).length > 200) break
    name += char
  }
  return name.trim() || 'Chart'
}

/**
 * Dot's page that downloads a chat's table with the reader's own session and says how it went
 * (views/DownloadPage.vue), for the download route `endpoint` ('/api/download_big_csv') and its
 * query `params`. The backend sends a browser that opened a download link the same way
 * (`_download_page` in app/routers/chat.py).
 */
function downloadPagePath(endpoint, params) {
  const query = new URLSearchParams({ endpoint: endpoint.split('/').pop() })
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') query.set(key, String(value))
  }
  return `/download?${query}`
}

/** Sign in, then land on the download page: a share link's or embed's viewer who is signed out. */
export function signInToDownloadPath(endpoint, params) {
  const query = new URLSearchParams({ return_to: downloadPagePath(endpoint, params) })
  if (params.org_id) query.set('org_id', params.org_id)
  return `/login?${query}`
}

/** The file name a `Content-Disposition` header gives, quoted, encoded or bare; '' when none. */
export function dispositionFileName(header) {
  const value = String(header || '')
  const encoded = value.match(/filename\*\s*=\s*utf-8''([^;]+)/i)
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1].trim())
    } catch {
      // A malformed escape: the plain name, if any, still names the file.
    }
  }
  const plain = value.match(/filename\s*=\s*(?:"([^"]*)"|([^;]*))/i)
  return (plain?.[1] ?? plain?.[2] ?? '').trim()
}

/**
 * The `detail` of an error answered to a `responseType: 'blob'` request, whose JSON body
 * arrives as a Blob; '' when there is none.
 */
export async function blobErrorDetail(error) {
  const data = error?.response?.data
  if (!(data instanceof Blob)) return ''
  try {
    const detail = JSON.parse(await data.text())?.detail
    return typeof detail === 'string' ? detail : ''
  } catch {
    return ''
  }
}

// A document that saves files through something else: Dot's MCP widget,
// through its host's ui/download-file. {canSave(), save(blob, name)}.
let hostSaver = null

/** Save this document's files through `saver` (setHostSaver(null) to stop). */
export function setHostSaver(saver) {
  hostSaver = saver
}

function saveHere(blob, filename) {
  try {
    downloadBlob(blob, filename)
    return true
  } catch {
    return false
  }
}

/**
 * Save a file on any surface; resolves false when it was refused.
 *
 * Share links, embeds and the MCP app view run the app in a frame sandboxed
 * without `allow-downloads`, where a download silently does nothing. There the
 * frame's broker hands the bytes to the host document, which saves them only
 * right after a click, only when they are a PNG, and up to 20 MB
 * (HOST_BROKER_SCRIPT, ui/src/mcp/appFrame.js). A CSV goes as text (downloadText).
 */
export async function saveFile(blob, filename) {
  if (hostSaver) return hostSaver.save(blob, filename)
  const broker = getActiveBroker()
  if (!broker) return saveHere(blob, filename)
  return (await broker.download(filename, await blob.arrayBuffer(), { type: blob.type })).ok
}

/** Whether this surface can save a file at all: an MCP host may offer no way to. */
export function canSaveFiles() {
  return hostSaver ? hostSaver.canSave() : true
}

/** Save text as a file on any surface; resolves false when it was refused. A
 *  framed app's host saves CSV only, taken as text (saveFile). */
export async function downloadText(text, filename, { type = 'text/csv;charset=utf-8' } = {}) {
  if (hostSaver) return hostSaver.save(new Blob([text], { type }), filename)
  const broker = getActiveBroker()
  if (broker) return (await broker.download(filename, text, { type })).ok
  return saveHere(new Blob([text], { type }), filename)
}
