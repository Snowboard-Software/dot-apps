// treemap, sunburst and icicle share the d3-hierarchy machinery — one lazy
// chunk (~24 KB gzip together) instead of three chunks plus a shared one.
import treemap from 'plotly.js/lib/treemap'
import sunburst from 'plotly.js/lib/sunburst'
import icicle from 'plotly.js/lib/icicle'

export default [treemap, sunburst, icicle]
