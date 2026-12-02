/**
 * The half of a computed annotation that every tag shares: which data it
 * reads, which series, how a resolved reading is spelled, and what its
 * `<title>` says it was over.
 *
 * The rules themselves are in `annotationData.js`, this only wires them to a
 * chart's provided `CHART_SCALES.data`, so a note, a reference line, a
 * highlight, a delta and a trend can never disagree about what `at="mean"`
 * meant.
 */
import { computed } from 'vue'
import {
  resolveAnchor,
  readingProvenance,
  sideReports,
  valueAtX,
  fillTemplate,
  templateKeys,
  readingText,
  xText,
} from './annotationData'

/**
 * `{ data, sided, opts, anchor, provenance, reports, resolveLabel }` for an
 * annotation.
 *
 * `want` is `point` (a note, a highlight) or `level` (a reference line).
 * `literalX` supplies the x the author wrote where there is no computed
 * anchor, so `{value}` in a label can still read what the series reported
 * there. `resolveLabel(template, { value })` resolves `{value}` and `{x}`, and says
 * `ok: false` when one of them has no reading, the caller then draws
 * nothing, because a chart must never print a number the rows do not support.
 */
export function useComputedAnchor(scales, props, { want = 'point', literalX = () => null } = {}) {
  const data = computed(() => scales?.value?.data ?? null)
  const onRight = computed(() => props.axis === 'right')
  // A reading on a combo's right axis is over the series measured against
  // that axis: the mean of a percent line is not the mean of the euro bars,
  // and a chart with one series per side needs no `of` to say which.
  const sided = computed(() => {
    const d = data.value
    if (!d || d.kind !== 'cartesian') return d
    const side = onRight.value ? 'right' : 'left'
    return { ...d, series: d.series.filter(s => (s.axis || 'left') === side) }
  })
  const opts = computed(() => (onRight.value ? data.value?.right : data.value?.left) ?? {})
  // Does the axis this annotation names carry a reading at all? One answer for
  // every tag, because a note, an outline and a reference that disagreed about
  // it would draw against an axis only some of them believe in.
  const reports = computed(() => sideReports(data.value, onRight.value ? 'right' : 'left'))
  const anchor = computed(() => (props.at ? resolveAnchor(sided.value, { at: props.at, of: props.of, want }) : null))
  const provenance = computed(() => {
    const a = anchor.value
    if (!a) return ''
    return readingProvenance(props.at, a.series, { data: data.value, value: a.value, opts: opts.value })
  })

  const resolveLabel = (template, { value } = {}) => {
    if (!template) return { text: '', ok: true }
    if (!templateKeys(template).length) return { text: String(template), ok: true }
    const x = anchor.value?.x ?? literalX()
    const v = value !== undefined ? value : (anchor.value?.value ?? valueAtX(sided.value, props.of, x))
    return fillTemplate(template, { value: readingText(v, opts.value), x: xText(x, data.value || {}) })
  }

  return { data, sided, opts, anchor, provenance, reports, resolveLabel }
}
