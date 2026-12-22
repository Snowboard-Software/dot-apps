import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { h, nextTick } from 'vue'
import { PopoverRoot } from 'reka-ui'

const resizer = vi.hoisted(() => ({ construct: vi.fn() }))
vi.mock('@validide/resizable-table-columns', async importOriginal => ({
  ...(await importOriginal()),
  ResizableTableColumns: class {
    constructor(table) {
      resizer.construct(this)
      this.tableHeaders = [...table.querySelectorAll('th')]
      this.updateWidth = vi.fn()
    }
    constrainWidth(_el, width) {
      return width
    }
    dispose() {}
  },
}))

import { configureDotAppsHost, resetDotAppsHost } from '@/host'
import { formatRelWhen, localZoneName } from '@/utils/formatters'
import { scrollEdges, scrollFade } from '@/directives/scrollFade'
import { hideTooltip, vTooltip } from '@/directives/tooltip'
import BaseTable from '@/components/table/BaseTable.vue'
import TableEmptyState from '@/components/table/TableEmptyState.vue'
import TableSkeleton from '@/components/table/TableSkeleton.vue'
import Popover from '@/components/ui/popover/Popover.vue'
import PopoverMenuItem from '@/components/ui/popover/PopoverMenuItem.vue'

let wrapper
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  hideTooltip()
  resetDotAppsHost()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('date helpers', () => {
  it('says how far off a moment is, on either side of now', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-10T12:00:00Z'))
    const from = ms => formatRelWhen(new Date(Date.now() + ms))
    const [minute, hour, day] = [60_000, 3_600_000, 86_400_000]
    expect(from(30_000)).toBe('in a moment')
    expect(from(5 * minute)).toBe('in 5m')
    expect(from(2 * hour)).toBe('in 2h')
    expect(from(6 * day)).toBe('in 6d')
    expect(from(-3 * day)).toBe('3d ago')
    expect(from(45 * day)).toMatch(/^2026-04-24/)
    expect(formatRelWhen(null)).toBe('')
    expect(formatRelWhen('not a date')).toBe('')
  })

  it("names the viewer's zone, and says local when the browser cannot", () => {
    expect(localZoneName()).toBeTruthy()
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(() => {
      throw new RangeError('no zone')
    })
    expect(localZoneName()).toBe('local')
  })
})

describe('TableSkeleton', () => {
  it('keeps its plain rows unless dense', () => {
    wrapper = mount(TableSkeleton, { props: { rows: 2, columns: 3 } })
    expect(wrapper.findAll('td')).toHaveLength(6)
    expect(wrapper.get('td').classes()).toEqual(['px-6', 'py-4'])
    expect(wrapper.get('tbody').classes()).not.toContain('motion-wait-in')
  })

  it('draws dense rows from the columns it is given', () => {
    const columns = [{}, { class: 'hidden sm:table-cell', width: '30%' }, { align: 'right', bar: false }]
    wrapper = mount(TableSkeleton, { props: { rows: 1, columns, dense: true } })
    const cells = wrapper.findAll('td')
    expect(cells).toHaveLength(3)
    expect(wrapper.get('tbody').classes()).toContain('motion-wait-in')
    expect(cells[1].classes()).toContain('hidden')
    expect(cells[1].html()).toContain('width: 30%')
    expect(cells[2].get('div').element.children).toHaveLength(0)
  })
})

describe('TableEmptyState', () => {
  const props = { colspan: 4, title: 'No reports yet', description: 'Add one.', icon: 'lucide:info' }

  it('draws its own block without a host', () => {
    wrapper = mount(TableEmptyState, { props, slots: { default: '<button>Add</button>' } })
    expect(wrapper.get('td').attributes('colspan')).toBe('4')
    expect(wrapper.text()).toContain('No reports yet')
    expect(wrapper.text()).toContain('Add one.')
    expect(wrapper.get('button').text()).toBe('Add')
  })

  it("draws the host's empty state in the same row", () => {
    configureDotAppsHost({
      EmptyState: {
        props: ['title', 'description', 'icon'],
        template: '<section>{{ title }} | {{ description }} | {{ icon }}<slot /></section>',
      },
    })
    wrapper = mount(TableEmptyState, { props, slots: { default: '<button>Add</button>' } })
    expect(wrapper.get('td section').text()).toContain('No reports yet | Add one. | lucide:info')
    expect(wrapper.get('td section button').text()).toBe('Add')
    expect(wrapper.findAll('p')).toHaveLength(0)
  })
})

describe('Popover', () => {
  it('is modal only when asked', () => {
    wrapper = mount(Popover)
    expect(wrapper.findComponent(PopoverRoot).props('modal')).toBe(false)
    wrapper.unmount()
    wrapper = mount(Popover, { props: { modal: true } })
    expect(wrapper.findComponent(PopoverRoot).props('modal')).toBe(true)
  })

  it('does not choose a disabled menu line', async () => {
    const choose = vi.fn()
    wrapper = mount(PopoverMenuItem, { attrs: { disabled: true, onClick: choose }, slots: { default: 'Delete' } })
    await wrapper.trigger('click')
    expect(choose).not.toHaveBeenCalled()
  })
})

describe('v-scroll-fade.y', () => {
  const list = (el, scrollTop, scrollHeight = 600) => {
    for (const [name, value] of Object.entries({ scrollTop, scrollHeight, clientHeight: 400 }))
      Object.defineProperty(el, name, { value, configurable: true })
    return el
  }

  it('names the top and bottom edges that hide rows', () => {
    const el = document.createElement('div')
    expect(scrollEdges(list(el, 0), { y: true }).sides).toBe('bottom')
    expect(scrollEdges(list(el, 100), { y: true }).sides).toBe('top bottom')
    expect(scrollEdges(list(el, 200), { y: true }).sides).toBe('top')
    expect(scrollEdges(list(el, 0, 400), { y: true }).sides).toBe('')
  })

  it('marks the list as it scrolls and watches its rows', async () => {
    let observer
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(report) {
          this.report = report
          this.observed = new Set()
          observer = this
        }
        observe(el) {
          this.observed.add(el)
        }
        disconnect() {
          this.observed.clear()
        }
      }
    )
    wrapper = mount(
      { template: '<ul v-scroll-fade.y><li>One</li><li>Two</li></ul>' },
      { global: { directives: { 'scroll-fade': scrollFade } } }
    )
    const el = wrapper.element
    expect(observer.observed.size).toBe(3)
    list(el, 0)
    observer.report()
    expect(el.getAttribute('data-scroll-fade')).toBe('bottom')
    list(el, 200)
    el.dispatchEvent(new Event('scroll'))
    expect(el.getAttribute('data-scroll-fade')).toBe('top')
  })
})

describe('v-tooltip', () => {
  const pointer = (el, type) => el.dispatchEvent(new PointerEvent(type, { pointerType: 'mouse' }))
  const shown = () => Boolean(document.querySelector('[role="tooltip"]'))
  const wait = async () => {
    vi.advanceTimersByTime(600)
    await nextTick()
  }
  const render = () => {
    wrapper = mount(
      { template: `<button v-tooltip="'Environment'">Production</button>` },
      { attachTo: document.body, global: { directives: { tooltip: vTooltip } } }
    )
    return wrapper.element
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.advanceTimersByTime(1000)
  })

  it('waits for a move when its trigger appears under a still pointer', async () => {
    pointer(document, 'pointermove')
    vi.advanceTimersByTime(5)
    const trigger = render()
    pointer(trigger, 'pointerenter')
    await wait()
    expect(shown()).toBe(false)
    pointer(trigger, 'pointermove')
    await wait()
    expect(shown()).toBe(true)
  })

  it('shows as before for a pointer that moved onto it', async () => {
    const trigger = render()
    vi.advanceTimersByTime(5)
    pointer(document, 'pointermove')
    pointer(trigger, 'pointerenter')
    await wait()
    expect(shown()).toBe(true)
  })
})

describe('BaseTable', () => {
  async function open(touch) {
    vi.useFakeTimers()
    resizer.construct.mockClear()
    vi.stubGlobal('matchMedia', query => ({ matches: touch && query === '(hover: none)' }))
    window.matchMedia = globalThis.matchMedia
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(900)
    wrapper = mount(BaseTable, {
      attachTo: document.body,
      slots: {
        default: () => [
          h(
            'thead',
            h('tr', [
              h('th', { 'data-rtc-resizable': 'name' }, 'Name'),
              h('th', { 'data-rtc-resizable': 'owner', style: 'display: none' }, 'Owner'),
            ])
          ),
          h('tbody', h('tr', [h('td', 'Payments'), h('td', 'Ana')])),
        ],
      },
    })
    await vi.advanceTimersByTimeAsync(200)
  }

  it('resizes columns with a pointer that hovers', async () => {
    await open(false)
    expect(resizer.construct).toHaveBeenCalled()
  })

  it('gives no width to a column the layout hides', async () => {
    await open(false)
    const columns = resizer.construct.mock.calls[0][0]
    columns.updateWidth.mockClear()
    columns.setHeaderWidths()
    expect(columns.updateWidth.mock.calls.map(([el]) => el.textContent)).toEqual(['Name'])
  })

  it("leaves a touch screen the browser's own table layout", async () => {
    await open(true)
    expect(resizer.construct).not.toHaveBeenCalled()
  })
})
