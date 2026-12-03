// choropleth and scattergeo share geo subplot machinery and bundled 110m
// TopoJSON assets so live geo charts also render cleanly offline.
import choropleth from 'plotly.js/lib/choropleth'
import scattergeo from 'plotly.js/lib/scattergeo'
import { registerBundledGeoAssets } from '../plotlyGeoAssets'

registerBundledGeoAssets()

export default [choropleth, scattergeo]
