// v-scroll-fade fades a sideways scroller out at an edge that hides content, so a cut column reads
// as more to scroll to and a figure cut at the frame, "$21" of "$21.97", never reads as a whole
// number. Every table that scrolls sideways takes it, on the element that scrolls:
//
//   <div v-scroll-fade class="table-wrapper"><table>…</table></div>
//
// v-scroll-fade.tables goes on an element that renders HTML from a string (an answer's markdown),
// where a table has no template of its own to carry a directive. It fades every scroller a
// markdown table was wrapped in (.table-scroll-wrapper), again each time the HTML is rendered.
//
// v-scroll-fade.y goes on a list that scrolls up and down (a sidebar, a menu): it fades the
// top or bottom edge that hides rows, so a list cut at its end reads as more to scroll to.
//
// The directive only measures. It marks a scroller data-scroll-fade="left", "right" or
// "left right" and gives it the room its scrollbars take; the mask is the [data-scroll-fade] rule
// in index.css. An attribute rather than a class, because Vue rewrites `class` whenever a bound
// class changes. A scroller that hides nothing carries neither and looks as it does without this.
const MARK = 'data-scroll-fade'
const RENDERED_TABLES = '.table-scroll-wrapper'

// What each scroller last measured as, so an update can put it back without measuring again.
const measured = new WeakMap()

/**
 * The edges of a scroller that hide content ("left", "right", "left right" or ""), and the room
 * its scrollbars take: 0 for an overlay bar, which the fade may cover. The fade is drawn from the
 * scroller's outer edges, so a bar at the side counts together with the border it sits inside.
 */
export function scrollEdges(el, { y = false } = {}) {
  if (y) {
    const hidden = el.scrollHeight - el.clientHeight
    const sides = [el.scrollTop > 1 && 'top', hidden - el.scrollTop > 1 && 'bottom'].filter(Boolean).join(' ')
    return { sides, bars: {} }
  }
  const style = getComputedStyle(el)
  const border = side => parseFloat(style[`border${side}Width`]) || 0
  // Right-to-left content starts at its right edge and scrolls to negative offsets, and its
  // vertical scrollbar sits on the left.
  const rtl = style.direction === 'rtl'
  const hidden = el.scrollWidth - el.clientWidth
  const hiddenLeft = rtl ? hidden + el.scrollLeft : el.scrollLeft
  const barSide = Math.max(0, Math.round(el.offsetWidth - el.clientWidth - border('Left') - border('Right')))
  return {
    sides: [hiddenLeft > 1 && 'left', hidden - hiddenLeft > 1 && 'right'].filter(Boolean).join(' '),
    bars: {
      left: rtl && barSide ? barSide + border('Left') : 0,
      right: !rtl && barSide ? barSide + border('Right') : 0,
      bottom: Math.max(0, Math.round(el.offsetHeight - el.clientHeight - border('Top') - border('Bottom'))),
    },
  }
}

function apply(el, { sides, bars }) {
  if (!sides) el.removeAttribute(MARK)
  else if (el.getAttribute(MARK) !== sides) el.setAttribute(MARK, sides)
  // While the fade shows, every bar is written, a missing one as 0px, so none keeps an old size.
  for (const [side, room] of Object.entries(bars)) {
    const property = `--scroll-fade-bar-${side}`
    const size = sides ? `${room}px` : ''
    if (el.style.getPropertyValue(property) !== size) el.style.setProperty(property, size)
  }
}

function measure(el, y) {
  const edges = scrollEdges(el, { y })
  measured.set(el, edges)
  apply(el, edges)
}

function watch(host, { tables = false, y = false } = {}) {
  const scrollers = () => (tables ? [...host.querySelectorAll(RENDERED_TABLES)] : [host])
  // A size arrives after layout and before paint, once for each element newly observed and then
  // whenever it changes, so a scroller is measured as it appears without forcing a layout.
  const sizes = new ResizeObserver(() => scrollers().forEach(el => measure(el, y)))
  let observed = []
  const observe = () => {
    // A scroller and the tables in it: the table is what outgrows the frame, and it is not always
    // the scroller's own child (BaseTable's column resizing wraps it in a div that keeps its width).
    // A list that scrolls up and down grows with what is in it: its children are watched.
    const next = scrollers().flatMap(el => [el, ...(y ? el.children : el.querySelectorAll('table'))])
    if (next.length === observed.length && next.every((el, index) => el === observed[index])) return
    observed = next
    sizes.disconnect()
    for (const el of next) sizes.observe(el)
  }
  // A scroll does not bubble: capturing is how a container hears the scrollers rendered inside it.
  const onScroll = event => {
    if (!tables || event.target.matches(RENDERED_TABLES)) measure(event.target, y)
  }
  host.addEventListener('scroll', onScroll, { capture: tables, passive: true })
  // Rendered HTML is replaced anywhere under its container. A scroller's own table comes and goes
  // as its child or with the div around it; watching deeper would report every row a long table draws.
  const content = new MutationObserver(observe)
  content.observe(host, { childList: true, subtree: tables })
  observe()
  return () => {
    host.removeEventListener('scroll', onScroll, { capture: tables })
    content.disconnect()
    sizes.disconnect()
  }
}

export const scrollFade = {
  mounted(el, { modifiers }) {
    el._scrollFadeStop = watch(el, { tables: modifiers.tables, y: modifiers.y })
  },
  // Vue clears a whole inline style it no longer binds, the bar sizes with it.
  updated(el) {
    const edges = measured.get(el)
    if (edges) apply(el, edges)
  },
  unmounted(el) {
    el._scrollFadeStop()
  },
}
