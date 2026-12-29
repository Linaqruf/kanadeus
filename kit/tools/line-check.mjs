import { createCanvas } from '@napi-rs/canvas'

// Average over a square, run twice, with running sums so that the radius costs nothing.
function blur(source, w, h, r) {
  const n = 2 * r + 1
  let from = source
  for (let pass = 0; pass < 2; pass++) {
    const rows = new Float32Array(w * h),
      both = new Float32Array(w * h)
    for (let y = 0; y < h; y++) {
      const at = (x) => from[y * w + Math.max(0, Math.min(w - 1, x))]
      let sum = 0
      for (let x = -r; x <= r; x++) sum += at(x)
      for (let x = 0; x < w; x++) {
        rows[y * w + x] = sum / n
        sum += at(x + r + 1) - at(x - r)
      }
    }
    for (let x = 0; x < w; x++) {
      const at = (y) => rows[Math.max(0, Math.min(h - 1, y)) * w + x]
      let sum = 0
      for (let y = -r; y <= r; y++) sum += at(y)
      for (let y = 0; y < h; y++) {
        both[y * w + x] = sum / n
        sum += at(y + r + 1) - at(y - r)
      }
    }
    from = both
  }
  return from
}

// A line is darker than its surroundings, whatever the local color is.
function inkOf(light, w, h, r, depth) {
  const around = blur(light, w, h, r)
  return Uint8Array.from(light, (v, i) => (around[i] - v > depth ? 1 : 0))
}

// Everything within reach of a line, as a square neighbourhood.
function widen(mask, w, h, reach) {
  const rows = new Uint8Array(w * h),
    both = new Uint8Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (mask[y * w + x])
        rows.fill(1, y * w + Math.max(0, x - reach), y * w + Math.min(w - 1, x + reach) + 1)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (rows[y * w + x])
        for (let k = Math.max(0, y - reach); k <= Math.min(h - 1, y + reach); k++) both[k * w + x] = 1
  return both
}

// Samples that almost touch belong to the same place.
function places(mask, w, h, join) {
  const seen = new Uint8Array(w * h),
    found = []
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || seen[i]) continue
    seen[i] = 1
    const queue = [i]
    let left = w,
      top = h,
      right = 0,
      bottom = 0
    for (let k = 0; k < queue.length; k++) {
      const x = queue[k] % w,
        y = Math.floor(queue[k] / w)
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
      for (let v = Math.max(0, y - join); v <= Math.min(h - 1, y + join); v++)
        for (let u = Math.max(0, x - join); u <= Math.min(w - 1, x + join); u++) {
          const j = v * w + u
          if (mask[j] && !seen[j]) {
            seen[j] = 1
            queue.push(j)
          }
        }
    }
    // The corner of a box can lie far from a diagonal or round line, so name a sample of the line itself,
    // the one nearest the middle of the box.
    const cx = (left + right) / 2,
      cy = (top + bottom) / 2
    let at = queue[0],
      best = Infinity
    for (const q of queue) {
      const d = (q % w - cx) ** 2 + (Math.floor(q / w) - cy) ** 2
      if (d < best) [at, best] = [q, d]
    }
    found.push({ samples: queue.length, box: [left, top, right - left + 1, bottom - top + 1], at: [at % w, Math.floor(at / w)] })
  }
  return found.sort((a, b) => b.samples - a.samples)
}

// Compare the lines of the painting with those of the export at rest. An average color difference hides a
// missing contour, because a line covers very few samples. Both pictures share one registration.
export function compareLines(painting, rest) {
  const { width: w, height: h } = rest,
    long = Math.max(w, h),
    reach = Math.max(2, Math.round(long / 768)),
    radius = Math.max(3, Math.round(long / 330))
  const lightness = (image) => {
    const canvas = createCanvas(w, h),
      g = canvas.getContext('2d')
    g.fillStyle = '#fff'
    g.fillRect(0, 0, w, h)
    g.imageSmoothingQuality = 'high'
    g.drawImage(image, 0, 0, w, h)
    const d = g.getImageData(0, 0, w, h).data
    return Float32Array.from({ length: w * h }, (_, i) => 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2])
  }
  const a = lightness(painting),
    b = lightness(rest)
  // The other picture may show the line slightly paler, so it only needs a weaker one nearby.
  const strong = 26,
    weak = 18
  const painted = inkOf(a, w, h, radius, strong),
    shown = inkOf(b, w, h, radius, strong)
  const nearShown = widen(inkOf(b, w, h, radius, weak), w, h, reach),
    nearPainted = widen(inkOf(a, w, h, radius, weak), w, h, reach)
  const missing = painted.map((v, i) => (v && !nearShown[i] ? 1 : 0)),
    added = shown.map((v, i) => (v && !nearPainted[i] ? 1 : 0))
  const count = (mask) => mask.reduce((sum, v) => sum + v, 0)
  const map = createCanvas(w, h),
    g = map.getContext('2d'),
    picture = g.createImageData(w, h)
  for (let i = 0; i < w * h; i++) {
    const v = 150 + b[i] * 0.4
    picture.data.set(
      missing[i] ? [225, 20, 30, 255] : added[i] ? [235, 140, 0, 255] : painted[i] ? [0, 130, 160, 255] : [v, v, v, 255],
      4 * i
    )
  }
  g.putImageData(picture, 0, 0)
  return {
    map,
    reach,
    painted: count(painted),
    missing: count(missing),
    added: count(added),
    lost: places(missing, w, h, reach + 1),
    extra: places(added, w, h, reach + 1),
  }
}

// Add sheet 00-lines and describe the places that deserve a look, in canvas pixels of the model.
export function checkLines(model, painting, rest, sheet) {
  const { map, reach, painted, missing, added, lost, extra } = compareLines(painting, rest)
  const { width: w, height: h } = rest,
    scale = model.canvas.width / w,
    // Healthy takes leave a few samples at the ends of a stroke. A bent mouth corner is about this large.
    least = Math.max(12, Math.round(Math.max(w, h) / 45))
  const notable = (list) => list.filter((p) => p.samples >= least).slice(0, 4)
  const shown = [
    ...notable(lost).map((p) => ({ ...p, kind: 'missing' })),
    ...notable(extra).map((p) => ({ ...p, kind: 'added' })),
  ].sort((a, b) => b.samples - a.samples)
  const items = [
    { label: 'Painting', image: painting, box: [0, 0, painting.width, painting.height] },
    { label: 'Export at rest', image: rest },
    { label: 'Teal found · red missing · orange added', image: map },
  ]
  // A moved line is missing in one place and added beside it. Show both in one row.
  const rows = []
  for (const { box, at, kind } of shown) {
    const [bx, by, bw, bh] = box,
      where = kind + ' near ' + at.map((v) => Math.round(v * scale)).join(',')
    const row = rows.find(({ x, y, side }) => bx >= x && by >= y && bx + bw <= x + side && by + bh <= y + side)
    if (row) {
      row.where.push(where)
      continue
    }
    if (rows.length === 4) continue
    const side = Math.min(w, h, Math.max(bw, bh, Math.max(w, h) / 12) * 1.5)
    rows.push({
      side,
      x: Math.max(0, Math.min(w - side, bx + bw / 2 - side / 2)),
      y: Math.max(0, Math.min(h - side, by + bh / 2 - side / 2)),
      where: [where],
    })
  }
  const k = painting.width / w
  for (const { x, y, side, where } of rows)
    items.push(
      { label: 'Painting', image: painting, box: [x * k, y * k, side * k, side * k] },
      { label: 'Export at rest', image: rest, box: [x, y, side, side] },
      { label: where.join(' · '), image: map, box: [x, y, side, side] }
    )
  sheet('00-lines', 'Lines of the painting in the export · tolerance ' + reach + ' px', items, 3, 420, 420)
  const report = (list) =>
    notable(list).map((p) => ({
      samples: p.samples,
      box: p.box.map((v) => Math.round(v * scale)),
      at: p.at.map((v) => Math.round(v * scale)),
    }))
  return { painted, missing, added, lost: report(lost), extra: report(extra) }
}
// One line per direction for the flags of the report.
export const lineFlags = ({ lost, extra }) =>
  [
    [lost, 'The export misses or moves a painted line near '],
    [extra, 'The export shows a line that is not in the painting near '],
  ]
    .filter(([list]) => list.length)
    .map(([list, text]) => text + list.map((p) => p.at.join(',')).join(' and ') + '. Compare sheet 00-lines.')
