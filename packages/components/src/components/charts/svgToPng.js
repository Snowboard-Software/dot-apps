// The presentation properties a themed SVG takes from CSS. The clone that gets
// rasterised has no stylesheet, so each is written back with its computed value.
const STYLE_PROPS = [
  'fill',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  // A halo is a stroke painted under its text's glyphs: without its order
  // the image paints it over them.
  'paint-order',
  'opacity',
  'font-family',
  'font-size',
  'font-weight',
  'font-variant-numeric',
  'letter-spacing',
  'text-anchor',
  'dominant-baseline',
  'stop-color',
  'stop-opacity',
  'visibility',
  'overflow',
]

function inlineComputedStyles(source, target) {
  const sourceNodes = [source, ...source.querySelectorAll('*')]
  const targetNodes = [target, ...target.querySelectorAll('*')]
  sourceNodes.forEach((node, i) => {
    const computed = getComputedStyle(node)
    for (const prop of STYLE_PROPS) {
      const value = computed.getPropertyValue(prop)
      if (value) {
        targetNodes[i].setAttribute(prop, value)
        // Existing inline declarations outrank presentation attributes. Replace
        // their theme tokens too, so the detached image keeps the live colors.
        targetNodes[i].style.setProperty(prop, value)
      }
    }
  })
}

// A Vue template keeps its comments in development builds, and XML forbids
// `--` inside a comment: one note mentioning a `--token` would make the
// serialised SVG unparseable and every download fail. The export carries no
// comments at all.
function stripComments(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT)
  const comments = []
  while (walker.nextNode()) comments.push(walker.currentNode)
  for (const node of comments) node.parentNode?.removeChild(node)
}

/** The first painted background behind `el`, so the PNG sits on the card's ground. */
export function resolveBackground(el) {
  let node = el
  while (node) {
    const bg = getComputedStyle(node).backgroundColor
    if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') return bg
    node = node.parentElement
  }
  return '#ffffff'
}

/** A live SVG as standalone XML: styles inlined, comments stripped, sized to `width` × `height`. */
export function serializeSvg(svgEl, { width, height }) {
  const clone = svgEl.cloneNode(true)
  inlineComputedStyles(svgEl, clone)
  stripComments(clone)
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  clone.setAttribute('width', String(width))
  clone.setAttribute('height', String(height))
  return new XMLSerializer().serializeToString(clone)
}

/** Rasterise a styled composition as a PNG blob at `scale`x, within the canvas allocation limit. */
export async function svgXmlToPngBlob(xml, { width, height, scale = 2, background = '#ffffff' }) {
  scale = Math.min(scale, Math.sqrt(16e6 / (width * height)))
  const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }))
  try {
    const image = await new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('SVG could not be rasterised'))
      img.src = url
    })
    const canvas = document.createElement('canvas')
    canvas.width = width * scale
    canvas.height = height * scale
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = background
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.scale(scale, scale)
    ctx.drawImage(image, 0, 0)
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('canvas.toBlob returned nothing')
    return blob
  } finally {
    URL.revokeObjectURL(url)
  }
}
