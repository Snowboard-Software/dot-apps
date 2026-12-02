import { resolveName } from '@/components/charts/heatmapLayout'

// The SDK supplies data access; this contract keeps authored content within
// native components and snapshots the selected filters before an async read.
export function createChartDetails({ render, preview, readContext, reportError }) {
  function validate(content) {
    if (!content || typeof content !== 'object' || Array.isArray(content))
      throw new TypeError('dot.tooltip render must return content')
    if (
      content.chart &&
      (!Array.isArray(content.chart.rows) ||
        !['bar', 'bar-h', 'stacked-bar', 'stacked-bar-100', 'line', 'area', 'combo'].includes(content.chart.type))
    )
      throw new TypeError(
        'dot.tooltip chart requires rows (an array) and a native bar, bar-h, stacked-bar, stacked-bar-100, line, area or combo type'
      )
    if (content.chart) {
      const fields = [
        'x',
        ...['y', 'series'].filter(field => content.chart[field] != null && content.chart[field] !== ''),
      ]
      for (const field of fields)
        if (typeof content.chart[field] !== 'string' || !content.chart[field].trim())
          throw new TypeError(
            `dot.tooltip chart.${field} must name a source column, e.g. {type: 'bar-h', x: 'severity', y: 'tickets', rows}.`
          )
      if (!content.chart.y && !content.chart.series)
        throw new TypeError('dot.tooltip chart requires y (a measure column) or series (to infer the numeric measure).')
      if (content.chart.rows.some(row => !row || typeof row !== 'object' || Array.isArray(row)))
        throw new TypeError(
          'dot.tooltip chart.rows must be an array of row objects, e.g. [{severity: "High", tickets: 12}].'
        )
      if (content.chart.rows.length) {
        const columns = Object.keys(content.chart.rows[0])
        const bindings = [
          content.chart.x,
          ...(content.chart.y || '')
            .split(',')
            .map(name => name.trim())
            .filter(Boolean),
        ]
        if (content.chart.series) bindings.push(content.chart.series)
        const missing = bindings.filter(name => !resolveName(columns, name))
        if (missing.length)
          throw new TypeError(
            `dot.tooltip chart names unknown columns: ${missing.join(', ')}. Available columns: ${columns.join(', ')}.`
          )
      }
    }
    if (
      content.actions &&
      (!Array.isArray(content.actions) || content.actions.some(a => !a?.label || typeof a.run !== 'function'))
    )
      throw new TypeError('dot.tooltip actions require a label and a run function')
    if (content.records) {
      if (
        !Array.isArray(content.records.rows) ||
        content.records.rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))
      )
        throw new TypeError(
          'dot.tooltip records.rows must be an array of row objects, e.g. [{order_id: "A1", revenue: 150}].'
        )
      const named = value => typeof value === 'string' && !!value.trim()
      if (
        !Array.isArray(content.records.columns) ||
        content.records.columns.some(column =>
          typeof column === 'string'
            ? !named(column)
            : !named(column?.key) || (column.label != null && !named(column.label))
        )
      )
        throw new TypeError(
          'dot.tooltip records.columns must contain column names or {key, label?} objects, e.g. ["order_id", {key: "revenue", fmt: "currency", currency: "USD"}].'
        )
    }
    if (content.chart?.onSelect && typeof content.chart.onSelect !== 'function')
      throw new TypeError('dot.tooltip chart onSelect must be a function')
    if (
      content.chart?.drillLabel !== undefined &&
      (typeof content.chart.drillLabel !== 'string' || !content.chart.drillLabel.trim())
    )
      throw new TypeError('dot.tooltip chart drillLabel must be a non-empty action label')
    return { status: 'ready', content }
  }
  function fail(error, signal) {
    if (signal?.aborted || error?.name === 'AbortError') return { status: 'cancelled' }
    reportError(error)
    return { status: 'error' }
  }
  return {
    hasPreview: typeof preview === 'function',
    preview(point) {
      if (!preview) return null
      try {
        const context = readContext()
        if (context.status !== 'ready') return context
        const content = preview({ point, data: context.data, params: context.params, view: context.view })
        // Nothing to preview at this point (a stack's column with no segment
        // under the pointer): the reading shows alone, which is no error.
        if (content == null) return null
        if (content?.then) {
          // Reject the contract without allowing an async rejection to escape.
          Promise.resolve(content).catch(() => {})
          throw new TypeError('dot.tooltip preview must return synchronous content')
        }
        if (content?.records) throw new TypeError('dot.tooltip preview cannot include records; use render')
        if (content?.chart?.onSelect) throw new TypeError('dot.tooltip preview chart cannot drill; use render')
        return validate(content)
      } catch (error) {
        return fail(error)
      }
    },
    async select(handler, point, { signal } = {}) {
      try {
        return validate(await handler(point, { signal }))
      } catch (error) {
        return fail(error, signal)
      }
    },
    read(point, { signal } = {}) {
      const context = readContext()
      if (context.status !== 'ready') return context
      try {
        const result = render({ point, ...context, signal })
        return result?.then
          ? Promise.resolve(result)
              .then(validate)
              .catch(error => fail(error, signal))
          : validate(result)
      } catch (error) {
        return fail(error, signal)
      }
    },
    async run(action, { signal } = {}) {
      try {
        signal?.throwIfAborted()
        await action.run({ signal })
        signal?.throwIfAborted()
        return true
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') return false
        reportError(error)
        return false
      }
    },
  }
}
