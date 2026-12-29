// Double a small picture without losing drawn details. Reduced to half, the result shows the source again.
import fs from 'node:fs'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { checkSize, pngSize } from '../src/rig.js'
import { decode, encode } from './pixels.mjs'
import { started } from './entry.mjs'

const rounds = 12
// Color premultiplied with alpha, so transparent samples never bleed into an edge.
function planes(px) {
  const out = [0, 1, 2, 3].map(() => new Float32Array(px.length))
  for (let i = 0; i < px.length; i++) {
    const a = px[i] >>> 24
    out[3][i] = a
    for (let c = 0; c < 3; c++) out[c][i] = (((px[i] >>> (8 * c)) & 255) * a) / 255
  }
  return out
}
function pixels(list) {
  const out = new Uint32Array(list[0].length)
  for (let i = 0; i < out.length; i++) {
    const a = Math.round(list[3][i])
    let v = a << 24
    if (a) for (let c = 0; c < 3; c++) v |= Math.min(255, Math.round((list[c][i] * 255) / a)) << (8 * c)
    out[i] = v >>> 0
  }
  return out
}
// The darkest and brightest straight color among the clearly visible source samples around each one. Premultiplied
// color and alpha bounded apart let a soft edge come out darker than all of them once divided by a smaller alpha.
function colorBounds(px, w, h, room) {
  const low = [0, 1, 2].map(() => new Float32Array(px.length).fill(0)),
    high = [0, 1, 2].map(() => new Float32Array(px.length).fill(255))
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let c = 0; c < 3; c++) {
        let a = Infinity,
          b = -Infinity
        for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++)
          for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) {
            const s = px[v * w + u]
            // Straight color under a nearly clear sample is rounding noise.
            if (s >>> 24 < 8) continue
            const value = (s >>> (8 * c)) & 255
            a = Math.min(a, value)
            b = Math.max(b, value)
          }
        // Nothing visible around: the alpha bound already keeps the sample invisible.
        if (a > b) continue
        low[c][y * w + x] = Math.max(0, a - (b - a) * room)
        high[c][y * w + x] = Math.min(255, b + (b - a) * room)
      }
  return { low, high }
}
// Cubic weights for a sample a quarter pixel beside its source.
const cubic = [1.75, 0.75, 0.25, 1.25].map((t) =>
  t < 1 ? 1.25 * t ** 3 - 2.25 * t ** 2 + 1 : -0.75 * (t ** 3 - 5 * t ** 2 + 8 * t - 4)
)
function grow(src, w, h) {
  const wide = new Float32Array(w * 2 * h),
    out = new Float32Array(w * h * 4),
    at = (v, n) => Math.max(0, Math.min(n - 1, v))
  const line = (from, start, step, to, begin, stride, n) => {
    for (let i = 0; i < n * 2; i++) {
      const side = i & 1 ? -1 : 1
      let sum = 0
      for (let k = 0; k < 4; k++) sum += cubic[k] * from[start + at((i >> 1) + side * (k - 2), n) * step]
      to[begin + i * stride] = sum
    }
  }
  for (let y = 0; y < h; y++) line(src, y * w, 1, wide, y * w * 2, 1, w)
  for (let x = 0; x < w * 2; x++) line(wide, x, w * 2, out, x, w * 2, h)
  return out
}
// Average by covered area, for any smaller size.
function shrink(src, W, H, w, h) {
  const spans = (N, n) =>
    Array.from({ length: n }, (_, i) => {
      const a = (i * N) / n,
        b = ((i + 1) * N) / n,
        list = []
      for (let j = Math.floor(a); j < Math.min(N, Math.ceil(b - 1e-9)); j++)
        list.push([j, ((Math.min(b, j + 1) - Math.max(a, j)) * n) / N])
      return list
    })
  const narrow = new Float32Array(w * H),
    out = new Float32Array(w * h)
  spans(W, w).forEach((span, x) => {
    for (let y = 0; y < H; y++) for (const [j, part] of span) narrow[y * w + x] += src[y * W + j] * part
  })
  spans(H, h).forEach((span, y) => {
    for (const [j, part] of span) for (let x = 0; x < w; x++) out[y * w + x] += narrow[j * w + x] * part
  })
  return out
}
// The darkest and brightest source sample around each one.
function bounds(src, w, h, room) {
  const low = new Float32Array(src.length),
    high = new Float32Array(src.length)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let a = Infinity,
        b = -Infinity
      for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++)
        for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) {
          a = Math.min(a, src[v * w + u])
          b = Math.max(b, src[v * w + u])
        }
      low[y * w + x] = Math.max(0, a - (b - a) * room)
      high[y * w + x] = Math.min(255, b + (b - a) * room)
    }
  return [low, high]
}
export function enlarge(px, w, h, other) {
  const W = w * 2,
    H = h * 2,
    source = planes(px)
  let start = source.map((p) => grow(p, w, h)),
    changed
  if (other) {
    if (other.w < W || other.h < H || Math.abs((other.w * h) / (other.h * w) - 1) > 0.01)
      throw Error(`Supply the other enlargement with the same framing and at least ${W} × ${H} pixels.`)
    start = planes(other.px).map((p) => shrink(p, other.w, other.h, W, H))
    // What the other program changed becomes visible at the size of the source.
    let total = 0,
      count = 0,
      most = 0,
      place = 0
    const small = start.map((p) => shrink(p, W, H, w, h))
    for (let i = 0; i < px.length; i++) {
      const off = Math.max(...source.map((p, c) => Math.abs(small[c][i] - p[i])))
      total += off
      if (off > 16) count++
      if (off > most) [most, place] = [off, i]
    }
    if (total / px.length > 24)
      throw Error('The other enlargement does not match the source. Use the same framing, colors and transparency.')
    changed = { share: count / px.length, most: Math.round(most), at: [place % w, Math.floor(place / w)] }
  }
  // Add what is still missing at the size of the source, and stay between the neighboring source samples.
  // Otherwise the correction draws a halo beside every line. A sharper start gets a little more room.
  // Alpha first: color is bounded in straight values, which needs the alpha it will be shown with.
  const result = [],
    straight = colorBounds(px, w, h, other ? 0.15 : 0)
  for (const c of [3, 0, 1, 2]) {
    const src = source[c],
      big = start[c],
      [low, high] = bounds(src, w, h, other ? 0.15 : 0)
    for (let round = 0; round < rounds; round++) {
      const half = shrink(big, W, H, w, h)
      const missing = grow(src.map((v, i) => v - half[i]), w, h)
      for (let y = 0, i = 0; y < H; y++)
        for (let x = 0; x < W; x++, i++) {
          const j = (y >> 1) * w + (x >> 1)
          let a = low[j],
            b = high[j]
          if (c < 3) {
            // Premultiplied color that shows a straight color no darker or brighter than the source around it.
            const alpha = result[3][i] / 255,
              sa = straight.low[c][j] * alpha,
              sb = straight.high[c][j] * alpha
            if (Math.max(a, sa) <= Math.min(b, sb)) [a, b] = [Math.max(a, sa), Math.min(b, sb)]
            else [a, b] = [sa, sb]
          }
          big[i] = Math.max(a, Math.min(b, big[i] + missing[i]))
        }
    }
    result[c] = big
  }
  for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) result[c][i] = Math.min(result[c][i], result[3][i])
  const out = pixels(result)
  let sum = 0,
    worst = 0
  const half = planes(out).map((p) => shrink(p, W, H, w, h))
  for (let i = 0; i < px.length; i++) {
    const off = Math.max(...source.map((p, c) => Math.abs(half[c][i] - p[i])))
    sum += off
    worst = Math.max(worst, off)
  }
  return { width: W, height: H, px: out, mean: sum / px.length, worst, changed }
}

// The samples as the studio and the review show them. A picture with a color profile is converted to sRGB, the same way
// for the source and for the other enlargement. The cutout tools read raw samples and write none of these chunks, so a
// tagged enlargement would look like the source here and different in every layer cut from it.
function tagged(b) {
  const seen = new Set()
  for (let i = 8; i + 12 <= b.length; i += 12 + b.readUInt32BE(i)) seen.add(b.toString('ascii', i + 4, i + 8))
  // As in the PNG specification: a profile or cICP wins, and an sRGB chunk makes gAMA and cHRM moot.
  return seen.has('iCCP') || seen.has('cICP') || (!seen.has('sRGB') && (seen.has('gAMA') || seen.has('cHRM')))
}
async function managed(b) {
  const image = await loadImage(b),
    size = [image.width, image.height]
  if (Math.max(...size) > 16384) throw Error('Use another enlargement with up to 16384 pixels per side.')
  const g = createCanvas(...size).getContext('2d')
  g.drawImage(image, 0, 0)
  const { data } = g.getImageData(0, 0, ...size)
  return { px: new Uint32Array(data.buffer, data.byteOffset, data.length / 4), w: size[0], h: size[1] }
}

if (started(import.meta.url)) {
  const [file, out, extra, more] = process.argv.slice(2)
  if (!out || more) throw Error('Use npm run enlarge -- picture.png picture-2x.png [other-enlargement.png]')
  if (fs.existsSync(out)) throw Error('Choose a new file name. ' + out + ' already exists.')
  const b = fs.readFileSync(file),
    [w, h] = pngSize(new DataView(b.buffer, b.byteOffset, b.length), 1)
  checkSize(w * 2, h * 2)
  // Only a starting point, and often four times as large. It may exceed the size of a layer.
  const other = extra && (await managed(fs.readFileSync(extra)))
  // Decoded first even when converted, so an unsupported file is refused the same way.
  let source = decode(b, w, h)
  if (tagged(b)) {
    source = (await managed(b)).px
    console.log('The source has a color profile. Converted to sRGB, the enlargement carries none.')
  }
  const { width, height, px, mean, worst, changed } = enlarge(source, w, h, other)
  fs.writeFileSync(out, encode(width, height, px))
  if (changed?.share)
    console.log(
      `${extra} changed ${(changed.share * 100).toFixed(1)} % of the source samples, most by ${changed.most} of 255 near ${changed.at}. Corrected.` +
        // Chosen by eye: a gentle enlargement stayed near 1 %, one that redrew lines was above 2 %.
        (changed.share > 0.02 ? ' That is a lot. Look for doubled lines, or run it without ' + extra + '.' : '')
    )
  console.log(
    `Saved ${out} · ${width} × ${height}. Reduced to half it differs from the source by ${mean.toFixed(2)} of 255 on average, at most ${Math.round(worst)}.`
  )
}
