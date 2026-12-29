// Paint that lies outside every triangle showing its layer is never drawn,
// at rest or in motion. The generator can end a mesh early on an unusual
// drawing, so measure it from the finished model. The checks only read.

// Strongly visible paint. Fainter samples are edge antialiasing and soft glow.
export const visible = 128

// A mesh edge cuts through the outline of every drawing, so a normal head loses
// a rim: 78 samples counted to the exact edge. Samples that touch a covered one
// are hidden by antialiasing anyway, so skip them; that leaves 14 (0.1 %) on a
// head with two ears. A head with one visible ear lost 1,750 (10 %) and the two
// real stacks with one lost 1,840 and 1,900 (3.3 %), the other real stacks none.
// Warn above 120 samples and 0.5 %: clear of the rim, far below a cut jaw.
export const minSamples = 120
export const minShare = 0.5

// Name the three busiest 16 px squares, not every lost sample.
const cell = 16

// One row per layer that loses any paint: { role, samples, share, at }.
export function measureClipped(model, crops, rects, { alpha = visible } = {}) {
  const tiles = new Map()
  for (const [role, r] of rects) tiles.set([r.x, r.y, r.width, r.height].join(), role)
  const users = new Map()
  for (const part of model.parts) {
    const t = part.texture?.uv
    const role = t && tiles.get([t.x, t.y, t.width, t.height].join())
    if (!role) continue
    if (!users.has(role)) users.set(role, [])
    users.get(role).push(part)
  }
  const rows = []
  for (const [role, parts] of users) {
    const crop = crops.get(role)
    const tile = rects.get(role)
    if (!crop) continue
    const { w, h, x: left, y: top } = crop
    const { data } = crop.img.getContext('2d').getImageData(0, 0, w, h)
    // Mark every sample whose centre lies inside a triangle, row by row.
    const seen = new Uint8Array(w * h)
    for (const part of parts) {
      const { uvs, indices } = part.mesh
      const px = (i) => ((uvs[2 * i] - tile.x) / tile.width) * w,
        py = (i) => ((uvs[2 * i + 1] - tile.y) / tile.height) * h
      for (let i = 0; i < indices.length; i += 3) {
        const xs = [px(indices[i]), px(indices[i + 1]), px(indices[i + 2])],
          ys = [py(indices[i]), py(indices[i + 1]), py(indices[i + 2])]
        const first = Math.max(0, Math.ceil(Math.min(...ys) - 0.5 - 1e-6)),
          last = Math.min(h - 1, Math.floor(Math.max(...ys) - 0.5 + 1e-6))
        for (let y = first; y <= last; y++) {
          let from = Infinity,
            to = -Infinity
          for (let e = 0; e < 3; e++) {
            const x0 = xs[e],
              y0 = ys[e],
              x1 = xs[(e + 1) % 3],
              y1 = ys[(e + 1) % 3],
              c = y + 0.5
            if ((y0 - c) * (y1 - c) > 0 || y0 === y1) continue
            const x = x0 + ((x1 - x0) * (c - y0)) / (y1 - y0)
            if (x < from) from = x
            if (x > to) to = x
          }
          const a = Math.max(0, Math.ceil(from - 0.5 - 1e-6)),
            b = Math.min(w - 1, Math.floor(to - 0.5 + 1e-6))
          if (a <= b) seen.fill(1, y * w + a, y * w + b + 1)
        }
      }
    }
    let painted = 0,
      lost = 0
    const cols = Math.ceil(w / cell),
      bins = new Map()
    const touches = (x, y) => {
      for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++)
        for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++) if (seen[j * w + i]) return true
      return false
    }
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const k = y * w + x
        if (data[4 * k + 3] < alpha) continue
        painted++
        if (seen[k] || touches(x, y)) continue
        lost++
        const key = Math.floor(y / cell) * cols + Math.floor(x / cell),
          bin = bins.get(key) || [0, 0, 0]
        bin[0]++
        bin[1] += x + 0.5
        bin[2] += y + 0.5
        bins.set(key, bin)
      }
    if (!lost) continue
    const at = [...bins.values()]
      .sort((p, q) => q[0] - p[0])
      .slice(0, 3)
      .map(([n, sx, sy]) => ({ x: Math.round(left + sx / n), y: Math.round(top + sy / n) }))
    rows.push({ role, samples: lost, share: Math.round((1000 * lost) / painted) / 10, at })
  }
  return rows.sort((p, q) => q.samples - p.samples)
}

// Layers that lose more than a rim's worth of paint.
export function clippedPaint(model, crops, rects) {
  return measureClipped(model, crops, rects).filter((r) => r.samples > minSamples && r.share > minShare)
}

// One plain sentence per layer, for the command line and the review.
export function clippedLine({ role, samples, share, at }) {
  return (
    role +
    ' loses ' +
    samples +
    ' painted samples (' +
    share +
    ' % of the layer) outside its mesh, near ' +
    at.map((p) => p.x + ',' + p.y).join(' and ') +
    '. That paint is never drawn. Check the layer for stray strokes or a one-sided shape, or paint it inside the shape the rig expects.'
  )
}
