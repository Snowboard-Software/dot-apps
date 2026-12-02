/**
 * Saved Plotly line geometry, with no dependency on the Plotly runtime.
 * Spline tangents adapt Plotly.js components/drawing smoothopen/makeTangent.
 *
 * The MIT License (MIT)
 *
 * Copyright (c) 2021 Plotly, Inc
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
const round = value => Math.round(value * 100) / 100
const point = values => values.map(round).join(',')
const linear = points => points.map((p, i) => `${i ? 'L' : 'M'}${point(p)}`).join('')

function tangent(previous, current, next, smoothing) {
  const before = previous.map((v, i) => v - current[i])
  const after = next.map((v, i) => v - current[i])
  const a = Math.sqrt(Math.hypot(...before)),
    b = Math.sqrt(Math.hypot(...after))
  const numerator = before.map((v, i) => (b * b * v - a * a * after[i]) * smoothing)
  const incoming = 3 * b * (a + b),
    outgoing = 3 * a * (a + b)
  return [
    current.map((v, i) => v + (incoming ? numerator[i] / incoming : 0)),
    current.map((v, i) => v - (outgoing ? numerator[i] / outgoing : 0)),
  ]
}

export function savedLinePath(points, shape = 'linear', smoothing = 1) {
  if (!points.length) return ''
  if (shape === 'linear' || points.length === 1 || (shape === 'spline' && !smoothing)) return linear(points)
  if (shape === 'spline') {
    if (points.length < 3) return linear(points)
    const tangents = points.slice(1, -1).map((p, i) => tangent(points[i], p, points[i + 2], smoothing))
    let path = `M${point(points[0])}Q${point(tangents[0][0])} ${point(points[1])}`
    for (let i = 2; i < points.length - 1; i++)
      path += `C${point(tangents[i - 2][1])} ${point(tangents[i - 1][0])} ${point(points[i])}`
    return `${path}Q${point(tangents.at(-1)[1])} ${point(points.at(-1))}`
  }
  const expanded = [points[0]]
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1],
      [x, y] = points[i]
    if (shape === 'hv') expanded.push([x, y0])
    else if (shape === 'vh') expanded.push([x0, y])
    else if (shape === 'hvh') expanded.push([(x0 + x) / 2, y0], [(x0 + x) / 2, y])
    else if (shape === 'vhv') expanded.push([x0, (y0 + y) / 2], [x, (y0 + y) / 2])
    expanded.push(points[i])
  }
  return linear(expanded)
}
