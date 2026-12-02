// Minimal stand-in for Node's `stream` module. plotly's image trace (full
// bundle only) pulls in probe-image-size, whose module init subclasses
// stream.Transform — but plotly only calls its sync data-URI API, so a
// shape-compatible no-op Transform is all the browser build needs.
export class Transform {
  _transform() {}
  _write() {}
}
export default { Transform }
