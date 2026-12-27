// Cut one picture into the exact masks and hidden paint of a cutout stack.
// The artist describes complete shapes from back to front, like paper cutouts.
// This tool decides who is visible, moves rough edges to the drawn ones and
// continues each part below the ones in front of it.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createCanvas, Path2D } from '@napi-rs/canvas'
import { checkBudget, checkSize, pngSize } from '../src/rig.js'
import { decode, encode } from './pixels.mjs'

const unknown = 255

function outline(list, id) {
  if (
    !Array.isArray(list) ||
    list.length < 3 ||
    !list.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))
  )
    throw Error('Give every shape of ' + id + ' at least three [x, y] points.')
  const shape = new Path2D()
  list.forEach(([x, y], i) => (i ? shape.lineTo(x, y) : shape.moveTo(x, y)))
  shape.closePath()
  return shape
}
function silhouette({ id, shapes, holes = [] }, w, h, color) {
  if (!Array.isArray(shapes) || !shapes.length || !Array.isArray(holes))
    throw Error('Supply shapes for ' + id + '.')
  const ctx = createCanvas(w, h).getContext('2d')
  if (color) ctx.fillStyle = color
  for (const s of shapes) ctx.fill(outline(s, id))
  ctx.globalCompositeOperation = 'destination-out'
  for (const s of holes) ctx.fill(outline(s, id))
  const { data } = ctx.getImageData(0, 0, w, h),
    mask = new Uint8Array(w * h)
  if (color) return new Uint32Array(data.buffer, data.byteOffset, w * h)
  for (let i = 0; i < mask.length; i++) mask[i] = data[i * 4 + 3] > 127 ? 1 : 0
  return mask
}
// Steps to the nearest pixel outside the mask, up to a limit.
function depth(test, w, h, max) {
  const d = new Uint8Array(w * h)
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++)
      if (test(i)) d[i] = Math.min(max, 1 + Math.min(x ? d[i - 1] : max, y ? d[i - w] : max))
  for (let y = h - 1, i = w * h - 1; y >= 0; y--)
    for (let x = w - 1; x >= 0; x--, i--)
      if (d[i]) d[i] = Math.min(d[i], 1 + Math.min(x < w - 1 ? d[i + 1] : max, y < h - 1 ? d[i + w] : max))
  return d
}
// The largest value within r pixels, rows first and then columns.
function widest(d, w, h, r) {
  const pass = (from, n, step, lines, stride) => {
    const to = new Uint8Array(from.length)
    for (let l = 0; l < lines; l++)
      for (let k = 0, o = l * stride; k < n; k++) {
        let m = 0
        for (let j = Math.max(0, k - r); j <= Math.min(n - 1, k + r); j++) m = Math.max(m, from[o + j * step])
        to[o + k * step] = m
      }
    return to
  }
  return pass(pass(d, w, 1, h, w), h, w, w, 1)
}
// How far a part may grow beyond its rough edge. A thin line stays close to
// it, or a lash would run on into the dark outline of the iris.
function reach(start, w, h) {
  const r = new Float32Array(w * h)
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++)
      r[i] = Math.max(start(i), (x ? r[i - 1] : 0) - 1, (y ? r[i - w] : 0) - 1)
  for (let y = h - 1, i = w * h - 1; y >= 0; y--)
    for (let x = w - 1; x >= 0; x--, i--)
      r[i] = Math.max(r[i], (x < w - 1 ? r[i + 1] : 0) - 1, (y < h - 1 ? r[i + w] : 0) - 1)
  return r.map((v) => (v > 0 ? 1 : 0))
}
// Grow the certain areas through the uncertain rim. Crossing a drawn edge is
// expensive, so they meet there. Ink is cheaper for the part in front.
function claim(ref, w, h, owner, near, rank) {
  const cost = new Float32Array(owner.length).fill(Infinity),
    done = new Uint8Array(owner.length),
    queue = []
  const put = (c, i) => (queue[Math.floor(c)] ??= []).push(i)
  for (let i = 0; i < owner.length; i++)
    if (owner[i] !== unknown) {
      cost[i] = 0
      const x = i % w
      // Only the border of a certain area can grow.
      if (
        (x && owner[i - 1] === unknown) ||
        (x < w - 1 && owner[i + 1] === unknown) ||
        owner[i - w] === unknown ||
        owner[i + w] === unknown
      )
        put(0, i)
      else done[i] = 1
    }
  for (let b = 0; b < queue.length; b++)
    for (let q = 0; q < (queue[b]?.length ?? 0); q++) {
      const i = queue[b][q],
        me = owner[i],
        x = i % w
      if (done[i] || Math.floor(cost[i]) !== b) continue
      done[i] = 1
      for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= owner.length || done[j] || !near[me][j]) continue
        let edge = 0,
          darker = 0
        for (let k = 0; k < 24; k += 8) {
          const d = ((ref[j] >>> k) & 255) - ((ref[i] >>> k) & 255)
          edge = Math.max(edge, Math.abs(d))
          darker -= d
        }
        const c = cost[i] + 1 + edge * (darker > 0 ? 1.4 - 0.8 * rank[me] : 1)
        if (c >= cost[j]) continue
        cost[j] = c
        owner[j] = me
        put(c, j)
      }
    }
}
// The average of the known samples within r pixels, rows first.
function blur(rgb, known, w, h, r) {
  const weight = Float32Array.from(known)
  for (const [n, step, lines, stride] of [[w, 1, h, w], [h, w, w, 1]])
    for (let l = 0; l < lines; l++) {
      const line = new Float32Array(n * 4),
        sum = [0, 0, 0, 0]
      for (let k = 0; k < n; k++) {
        const i = l * stride + k * step
        for (let c = 0; c < 3; c++) line[k * 4 + c] = rgb[i * 3 + c] * weight[i]
        line[k * 4 + 3] = weight[i]
      }
      for (let k = -r; k < n; k++) {
        for (let c = 0; c < 4; c++)
          sum[c] += (k + r < n ? line[(k + r) * 4 + c] : 0) - (k - r > 0 ? line[(k - r - 1) * 4 + c] : 0)
        if (k < 0) continue
        const i = l * stride + k * step
        weight[i] = sum[3] > 1e-3 ? sum[3] : 0
        for (let c = 0; c < 3; c++) rgb[i * 3 + c] = weight[i] ? sum[c] / sum[3] : 0
      }
    }
}
// Fill the unknown samples from the known ones around them. Each half-size
// level averages further away, so a wide gap still gets a calm color.
function spread(rgb, known, w, h) {
  if (w < 2 && h < 2) return
  const W = Math.ceil(w / 2),
    H = Math.ceil(h / 2),
    small = new Float32Array(W * H * 3),
    count = new Float32Array(W * H)
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++) {
      if (!known[i]) continue
      const j = (y >> 1) * W + (x >> 1)
      count[j]++
      for (let k = 0; k < 3; k++) small[j * 3 + k] += rgb[i * 3 + k]
    }
  for (let j = 0; j < count.length; j++) if (count[j]) for (let k = 0; k < 3; k++) small[j * 3 + k] /= count[j]
  if (count.includes(0)) spread(small, count, W, H)
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++) {
      if (known[i]) continue
      const fx = Math.max(0, Math.min(W - 1, (x - 0.5) / 2)),
        fy = Math.max(0, Math.min(H - 1, (y - 0.5) / 2)),
        x0 = Math.floor(fx),
        y0 = Math.floor(fy),
        x1 = Math.min(W - 1, x0 + 1),
        y1 = Math.min(H - 1, y0 + 1),
        a = fx - x0,
        b = fy - y0
      for (let k = 0; k < 3; k++) {
        const v = (X, Y) => small[(Y * W + X) * 3 + k]
        rgb[i * 3 + k] = (v(x0, y0) * (1 - a) + v(x1, y0) * a) * (1 - b) + (v(x0, y1) * (1 - a) + v(x1, y1) * a) * b
      }
    }
}
// Drawn art consists of a few flat tones. Mixing light skin with the shadow of
// the hair gives a grey that is nowhere in the picture, so continue the tone
// that prevails around a gap. Soft painting keeps the smooth average.
function tones(rgb, known, w, h) {
  const bins = new Map()
  let total = 0
  for (let i = 0; i < known.length; i++) {
    if (!known[i]) continue
    total++
    const key = ((rgb[i * 3] >> 4) << 8) | ((rgb[i * 3 + 1] >> 4) << 4) | (rgb[i * 3 + 2] >> 4)
    const bin = bins.get(key) ?? [0, 0, 0, 0]
    for (let c = 0; c < 3; c++) bin[c] += rgb[i * 3 + c]
    bin[3]++
    bins.set(key, bin)
  }
  const far = (a, r, g, b) => Math.max(Math.abs(a[0] - r), Math.abs(a[1] - g), Math.abs(a[2] - b))
  const main = []
  for (const [r, g, b, count] of [...bins.values()].sort((a, b) => b[3] - a[3])) {
    const tone = [r / count, g / count, b / count]
    if (count < total * 0.02 || main.length === 6) break
    if (main.every((m) => far(m, ...tone) > 22)) main.push(tone)
  }
  const nearest = new Uint8Array(known.length)
  let flat = 0
  for (let i = 0; i < known.length && main.length; i++) {
    if (!known[i]) continue
    const at = main.map((m) => far(m, rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2])),
      best = Math.min(...at)
    nearest[i] = at.indexOf(best)
    if (best < 14) flat++
  }
  if (flat < total * 0.9) return spread(rgb, known, w, h)
  const share = main.map(() => null)
  for (let k = 0; k < main.length; k += 3) {
    const part = new Float32Array(known.length * 3)
    for (let i = 0; i < known.length; i++) if (known[i] && nearest[i] >= k && nearest[i] < k + 3) part[i * 3 + nearest[i] - k] = 1
    spread(part, known, w, h)
    for (let c = 0; c < 3 && k + c < main.length; c++) share[k + c] = (i) => part[i * 3 + c]
  }
  for (let i = 0; i < known.length; i++) {
    if (known[i]) continue
    let best = 0
    for (let k = 1; k < main.length; k++) if (share[k](i) > share[best](i)) best = k
    for (let c = 0; c < 3; c++) rgb[i * 3 + c] = main[best][c]
  }
}
export function split(ref, w, h, { parts, slack = Math.max(3, Math.round(Math.max(w, h) / 110)) }) {
  if (!Array.isArray(parts) || parts.length < 2) throw Error('Describe at least two parts from back to front.')
  if (parts.length > 200) throw Error('Describe up to 200 parts.')
  for (const v of [slack, ...parts.map((p) => p.slack ?? slack)])
    if (!Number.isInteger(v) || v < 1 || v > 60) throw Error('Use a slack from 1 to 60 pixels.')
  const ids = new Set()
  for (const { id, color, ink } of parts) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id) || ids.has(id.toLowerCase()))
      throw Error('Give every part a unique id. Check ' + id + '.')
    if (color != null && !/^#[0-9a-f]{6}$/i.test(color)) throw Error('Use a #rrggbb color for ' + id + '.')
    if (ink != null && typeof ink !== 'boolean') throw Error('Use true or false for the ink of ' + id + '.')
    ids.add(id.toLowerCase())
  }
  const n = w * h,
    paper = parts.length,
    shapes = parts.map((p) => silhouette(p, w, h)),
    top = new Uint8Array(n).fill(paper),
    loose = new Uint8Array(n)
  shapes.forEach((s, k) => s.forEach((v, i) => v && (parts[k].ink ? (loose[i] = 1) : (top[i] = k))))
  // A pixel is certain once it is far enough from the rough edge. A thin
  // strand never gets that far, so compare with its own width.
  const owner = new Uint8Array(n).fill(unknown),
    near = []
  for (let k = 0; k <= paper; k++) {
    const d = depth((i) => top[i] === k, w, h, slack + 1),
      wide = widest(d, w, h, slack)
    // A narrow gap between two rough shapes is a slip, not background.
    const own = parts[k]?.slack ?? slack,
      sure = (i) => (k === paper ? slack : Math.min(own, wide[i] * 0.6))
    for (let i = 0; i < n; i++) if (d[i] > sure(i)) owner[i] = k
    near.push(reach((i) => (top[i] === k ? Math.min(own, Math.max(3, wide[i] * 1.5)) + 1 : 0), w, h))
  }
  for (let i = 0; i < n; i++) if (!(ref[i] >>> 24)) owner[i] = paper
  claim(ref, w, h, owner, near, [...parts.map((_, k) => (k + 1) / paper), 0])
  for (let i = 0; i < n; i++) if (owner[i] === unknown) owner[i] = top[i]

  // The calm color of each part, without its rim and without loose ink.
  const paints = parts.map(({ id, color, ink }, k) => {
    if (color) return [1, 3, 5].map((c) => parseInt(color.slice(c, c + 2), 16))
    if (ink) return null
    const known = new Uint8Array(n),
      rgb = new Uint8ClampedArray(n * 3),
      calm = new Float32Array(n * 3),
      d = depth((i) => owner[i] === k, w, h, 4)
    if (!d.some(Boolean))
      throw Error('Nothing of ' + id + ' is visible. Check its shape and order, or give it a color.')
    const clean = d.some((v, i) => v > 3 && !loose[i])
    for (let i = 0; i < n; i++) {
      if (clean ? d[i] <= 3 || loose[i] : !d[i]) continue
      known[i] = 1
      for (let c = 0; c < 3; c++) calm[i * 3 + c] = (ref[i] >>> (8 * c)) & 255
    }
    // Lines and small marks would tint the paint. Compare each sample with a
    // blurred copy, drop what stands out and fill again without it.
    const drawn = calm.slice()
    blur(calm, known, w, h, slack)
    for (let i = 0; i < n; i++) {
      let off = 0
      for (let c = 0; c < 3; c++) off = Math.max(off, Math.abs(drawn[i * 3 + c] - calm[i * 3 + c]))
      if (off > 18) known[i] = 0
    }
    if (known.includes(1)) calm.set(drawn)
    else known.fill(1)
    tones(calm, known, w, h)
    rgb.set(calm)
    return rgb
  })
  // How far a drawn sample is from the calm color of a part.
  const contrast = (i, k) => {
    const p = paints[k],
      o = p.length === 3 ? 0 : i * 3
    let m = 0
    for (let c = 0; c < 3; c++) m = Math.max(m, Math.abs(((ref[i] >>> (8 * c)) & 255) - p[o + c]))
    return m
  }
  // How much of the front color a sample holds, from 0 to 1. An outline is
  // darker than both parts and belongs to the front one. A glint is lighter
  // than both and never does, which gives -1. Any other pattern of the part
  // below lies off the line between both colors.
  const mixed = (i, k, front) => {
    const a = paints[k],
      b = paints[front],
      oa = a.length === 3 ? 0 : i * 3,
      ob = b.length === 3 ? 0 : i * 3
    let along = 0,
      span = 0,
      dark = true,
      light = true
    for (let c = 0; c < 3; c++) {
      const step = b[ob + c] - a[oa + c]
      const v = (ref[i] >>> (8 * c)) & 255
      if (v > Math.min(a[oa + c], b[ob + c]) - 12) dark = false
      if (v < Math.max(a[oa + c], b[ob + c]) + 12) light = false
      along += (((ref[i] >>> (8 * c)) & 255) - a[oa + c]) * step
      span += step * step
    }
    if (dark) return 1
    if (light) return -1
    if (span < 400) return 0
    const t = along / span
    let off = 0
    for (let c = 0; c < 3; c++)
      off = Math.max(off, Math.abs(((ref[i] >>> (8 * c)) & 255) - a[oa + c] - t * (b[ob + c] - a[oa + c])))
    return off < 40 ? t : 0
  }
  // An iris differs from its own calm color almost everywhere. Skin does not.
  const patterned = parts.map((_, k) => {
    if (!paints[k]) return false
    const d = depth((i) => owner[i] === k, w, h, 4)
    let inside = 0,
      off = 0
    for (let i = 0; i < n; i++) {
      if (d[i] <= 3 || loose[i]) continue
      inside++
      if (contrast(i, k) > 16) off++
    }
    return off > inside * 0.3
  })
  // A line takes its blended edge along. Otherwise a pale copy of it stays
  // behind on the part below as soon as something moves.
  for (let ring = 0; ring < 3; ring++) {
    const moves = []
    for (let i = 0; i < n; i++) {
      const k = owner[i]
      if (k === paper || !paints[k]) continue
      const x = i % w
      let front = -1
      for (const j of [x ? i - 1 : i, x < w - 1 ? i + 1 : i, i - w, i + w])
        if (owner[j] !== paper && owner[j] > k) front = Math.max(front, owner[j])
      if (front <= k || contrast(i, k) <= 16) continue
      const share = mixed(i, k, front)
      if (patterned[k] ? share > 0.3 : share >= 0) moves.push([i, front])
    }
    for (const [i, k] of moves) owner[i] = k
  }
  parts.forEach(({ id, ink }, k) => {
    if (!ink) return
    const values = []
    for (let i = 0; i < n; i++)
      if (shapes[k][i] && owner[i] < k) values.push(contrast(i, owner[i]))
    values.sort((a, b) => a - b)
    const strong = values[Math.floor(values.length * 0.98)] ?? 0
    if (strong < 24) throw Error('No ink stands out inside ' + id + '. Check its shape.')
    const core = new Uint8Array(n)
    for (let i = 0; i < n; i++) if (shapes[k][i] && owner[i] < k && contrast(i, owner[i]) > strong * 0.45) core[i] = 1
    // Follow the strong core outwards into its soft edge.
    for (let ring = 0; ring < 3; ring++) {
      const more = []
      for (let i = 0; i < n; i++) {
        if (core[i] || !shapes[k][i] || owner[i] >= k || contrast(i, owner[i]) <= Math.max(10, strong * 0.1)) continue
        const x = i % w
        if ((x && core[i - 1]) || (x < w - 1 && core[i + 1]) || core[i - w] || core[i + w]) more.push(i)
      }
      for (const i of more) core[i] = 1
    }
    for (let i = 0; i < n; i++) if (core[i]) owner[i] = k
  })

  const layers = parts.map(({ id, role, ink }, k) => {
    const mask = new Uint32Array(n),
      hidden = new Uint32Array(n),
      paint = paints[k]
    let visible = 0,
      painted = 0
    for (let i = 0; i < n; i++) {
      if (owner[i] === k) {
        visible++
        mask[i] = 0xff000000
      } else if (!ink && shapes[k][i] && owner[i] !== paper && owner[i] > k && ref[i] >>> 24 === 255) {
        // Only paint below a part in front. Everything else is original.
        const o = paint.length === 3 ? 0 : i * 3
        hidden[i] = ((255 << 24) | (paint[o + 2] << 16) | (paint[o + 1] << 8) | paint[o]) >>> 0
        painted++
      }
    }
    return { id, role, visible, painted, mask: visible && mask, hidden: painted && hidden }
  })
  return { layers, owner, paper: ref.map((v, i) => (owner[i] === paper && v >>> 24 ? v : 0)) }
}
// One sheet to look at: who owns what, then every part with its hidden paint.
function sheet(ref, w, h, { layers, owner }) {
  const scale = Math.min(1, 420 / Math.max(w, h)),
    W = Math.round(w * scale),
    H = Math.round(h * scale),
    columns = Math.min(5, layers.length + 1),
    canvas = createCanvas(columns * W, Math.ceil((layers.length + 1) / columns) * (H + 22)),
    ctx = canvas.getContext('2d'),
    cell = createCanvas(w, h),
    image = cell.getContext('2d').createImageData(w, h),
    pixels = new Uint32Array(image.data.buffer)
  ctx.fillStyle = '#7b8794'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.font = '13px sans-serif'
  ctx.imageSmoothingQuality = 'high'
  const hue = layers.map((_, k) => {
    const c = [0, 2, 4].map((o) => Math.round(127 + 120 * Math.cos(k * 2.4 + o)))
    return c
  })
  const show = (label, at, value, zoom) => {
    let l = w, t = h, r = 0, b = 0
    for (let i = 0; i < pixels.length; i++) {
      pixels[i] = value(i)
      if (!zoom || !(pixels[i] >>> 24)) continue
      const px = i % w, py = Math.floor(i / w)
      l = Math.min(l, px); r = Math.max(r, px + 1)
      t = Math.min(t, py); b = Math.max(b, py + 1)
    }
    cell.getContext('2d').putImageData(image, 0, 0)
    if (r <= l) [l, t, r, b] = [0, 0, w, h]
    const x = (at % columns) * W,
      y = Math.floor(at / columns) * (H + 22) + 22,
      s = Math.min((W - 12) / (r - l), (H - 12) / (b - t))
    ctx.drawImage(cell, l, t, r - l, b - t, x + (W - (r - l) * s) / 2, y + (H - (b - t) * s) / 2, (r - l) * s, (b - t) * s)
    ctx.fillStyle = '#fff'
    ctx.fillText(label, x + 6, y - 7)
  }
  show('Owners', 0, (i) => {
    const c = hue[owner[i]]
    if (!c) return ref[i]
    let v = 255
    for (let k = 2; k >= 0; k--) v = (v << 8) | Math.round((((ref[i] >>> (8 * k)) & 255) + c[k]) / 2)
    return v >>> 0
  })
  layers.forEach((l, k) =>
    show(l.id, k + 1, (i) => (l.mask && l.mask[i] ? ref[i] : l.hidden ? l.hidden[i] : 0), true)
  )
  return canvas.toBuffer('image/png')
}
function read(source) {
  const raw = fs.readFileSync(source),
    [w, h] = pngSize(new DataView(raw.buffer, raw.byteOffset, raw.length), 1)
  checkSize(w, h)
  return { ref: decode(raw, w, h), w, h }
}
// A magnified view with source coordinates along the edges. Points for the
// shapes can be read from it, also on a small detail like an eye.
export function grid({ ref, w, h }, [x, y, width, height] = [0, 0, w, h]) {
  if (![x, y, width, height].every(Number.isInteger) || x < 0 || y < 0 || width < 8 || height < 8 || x + width > w || y + height > h)
    throw Error('Choose an area x,y,width,height inside ' + w + ' × ' + h + '.')
  const scale = 1400 / Math.max(width, height),
    step = [2, 5, 10, 20, 50, 100, 200, 500].find((s) => s * scale >= 52) ?? 1000,
    source = createCanvas(w, h),
    image = source.getContext('2d').createImageData(w, h)
  new Uint32Array(image.data.buffer).set(ref)
  source.getContext('2d').putImageData(image, 0, 0)
  const canvas = createCanvas(Math.round(width * scale), Math.round(height * scale)),
    ctx = canvas.getContext('2d')
  ctx.fillStyle = '#c9ced3'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, x, y, width, height, 0, 0, canvas.width, canvas.height)
  ctx.font = 'bold 13px sans-serif'
  const label = (text, px, py) => {
    ctx.fillStyle = '#fff'
    ctx.fillRect(px, py - 12, ctx.measureText(text).width + 6, 16)
    ctx.fillStyle = '#b0007a'
    ctx.fillText(text, px + 3, py + 1)
  }
  ctx.fillStyle = 'rgba(214, 0, 150, 0.6)'
  const lines = (from, length) =>
    Array.from({ length: Math.ceil(length / step) + 1 }, (_, i) => (Math.ceil(from / step) + i) * step).filter(
      (v) => v < from + length
    )
  for (const v of lines(x, width)) ctx.fillRect((v - x) * scale, 0, 1, canvas.height)
  for (const v of lines(y, height)) ctx.fillRect(0, (v - y) * scale, canvas.width, 1)
  for (const v of lines(y, height).slice(1)) label(String(v), 0, (v - y) * scale + 4)
  for (const v of lines(x, width)) label(String(v), (v - x) * scale + 1, 12)
  return canvas.toBuffer('image/png')
}
export function saveSplit(source, plan, out) {
  const { ref, w, h } = read(source)
  if (!Array.isArray(plan.parts)) throw Error('List the parts from back to front.')
  checkBudget(plan.parts.length, 'parts')
  checkSize(w, h, plan.parts.length)
  // The inside of a mouth is not in the picture. Draw it in one flat color.
  const extra = plan.parts.filter((p) => p.alternate),
    result = split(ref, w, h, { ...plan, parts: plan.parts.filter((p) => !p.alternate) })
  for (const p of extra)
    if (!/^#[0-9a-f]{6}$/i.test(p.color ?? '')) throw Error('Give ' + p.id + ' a #rrggbb color.')
  fs.mkdirSync(out)
  fs.mkdirSync(path.join(out, 'masks'))
  fs.mkdirSync(path.join(out, 'fills'))
  const write = (name, pixels) => {
    fs.writeFileSync(path.join(out, name), encode(w, h, pixels))
    return name
  }
  const found = new Map(result.layers.map((l) => [l.id, l]))
  const layers = plan.parts.map((part) => {
    const { id, role } = part,
      name = { id, ...(role ? { role } : {}) }
    if (part.alternate) {
      const paint = silhouette(part, w, h, part.color)
      return { ...name, alternate: write('fills/' + id + '.png', paint) }
    }
    const { mask, hidden } = found.get(id)
    return {
      ...name,
      ...(mask ? { mask: write('masks/' + id + '.png', mask) } : {}),
      ...(hidden ? { hidden: write('fills/' + id + '.png', hidden) } : {}),
    }
  })
  const background = result.paper.some(Boolean) ? { background: write('paper.png', result.paper) } : {}
  fs.writeFileSync(
    path.join(out, 'manifest.json'),
    JSON.stringify({ width: w, height: h, ...background, layers }, null, 2) + '\n'
  )
  fs.writeFileSync(path.join(out, 'check.png'), sheet(ref, w, h, result))
  return result
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, out, area] = process.argv.slice(2)
  if (!file || !out)
    throw Error('Use npm run split -- shapes.json parts-01, or --grid view.png [x,y,width,height]')
  if (file === '--grid') {
    if (fs.existsSync(out)) throw Error('Choose a new file for the grid.')
    fs.writeFileSync(out, grid(read('reference.png'), area?.split(',').map(Number)))
    process.exit()
  }
  const { layers } = saveSplit('reference.png', JSON.parse(fs.readFileSync(file, 'utf8')), out)
  for (const l of layers) console.log(l.id.padEnd(24), String(l.visible).padStart(9), 'visible', String(l.painted).padStart(9), 'painted')
  console.log('Look at ' + path.join(out, 'check.png') + '. Correct the shapes until every part is complete.')
}
