// How the app frame (MemberAppFrame) hands its cards the editor's hand-edit controller: a
// ref, null until the author's preview first allows editing, when the editor's code loads.
// Kept apart from that code so a viewer's page never fetches it.
export const APP_LAYOUT_EDITOR = Symbol.for('dot.appLayoutEditor')

// A card's own Edit (DotChartCard), handed to the editing pill beside it (CardLayoutHandles)
// while the card is laid out by hand: `action` is the card's to set, `inPill` the renderer's.
export const CARD_EDIT = Symbol.for('dot.cardEdit')
