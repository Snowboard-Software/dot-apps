import { inject, onBeforeUnmount, unref } from 'vue'
import { figureSvg } from './figureExport'
import { downloadComposition } from './exportComposition'
import { SAVED_FIGURE } from './savedFigureContext'

export const CHART_EXPORT = Symbol('chart composition exporter')

/** The viewer's download and the server's vector export use the same composition. */
export function useFigureExport(root, options, { register = true } = {}) {
  const target = inject(CHART_EXPORT, null)
  const saved = inject(SAVED_FIGURE, null)
  const svg = () => {
    const current = options()
    const figure = unref(saved)
    return figureSvg(unref(root), {
      ...current,
      name: figure?.title ?? current.name,
      subtitle: figure?.subtitle || '',
      captions: [...new Set([...(current.captions || []), ...(figure?.captions || [])])],
    })
  }
  if (target && register) {
    target.value = svg
    onBeforeUnmount(() => {
      if (target.value === svg) target.value = null
    })
  }
  return { svg, download: () => downloadComposition(svg(), options().name) }
}
