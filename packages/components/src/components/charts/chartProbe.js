/** Compact viewer context for verification. The real callback contract is unchanged. */
import { computed, inject } from 'vue'
import { APP_CONTEXT_KEY } from '@/composables/appContext'

// Only the platform's headless verification surface needs probe geometry and
// provenance. Ordinary dashboards must not scan their source rows for it.
export function useChartProbe() {
  const context = inject(APP_CONTEXT_KEY, null)
  return computed(() => context?.verifyNativeInteractions === true)
}

const text = value => (typeof value === 'string' ? value.slice(0, 240) : value)
const list = values => (Array.isArray(values) ? values.slice(0, 4).map(text) : [])

export function probeSelection(selection) {
  if (!selection) return null
  // `measure` is a KPI tile's whole reading: the tile, not a mark on it.
  const { category, series, facet, cell, hierarchy, measure, quality, dataset } = selection
  // Keep complete typed identity separate from bounded display excerpts. The
  // renderer hashes this before returning observations to the authoring agent.
  const identity = JSON.stringify([
    category
      ? [
          category.column,
          category.rawValues || [],
          category.timeRange ? [category.timeRange.start, category.timeRange.end, category.timeRange.grain] : null,
        ]
      : null,
    series ? [series.column, series.selectedKey, series.rawValues || []] : null,
    facet ? [facet.column, facet.value] : null,
    cell
      ? [
          cell.x?.column,
          cell.x?.rawValues || [],
          cell.y?.column,
          cell.y?.rawValues || [],
          cell.measureColumn,
          cell.wide,
        ]
      : null,
    hierarchy ? hierarchy.map(part => [part.column, part.value]) : null,
    ...(measure ? [['kpi', selection.chartId, measure.column]] : []),
  ])
  return {
    identity: new TextEncoder().encode(identity).length <= 32000 ? identity : null,
    ...(measure ? { measure: { column: text(measure.column) } } : {}),
    category: category
      ? {
          column: text(category.column),
          rawValues: list(category.rawValues),
          ...(category.timeRange
            ? {
                timeRange: {
                  start: category.timeRange.start,
                  end: category.timeRange.end,
                  grain: category.timeRange.grain,
                },
              }
            : {}),
        }
      : null,
    ...(series
      ? { series: { column: text(series.column), key: text(series.selectedKey), rawValues: list(series.rawValues) } }
      : {}),
    ...(facet ? { facet: { column: text(facet.column), value: text(facet.value) } } : {}),
    ...(cell
      ? {
          cell: {
            x: { column: text(cell.x?.column), rawValues: list(cell.x?.rawValues) },
            y: { column: text(cell.y?.column), rawValues: list(cell.y?.rawValues) },
            measureColumn: text(cell.measureColumn),
            wide: cell.wide,
          },
        }
      : {}),
    ...(hierarchy
      ? { hierarchy: hierarchy.slice(0, 16).map(part => ({ column: text(part.column), value: text(part.value) })) }
      : {}),
    // A KPI is selected whole, with no source rows matched.
    ...(selection.rowIndices ? { matchingRows: selection.rowIndices.length } : {}),
    ...(dataset ? { sourceRows: dataset.loadedRowCount, completeness: dataset.completeness } : {}),
    ...(quality
      ? {
          quality: {
            missing: quality.missing,
            partial: quality.partial,
            ambiguous: quality.ambiguous,
            duplicates: quality.duplicates?.length || 0,
            reasons: list(quality.reasons),
          },
        }
      : {}),
    truncated:
      (category?.rawValues?.length || 0) > 4 ||
      (series?.rawValues?.length || 0) > 4 ||
      (cell?.x?.rawValues?.length || 0) > 4 ||
      (cell?.y?.rawValues?.length || 0) > 4 ||
      (hierarchy?.length || 0) > 16 ||
      [
        category?.column,
        series?.column,
        series?.selectedKey,
        facet?.column,
        facet?.value,
        cell?.x?.column,
        cell?.y?.column,
        cell?.measureColumn,
        ...(category?.rawValues || []),
        ...(series?.rawValues || []),
        ...(cell?.x?.rawValues || []),
        ...(cell?.y?.rawValues || []),
        ...(hierarchy || []).map(part => part.value),
        ...(hierarchy || []).map(part => part.column),
      ].some(value => typeof value === 'string' && value.length > 240),
  }
}

/** `extra` names a target that is no chart mark: `{kind: 'kpi', hoverable: false}`
 *  lists a KPI tile as `kpi:<card>` with select alone. */
export function probeData(points, selectable, total, extra = {}) {
  const kept = []
  let bytes = 0
  for (const point of points.slice(0, 60)) {
    const next = { ...point, label: String(point.label).slice(0, 240) }
    const size = new TextEncoder().encode(JSON.stringify(next)).length
    if (bytes + size > 32000) break
    kept.push(next)
    bytes += size
  }
  return JSON.stringify({ points: kept, selectable, truncated: total > kept.length, total, ...extra })
}
