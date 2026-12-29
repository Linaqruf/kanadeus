// Cut one picture into the exact masks and hidden paint of a cutout stack.
// The artist describes complete shapes from back to front, like paper cutouts.
// This tool decides who is visible, moves rough edges to the drawn ones and
// continues each part below the ones in front of it.
import fs from 'node:fs'
import path from 'node:path'
import { createCanvas, Path2D } from '@napi-rs/canvas'
import { checkBudget, checkSize, pngSize } from '../src/rig.js'
import { decode, encode } from './pixels.mjs'
import { started } from './entry.mjs'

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
// The visible paint that hangs together with a sample where test is true.
function touching(ref, w, h, test) {
  const seen = new Uint8Array(w * h),
    stack = new Int32Array(w * h)
  let top = 0
  for (let i = 0; i < seen.length; i++)
    if (ref[i] >>> 24 && test(i)) {
      seen[i] = 1
      stack[top++] = i
    }
  while (top) {
    const i = stack[--top],
      x = i % w
    for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w])
      if (j >= 0 && j < seen.length && !seen[j] && ref[j] >>> 24) {
        seen[j] = 1
        stack[top++] = j
      }
  }
  return seen
}
// Grow the certain areas through the uncertain rim. Crossing a drawn edge is
// expensive, so they meet there. Ink is cheaper for the part in front.
function claim(ref, w, h, owner, near, rank) {
  const paper = rank.length - 1,
    cost = new Float32Array(owner.length).fill(Infinity),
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
        if (j < 0 || j >= owner.length || done[j] || (near[me] && !near[me][j])) continue
        // Empty ground is certain. Paint that touches it belongs to a part,
        // also where the rough shape stops short of the drawn outline. Its
        // color says nothing: an empty sample reads as black.
        if (me === paper && !(ref[i] >>> 24) && ref[j] >>> 24) continue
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
// The paint right beside a line, continued below it. A shadow that falls across
// a brow is there too, unlike in the calm color of the whole face.
function beside(ref, w, h, core, test) {
  let x0 = w,
    y0 = h,
    x1 = -1,
    y1 = -1
  for (let i = 0; i < core.length; i++) {
    if (!core[i] && !test(i)) continue
    x0 = Math.min(x0, i % w)
    x1 = Math.max(x1, i % w)
    y0 = Math.min(y0, Math.floor(i / w))
    y1 = Math.max(y1, Math.floor(i / w))
  }
  const W = x1 - x0 + 1,
    H = y1 - y0 + 1,
    away = depth((j) => !core[(y0 + Math.floor(j / W)) * w + x0 + (j % W)], W, H, 4),
    rgb = new Float32Array(W * H * 3),
    known = new Uint8Array(W * H)
  for (let j = 0; j < known.length; j++) {
    const i = (y0 + Math.floor(j / W)) * w + x0 + (j % W)
    if (away[j] < 4 || !test(i)) continue
    known[j] = 1
    for (let c = 0; c < 3; c++) rgb[j * 3 + c] = (ref[i] >>> (8 * c)) & 255
  }
  if (!known.includes(1)) return null
  spread(rgb, known, W, H)
  const out = new Float32Array(w * h * 3)
  for (let j = 0; j < known.length; j++) {
    const i = (y0 + Math.floor(j / W)) * w + x0 + (j % W)
    for (let c = 0; c < 3; c++) out[i * 3 + c] = rgb[j * 3 + c]
  }
  return out
}
// Continue a drawn line below the parts in front. Cut it into slices across its
// long side. Where a slice is free, it shows the course, width and colors of the
// line. In between, a smooth curve joins both sides with the slices around it.
function follow(ref, w, h, owner, shape, k, paper) {
  let count = 0,
    mx = 0,
    my = 0
  for (let i = 0; i < owner.length; i++)
    if (owner[i] === k) {
      count++
      mx += i % w
      my += Math.floor(i / w)
    }
  if (count < 12) return
  mx /= count
  my /= count
  let xx = 0,
    xy = 0,
    yy = 0
  for (let i = 0; i < owner.length; i++)
    if (owner[i] === k) {
      const x = (i % w) - mx,
        y = Math.floor(i / w) - my
      xx += x * x
      xy += x * y
      yy += y * y
    }
  const turn = Math.atan2(2 * xy, xx - yy) / 2,
    ux = Math.cos(turn),
    uy = Math.sin(turn)
  const along = (i) => ((i % w) - mx) * ux + (Math.floor(i / w) - my) * uy,
    across = (i) => (Math.floor(i / w) - my) * ux - ((i % w) - mx) * uy
  let from = Infinity,
    to = -Infinity,
    low = Infinity,
    high = -Infinity
  for (let i = 0; i < owner.length; i++) {
    if (!shape[i]) continue
    from = Math.min(from, along(i))
    to = Math.max(to, along(i))
    low = Math.min(low, across(i))
    high = Math.max(high, across(i))
  }
  from = Math.floor(from)
  to = Math.ceil(to)
  const at = (u, v) => {
    const x = Math.round(mx + u * ux - v * uy),
      y = Math.round(my + u * uy + v * ux)
    return x < 0 || y < 0 || x >= w || y >= h ? -1 : y * w + x
  }
  const color = (u, v) => {
    const x = Math.max(0, Math.min(w - 1.001, mx + u * ux - v * uy)),
      y = Math.max(0, Math.min(h - 1.001, my + u * uy + v * ux)),
      X = Math.floor(x),
      Y = Math.floor(y),
      a = x - X,
      b = y - Y,
      s = (i, c) => (ref[i] >>> (8 * c)) & 255,
      i = Y * w + X
    return [0, 1, 2].map((c) => (s(i, c) * (1 - a) + s(i + 1, c) * a) * (1 - b) + (s(i + w, c) * (1 - a) + s(i + w + 1, c) * a) * b)
  }
  // A slice counts when the line crosses it once, with free paint on both sides.
  // A ring or a fork has no single course, so it stays as it is.
  const slices = []
  let forks = 0
  for (let u = from; u <= to; u++) {
    let first,
      last,
      seen = 0
    for (let v = Math.floor(low) - 3; v <= high + 3; v += 0.5)
      if (owner[at(u, v)] === k) {
        first ??= v
        last = v
        seen++
      }
    if (!seen) continue
    let free = true,
      apart = 0
    for (let v = first - 2; v <= last + 2; v += 0.5) {
      const o = owner[at(u, v)]
      if (o === undefined || (o > k && o !== paper)) free = false
      else if (o !== k && v > first && v < last) apart++
    }
    if (apart > 2) forks++
    else if (free) slices.push({ u, mid: (first + last) / 2, half: (last - first) / 2 + 0.25 })
  }
  if (slices.length < 4 || forks > slices.length / 4) return
  // How much the whole line bends. A short piece alone says too little about it.
  const moment = (p, f) => slices.reduce((a, s) => a + ((s.u - from) / (to - from)) ** p * f(s), 0),
    [s0, s1, s2, s3, s4] = [0, 1, 2, 3, 4].map((p) => moment(p, () => 1)),
    [t0, t1, t2] = [0, 1, 2].map((p) => moment(p, (s) => s.mid)),
    det = s0 * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s2 * s3) + s2 * (s1 * s3 - s2 * s2),
    bend =
      Math.abs(det) > 1e-9
        ? (s0 * (s2 * t2 - t1 * s3) - s1 * (s1 * t2 - t1 * s2) + t0 * (s1 * s3 - s2 * s2)) / det / (to - from) ** 2
        : 0
  // The course beside a gap, from the free slices next to it. Positions are only
  // known to half a pixel, so take the direction from a longer stretch.
  const steps = 16,
    stretch = Math.max(24, 8 * slices.map((s) => s.half).sort((a, b) => a - b)[slices.length >> 1])
  const edge = (side, end) => {
    const list = side.slice(0, 8),
      n = list.length,
      far = side.filter((s) => Math.abs(s.u - end.u) <= stretch).map((s) => [s.u - end.u, s.mid - bend * (s.u - end.u) ** 2]),
      mu = far.reduce((a, [u]) => a + u, 0) / far.length,
      mv = far.reduce((a, [, v]) => a + v, 0) / far.length,
      span = far.reduce((a, [u]) => a + (u - mu) ** 2, 0),
      slope = span ? far.reduce((a, [u, v]) => a + (u - mu) * (v - mv), 0) / span : 0
    const colors = Array.from({ length: steps + 1 }, (_, j) => {
      const sum = [0, 0, 0]
      for (const s of list) color(s.u, s.mid + s.half * ((2 * j) / steps - 1)).forEach((v, c) => (sum[c] += v / n))
      return sum
    })
    return {
      u: end.u,
      mid: mv - slope * mu,
      slope,
      half: list.reduce((a, s) => a + s.half, 0) / n,
      colors,
    }
  }
  const before = (j) => edge(slices.slice(0, j + 1).reverse(), slices[j]),
    after = (j) => edge(slices.slice(j), slices[j]),
    gaps = []
  for (let j = 1; j < slices.length; j++)
    if (slices[j].u - slices[j - 1].u > 1) gaps.push({ a: before(j - 1), b: after(j) })
  // An open end runs on to the end of the rough shape and narrows there.
  gaps.push({ b: after(0) }, { a: before(slices.length - 1) })
  const out = new Uint32Array(owner.length)
  for (let i = 0; i < out.length; i++) {
    if (owner[i] <= k || owner[i] === paper || ref[i] >>> 24 !== 255) continue
    const u = along(i),
      v = across(i)
    if (u < from || u > to || v < low - 40 || v > high + 40) continue
    const gap = gaps.find(({ a, b }) => (!a || u > a.u) && (!b || u < b.u))
    if (!gap) continue
    const { a, b } = gap
    let mid, half, t
    if (a && b) {
      const d = b.u - a.u
      t = (u - a.u) / d
      mid =
        (2 * t ** 3 - 3 * t ** 2 + 1) * a.mid +
        (t ** 3 - 2 * t ** 2 + t) * d * a.slope +
        (3 * t ** 2 - 2 * t ** 3) * b.mid +
        (t ** 3 - t ** 2) * d * b.slope
      half = a.half + (b.half - a.half) * t
    } else {
      const e = a ?? b,
        left = a ? to - u : u - from
      if (!shape[i]) continue
      t = a ? 0 : 1
      mid = e.mid + (u - e.u) * e.slope + (u - e.u) ** 2 * bend
      half = e.half * Math.min(1, Math.sqrt(left / (e.half * 4)))
    }
    if (Math.abs(v - mid) > half) continue
    const p = ((v - mid) / half + 1) * (steps / 2),
      j = Math.min(steps - 1, Math.floor(p)),
      pick = (e, c) => e.colors[j][c] + (e.colors[j + 1][c] - e.colors[j][c]) * (p - j)
    let value = 255 << 24
    for (let c = 0; c < 3; c++)
      value |= Math.round((a ? pick(a, c) * (b ? 1 - t : 1) : 0) + (b ? pick(b, c) * (a ? t : 1) : 0)) << (8 * c)
    out[i] = value >>> 0
  }
  return out
}
// Every id names files in the output folder, alternates too. Folders on
// Windows ignore case, so two ids that differ only in case would collide.
function checkIds(parts) {
  const ids = new Set()
  for (const part of parts) {
    if (!part || typeof part !== 'object') throw Error('Describe every part as an object with an id.')
    const { id, color, ink, alternate } = part
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id) || ids.has(id.toLowerCase()))
      throw Error('Give every part a unique id of letters, digits, _ and -. Check ' + id + '.')
    if (color != null && !/^#[0-9a-f]{6}$/i.test(color)) throw Error('Use a #rrggbb color for ' + id + '.')
    if (ink != null && typeof ink !== 'boolean') throw Error('Use true or false for the ink of ' + id + '.')
    if (alternate != null && typeof alternate !== 'boolean') throw Error('Use true or false for the alternate of ' + id + '.')
    ids.add(id.toLowerCase())
  }
}
export function split(ref, w, h, { parts, slack = Math.max(3, Math.round(Math.max(w, h) / 110)) }) {
  if (!Array.isArray(parts) || parts.length < 2) throw Error('Describe at least two parts from back to front.')
  if (parts.length > 200) throw Error('Describe up to 200 parts.')
  checkIds(parts)
  for (const v of [slack, ...parts.map((p) => p.slack ?? slack)])
    if (!Number.isInteger(v) || v < 1 || v > 60) throw Error('Use a slack from 1 to 60 pixels.')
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
  // On an empty ground, paint that touches a shape is hardly ground, even
  // where it lies beyond the rough edge. Only paint apart from every shape,
  // such as a speck or a cast shadow on its own, can be paper.
  const joined = ref.some((v) => !(v >>> 24)) ? touching(ref, w, h, (i) => top[i] !== paper || loose[i]) : null
  if (joined) for (let i = 0; i < n; i++) if (joined[i] && owner[i] === paper) owner[i] = unknown
  const rank = [...parts.map((_, k) => (k + 1) / paper), 0]
  claim(ref, w, h, owner, near, rank)
  let beyond = 0
  if (joined) {
    // What is still open lies too far out for any part. Give it to the part
    // it touches instead of leaving a rim of it behind on the paper.
    for (let i = 0; i < n; i++)
      if (owner[i] === unknown) joined[i] && top[i] === paper ? beyond++ : (owner[i] = top[i])
    claim(ref, w, h, owner, near.map(() => null), rank)
    for (let i = 0; i < n; i++) if (owner[i] === unknown) beyond--
  }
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
  const bare = new Float32Array(n * 3),
    under = new Uint8Array(n).fill(unknown),
    continued = new Map(),
    // The part below all lines. A line in front may cross one behind it, and
    // a line has no calm color to compare with.
    base = owner.slice()
  parts.forEach(({ id, ink }, k) => {
    if (!ink) return
    const values = []
    for (let i = 0; i < n; i++)
      if (shapes[k][i] && owner[i] < k) values.push(contrast(i, base[i]))
    values.sort((a, b) => a - b)
    const strong = values[Math.floor(values.length * 0.98)] ?? 0
    if (strong < 24) throw Error('No ink stands out inside ' + id + '. Check its shape.')
    const core = new Uint8Array(n)
    for (let i = 0; i < n; i++) if (shapes[k][i] && owner[i] < k && contrast(i, base[i]) > strong * 0.45) core[i] = 1
    // Follow the strong core outwards into its soft edge. Compare with the paint
    // right beside the line, or a brow takes the shaded skin around it along.
    const ground = beside(ref, w, h, core, (i) => shapes[k][i] && owner[i] < k && owner[i] === base[i])
    const off = (i, c) => ((ref[i] >>> (8 * c)) & 255) - ground[i * 3 + c]
    const way = [0, 0, 0]
    if (ground) for (let i = 0; i < n; i++) if (core[i]) for (let c = 0; c < 3; c++) way[c] += off(i, c)
    const length = Math.hypot(...way) || 1
    // Only a change towards the ink belongs to the line. The last ring takes the
    // faint tint of its rim, which would stay behind as a pale copy.
    const belongs = (i, ring) => {
      if (!ground) return ring < 3 && contrast(i, base[i]) > Math.max(10, strong * 0.1)
      if (ring === 3) return [0, 1, 2].some((c) => Math.abs(off(i, c)) > 5)
      return way.reduce((a, v, c) => a + (v / length) * off(i, c), 0) > Math.max(10, strong * 0.1)
    }
    for (let ring = 0; ring < 4; ring++) {
      const more = []
      for (let i = 0; i < n; i++) {
        if (core[i] || !shapes[k][i] || owner[i] >= k || !belongs(i, ring)) continue
        const x = i % w
        if ((x && core[i - 1]) || (x < w - 1 && core[i + 1]) || core[i - w] || core[i + w]) more.push(i)
      }
      for (const i of more) core[i] = 1
    }
    for (let i = 0; i < n; i++) {
      if (!core[i]) continue
      if (ground) {
        under[i] = base[i]
        for (let c = 0; c < 3; c++) bare[i * 3 + c] = ground[i * 3 + c]
      }
      owner[i] = k
    }
  })
  // Only now is it known which samples of a line the parts in front leave free.
  parts.forEach(({ ink }, k) => {
    if (ink) continued.set(k, follow(ref, w, h, owner, shapes[k], k, paper))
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
      } else if (ink) {
        const line = continued.get(k)?.[i]
        if (!line) continue
        hidden[i] = line
        painted++
      } else if (shapes[k][i] && owner[i] !== paper && owner[i] > k && ref[i] >>> 24 === 255) {
        // Only paint below a part in front. Everything else is original.
        const from = under[i] === k ? bare : paint,
          o = from.length === 3 ? 0 : i * 3
        hidden[i] = ((255 << 24) | (from[o + 2] << 16) | (from[o + 1] << 8) | from[o]) >>> 0
        painted++
      }
    }
    if (!visible && !painted) throw Error('Nothing of ' + id + ' is visible or painted. Check its shape and order.')
    return { id, role, visible, painted, mask: visible && mask, hidden: painted && hidden }
  })
  return { layers, owner, beyond, paper: ref.map((v, i) => (owner[i] === paper && v >>> 24 ? v : 0)) }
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
  if (fs.existsSync(out)) throw Error('Choose a new folder for the parts.')
  const { ref, w, h } = read(source)
  if (!Array.isArray(plan.parts)) throw Error('List the parts from back to front.')
  checkBudget(plan.parts.length, 'parts')
  checkSize(w, h, plan.parts.length)
  checkIds(plan.parts)
  // The inside of a mouth is not in the picture. Draw it in one flat color.
  const fills = new Map()
  for (const part of plan.parts.filter((p) => p.alternate)) {
    if (!/^#[0-9a-f]{6}$/i.test(part.color ?? '')) throw Error('Give ' + part.id + ' a #rrggbb color.')
    const paint = silhouette(part, w, h, part.color)
    if (!paint.some((v) => v >>> 24)) throw Error('Nothing of ' + part.id + ' lies inside the picture. Check its shape.')
    fills.set(part.id, paint)
  }
  const result = split(ref, w, h, { ...plan, parts: plan.parts.filter((p) => !p.alternate) })
  // Encode everything first. A failed run then leaves no folder that blocks the next one.
  const files = new Map()
  const write = (name, pixels) => {
    files.set(name, encode(w, h, pixels))
    return name
  }
  const found = new Map(result.layers.map((l) => [l.id, l]))
  const layers = plan.parts.map((part) => {
    const { id, role } = part,
      name = { id, ...(role ? { role } : {}) }
    if (part.alternate) return { ...name, alternate: write('fills/' + id + '.png', fills.get(id)) }
    const { mask, hidden } = found.get(id)
    return {
      ...name,
      ...(mask ? { mask: write('masks/' + id + '.png', mask) } : {}),
      ...(hidden ? { hidden: write('fills/' + id + '.png', hidden) } : {}),
    }
  })
  const background = result.paper.some(Boolean) ? { background: write('paper.png', result.paper) } : {}
  files.set('manifest.json', JSON.stringify({ width: w, height: h, ...background, layers }, null, 2) + '\n')
  files.set('check.png', sheet(ref, w, h, result))
  fs.mkdirSync(out)
  try {
    fs.mkdirSync(path.join(out, 'masks'))
    fs.mkdirSync(path.join(out, 'fills'))
    for (const [name, data] of files) fs.writeFileSync(path.join(out, name), data)
  } catch (error) {
    fs.rmSync(out, { recursive: true, force: true })
    throw error
  }
  // On an empty ground, visible paint outside every part is not in the rig.
  const transparent = ref.some((v) => !(v >>> 24))
  result.stray = transparent ? result.paper.reduce((a, v) => a + (v ? 1 : 0), 0) : 0
  return result
}
if (started(import.meta.url)) {
  const [file, out, area] = process.argv.slice(2)
  if (!file || !out)
    throw Error('Use npm run split -- shapes.json parts-01, or --grid view.png [x,y,width,height]')
  if (file === '--grid') {
    if (fs.existsSync(out)) throw Error('Choose a new file for the grid.')
    fs.writeFileSync(out, grid(read('reference.png'), area?.split(',').map(Number)))
    process.exit()
  }
  const { layers, stray, beyond } = saveSplit('reference.png', JSON.parse(fs.readFileSync(file, 'utf8')), out)
  for (const l of layers) console.log(l.id.padEnd(24), String(l.visible).padStart(9), 'visible', String(l.painted).padStart(9), 'painted')
  if (beyond)
    console.log(beyond + ' visible samples lay beyond the rough shapes and joined the part they touch. Check those edges.')
  if (stray)
    console.log(stray + ' visible samples touch no shape and stay in ' + path.join(out, 'paper.png') + '. Extend a shape if they belong to the character.')
  console.log('Look at ' + path.join(out, 'check.png') + '. Correct the shapes until every part is complete.')
}
