import { describe, it, expect } from 'vitest'
import { readParamValuesFromQuery, stripParamQuery } from '@/utils/appParamUrl'

// A host binds `?currency=EUR` to the section filter `financials.currency` by
// `section_filter_names` (dot_apps.params.rewrite). Read any other way, the
// filter bar would show the default over figures queried in EUR.
describe('a link that names a section filter as its markup does', () => {
  const section = (id, type = 'select', extra = {}) => ({
    type,
    name: id.split('.')[1],
    section: id.split('.')[0],
    default: null,
    ...extra,
  })
  const defs = {
    'financials.currency': section('financials.currency', 'select', { default: 'HUF' }),
    'financials.period': section('financials.period', 'relative_date'),
    'craft.entity': section('craft.entity'),
    'creative.entity': section('creative.entity'),
  }

  it('sets the section filter, its range included, and every section that declares the name', () => {
    expect(
      readParamValuesFromQuery(
        { currency: 'EUR', period_start: '2026-01-01', period_end: '2026-03-01', entity: 'Craft' },
        defs
      )
    ).toEqual({
      'financials.currency': 'EUR',
      'financials.period': { start: '2026-01-01', end: '2026-03-01' },
      'craft.entity': 'Craft',
      'creative.entity': 'Craft',
    })
  })

  it('lets the qualified key win, and leaves the name to a file-level filter that holds it', () => {
    expect(readParamValuesFromQuery({ entity: 'Craft', 'creative.entity': 'Creative' }, defs)).toEqual({
      'craft.entity': 'Craft',
      'creative.entity': 'Creative',
    })
    const withGlobal = { ...defs, entity: { type: 'select', default: null } }
    expect(readParamValuesFromQuery({ entity: 'Craft' }, withGlobal)).toEqual({ entity: 'Craft' })
  })

  it("never reads one of the page's own URL keys into a section filter, a render's flags included", () => {
    const named = {
      'model.version': section('model.version'),
      'nav.app': section('nav.app'),
      'checks.verify_scripts': section('checks.verify_scripts'),
      'checks.structure_only': section('checks.structure_only'),
    }
    expect(readParamValuesFromQuery({ version: 'abc123', app: 'sales' }, named)).toEqual({})
    // The query string a liveness probe opens the embed with.
    expect(readParamValuesFromQuery({ theme: 'light', verify_scripts: '1', structure_only: '1' }, named)).toEqual({})
  })

  // The server's half of these shapes is in tests/test_section_filter_names.py.
  it("never reads another filter's link key into a section filter, both ways round", () => {
    const shapes = {
      date_start: { type: 'select', default: null },
      'report.date': section('report.date', 'date_range'),
      range: { type: 'date_range', default: null },
      'report.range_end': section('report.range_end'),
    }
    expect(readParamValuesFromQuery({ date_start: 'X', range_end: '2026-02-01' }, shapes)).toEqual({
      date_start: 'X',
      range: { start: null, end: '2026-02-01' },
    })
  })

  it('takes neither name when two sections name filters so that one link key would set both', () => {
    const overlap = {
      'trips.date': section('trips.date', 'date_range'),
      'stays.date_start': section('stays.date_start'),
    }
    expect(readParamValuesFromQuery({ date_start: '2026-02-01' }, overlap)).toEqual({})
  })

  it('takes no name whose filters take a list in one section and a single value in another', () => {
    const mixed = { 'many.entity': section('many.entity', 'multi_select'), 'one.entity': section('one.entity') }
    expect(readParamValuesFromQuery({ entity: 'Craft' }, mixed)).toEqual({})
    const lists = { ...mixed, 'one.entity': section('one.entity', 'searchable_multi_select') }
    expect(readParamValuesFromQuery({ entity: 'Craft' }, lists)).toEqual({
      'many.entity': ['Craft'],
      'one.entity': ['Craft'],
    })
  })

  it('drops the name when the filters are rewritten, so a reset filter stays reset', () => {
    expect(stripParamQuery({ currency: 'EUR', theme: 'dark' }, defs)).toEqual({ theme: 'dark' })
  })
})
