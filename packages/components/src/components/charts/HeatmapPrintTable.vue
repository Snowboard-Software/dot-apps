<template>
  <table class="dot-heat-print" :class="{ 'dot-heat-print--compact': pivot.ys.length <= 24 }" :aria-label="name">
    <colgroup>
      <col :style="{ width: `${layout.labelW}px` }" />
      <col v-if="hasSize" :style="{ width: `${layout.sizeW}px` }" />
      <col v-for="(_, xi) in pivot.xs" :key="xi" />
    </colgroup>
    <thead>
      <tr>
        <th :colspan="pivot.xs.length + 1 + Number(hasSize)" class="dot-heat-print-key">
          <span>{{ name }}</span>
          <span v-if="showScale" class="dot-heat-print-scale">
            {{ legend.lo }}
            <i
              :class="{ 'dot-heat-print-ramp--diverging': diverging }"
              :style="
                colorStops
                  ? {
                      background: `linear-gradient(to right, ${colorStops.map(([at, color]) => `${color} ${at * 100}%`).join(', ')})`,
                    }
                  : undefined
              "
            />
            {{ legend.hi }}
          </span>
        </th>
      </tr>
      <tr>
        <th scope="col">{{ rowLabel }}</th>
        <th v-if="hasSize" scope="col">{{ sizeLabel }}</th>
        <th v-for="(label, xi) in pivot.xs" :key="xi" scope="col">{{ layout.xAliases?.[label] ?? label }}</th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="(label, yi) in pivot.ys" :key="yi">
        <th scope="row">{{ layout.yAliases?.[label] ?? label }}</th>
        <td v-if="hasSize">{{ pivot.sizes[yi] == null ? '' : formatKpi(pivot.sizes[yi], { fmt: 'integer' }) }}</td>
        <td
          v-for="(value, xi) in pivot.cells[yi]"
          :key="xi"
          :class="{ 'dot-heat-print-value': value != null }"
          :style="value == null ? null : cellStyle(value)"
        >
          {{
            !layout.showValues
              ? ''
              : layout.authoredLabels
                ? layout.readings[yi][xi]
                : value == null
                  ? ''
                  : compactValue(value, fmtOpts)
          }}
        </td>
      </tr>
    </tbody>
  </table>
</template>
<script setup>
  import { compactValue } from './heatmapLayout'
  import { formatKpi } from '@/utils/kpiFormat'
  import { inkOn } from './seriesColors'
  const props = defineProps({
    pivot: { type: Object, required: true },
    layout: { type: Object, required: true },
    name: { type: String, required: true },
    rowLabel: { type: String, default: '' },
    hasSize: Boolean,
    sizeLabel: { type: String, default: 'Size' },
    legend: { type: Object, required: true },
    diverging: Boolean,
    opacityOf: { type: Function, required: true },
    colorOf: { type: Function, default: null },
    colorStops: { type: Array, default: null },
    showScale: { type: Boolean, default: true },
    fmtOpts: { type: Object, required: true },
  })
  function cellStyle(value) {
    if (props.colorOf) {
      const color = props.colorOf(value)
      return { background: color, color: inkOn(color) }
    }
    const negative = props.diverging && value < 0
    const token = negative ? '--destructive' : '--primary'
    const opacity = props.opacityOf(value)
    return {
      background: `hsl(var(${token}) / ${opacity})`,
      color:
        opacity > 0.55
          ? negative
            ? 'hsl(var(--destructive-foreground))'
            : 'var(--primary-btn-text, hsl(var(--primary-foreground, 0 0% 100%)))'
          : 'hsl(var(--foreground))',
    }
  }
</script>
<style scoped>
  .dot-heat-print {
    display: none;
  }
  @media print {
    .dot-heat-print {
      display: table;
      table-layout: fixed;
      width: 100%;
      border-collapse: separate;
      border-spacing: 2px;
      font-size: var(--dot-chart-value-size, 11px);
      line-height: 18px;
      font-variant-numeric: tabular-nums;
      color: hsl(var(--foreground));
    }
    /* A two-year cohort matrix needs room for the report title and notes on
       a landscape page. Keep the text size; reduce only row spacing. */
    .dot-heat-print--compact {
      line-height: 14px;
    }
    thead {
      display: table-header-group;
    }
    tr {
      break-inside: avoid;
    }
    th,
    td {
      padding: 0 2px;
      text-align: center;
      border: 0;
      font-weight: 400;
      overflow-wrap: anywhere;
    }
    th:first-child {
      text-align: left;
    }
    thead th {
      font-weight: 600;
    }
    .dot-heat-print-key {
      padding: 0 0 8px;
      text-align: left;
    }
    .dot-heat-print-scale {
      float: right;
      font-weight: 400;
    }
    .dot-heat-print-scale i {
      display: inline-block;
      width: 90px;
      height: 8px;
      margin: 0 8px;
      background: linear-gradient(to right, hsl(var(--primary) / 0.08), hsl(var(--primary)));
    }
    .dot-heat-print-scale i.dot-heat-print-ramp--diverging {
      background: linear-gradient(
        to right,
        hsl(var(--destructive)),
        hsl(var(--destructive) / 0.1) 50%,
        hsl(var(--primary) / 0.08) 50%,
        hsl(var(--primary))
      );
    }
    .dot-heat-print-value {
      border-radius: 2px;
    }
  }
</style>
