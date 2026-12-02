import { measureText, wrapText } from './textMeasure'
import { savedNumberLabel } from '@/utils/nativeAnswerAxes'

/** Complete source key text, measured once for live SVG and export. */
export function colorRulerLayout(ruler, width, typography) {
  if (!ruler?.legend || !width) return null
  const inset = 8,
    available = width - inset * 2
  const title = ruler.title
    ? String(ruler.title)
        .split('\n')
        .flatMap(line => wrapText(line, available, typography.font.axisTitle))
    : []
  const lineHeight = Math.ceil(typography.size.tick * 1.5)
  const barY = title.length * lineHeight + 4,
    barHeight = 8
  const labels = (
    ruler.ticks || [
      { value: ruler.min, text: savedNumberLabel(ruler.min, ruler.number, () => String(ruler.min)) },
      { value: ruler.max, text: savedNumberLabel(ruler.max, ruler.number, () => String(ruler.max)) },
    ]
  )
    .filter(tick => tick.value >= ruler.min && tick.value <= ruler.max)
    .map(tick => {
      const fraction = (tick.value - ruler.min) / (ruler.max - ruler.min)
      const anchor = fraction === 0 ? 'start' : fraction === 1 ? 'end' : 'middle'
      const x = inset + fraction * available,
        measured = measureText(tick.text, typography.font.tick)
      const left = x - (anchor === 'end' ? measured : anchor === 'middle' ? measured / 2 : 0)
      return { ...tick, x, anchor, left, right: left + measured }
    })
    .sort((a, b) => a.x - b.x)
  const fits =
    available >= 80 &&
    title.length <= 4 &&
    labels.every(
      (label, index) => label.left >= 0 && label.right <= width && (!index || label.left >= labels[index - 1].right + 8)
    )
  return {
    width,
    height: barY + barHeight + lineHeight + 12,
    title,
    fontSize: typography.size.tick,
    lineHeight,
    barX: inset,
    barY,
    barWidth: Math.max(0, available),
    barHeight,
    labelY: barY + barHeight + lineHeight,
    labels,
    fits,
  }
}
