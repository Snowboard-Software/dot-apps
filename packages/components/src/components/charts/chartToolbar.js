// The card owns placement; ChartFrame retains the actions, export and focus.
// Its `target` and `pinned` place the tools, and its `title` and `subtitle`
// (refs) say what the card's header says, for full screen and the image.
export const CARD_CHART_TOOLBAR = Symbol('cardChartToolbar')
export const CHART_TOOLBAR = Symbol('chartToolbar')
// What a chart's first row needs to hold a card's floating tools: their box,
// while the card has no heading to set them beside, and a way to say it holds
// them (`ChartLegend` `holds-tools`). ChartFrame provides it.
export const CHART_TOOLS_ROW = Symbol('chartToolsRow')
// The readings of the charts framed inside a frame (a facet grid's panels),
// which its download clears with its own (ChartFrame `clear-reading`).
export const CHART_READINGS = Symbol('chartReadings')
