import { rehearse } from './dynamics.js'
import { coverage, findGaps, outline, painted } from './gaps.js'
// This runs in a fresh tab without the product UI or a reference picture.
import { IkiPlayer, landParts } from '@ikijs/engine'
import { loadIkiModel } from '@ikijs/format'
import { poseAt, duration } from './acting.js'

const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h })
window.openRig = async (source, viewHeight) => {
  const rig = loadIkiModel(source)
  if (!rig.textures.length || rig.textures.some((t) => !/^data:image\/png;base64,/i.test(t.source)))
    throw Error('Review requires embedded PNG artwork.')
  const scenePose = rehearse(rig, poseAt, duration)
  const { width, height } = rig.canvas
  const scale = Math.min(
    1,
    Math.min(2400 / Math.max(width, height), Math.sqrt(3100000 / (width * height)))
  )
  const v = canvas(Math.round(width * scale), Math.round(height * scale))
  document.body.append(v)
  // Six pixels at the size the audience sees. Smaller specks read as line texture.
  const least = 6 * (v.height / viewHeight) ** 2
  const player = new IkiPlayer(v)
  const load = await player.load(rig)
  if (load.superseded || load.failedTextures.length)
    throw Error('The model did not load all its textures.')
  const ids = new Set(rig.parameters.map((p) => p.id))
  const render = (values) => {
    for (const p of rig.parameters) player.setParameter(p.id, p.default)
    for (const [id, x] of Object.entries(values))
      if (ids.has('Param' + id)) player.setParameter('Param' + id, x)
    player.renderFrame()
  }
  const small = canvas(Math.max(16, Math.round((v.width * 180) / v.height)), 180)
  const g = small.getContext('2d', { willReadFrequently: true })
  function pixels() {
    g.fillStyle = '#fff'
    g.fillRect(0, 0, small.width, small.height)
    g.drawImage(v, 0, 0, small.width, small.height)
    return g.getImageData(0, 0, small.width, small.height).data
  }
  function change(a, b) {
    let changed = 0,
      total = 0
    for (let i = 0; i < a.length; i += 4) {
      const delta = Math.max(
        Math.abs(a[i] - b[i]),
        Math.abs(a[i + 1] - b[i + 1]),
        Math.abs(a[i + 2] - b[i + 2])
      )
      total += delta
      if (delta >= 10) changed++
    }
    return { changed, meanMaxDelta: +((4 * total) / a.length).toFixed(4) }
  }
  render({})
  const rest = pixels()
  if (!rest.some((x, i) => i % 4 !== 3 && x < 245)) throw Error('The rig produced a blank image.')
  // Look for background inside the character at full size. Thin slits vanish in a thumbnail.
  const gl = v.getContext('webgl2')
  function cover() {
    const rows = new Uint8Array(4 * v.width * v.height)
    gl.readPixels(0, 0, v.width, v.height, gl.RGBA, gl.UNSIGNED_BYTE, rows)
    return coverage(rows, v.width, v.height)
  }
  const covered = cover()
  const landed = (values) => {
    const known = Object.entries(values).map(([id, x]) => ['Param' + id, x])
    return landParts(rig, Object.fromEntries(known.filter(([id]) => ids.has(id))), rig.parts.map((p) => p.id))
  }
  const still = landed({})
  // How far a part has carried the paint at this point, in samples.
  function shift(id, [x, y], now) {
    const at = now.get(id),
      from = still.get(id)
    const mx = x / scale - width / 2,
      my = height / 2 - y / scale
    let near = 0,
      best = Infinity
    for (let i = 0; i < at.length; i += 2) {
      const d = (at[i] - mx) ** 2 + (at[i + 1] - my) ** 2
      if (d < best) [near, best] = [i, d]
    }
    return [(at[near] - from[near]) * scale, (from[near + 1] - at[near + 1]) * scale]
  }
  // Follow each point of the outline back with the part beside it. If the gap was
  // clear there at rest, it is an opening that was drawn and only travelled.
  // Returns the parts beside a tear, or nothing.
  function trace(gap, alpha, now) {
    const sides = new Map()
    let points = 0,
      torn = 0
    for (const { part, gap: [x, y] } of outline(gap, alpha, v.width, v.height)) {
      const id = player.hitTest(part[0] + 0.5, part[1] + 0.5)
      if (!id) continue
      const [dx, dy] = shift(id, part, now)
      sides.set(id, (sides.get(id) ?? 0) + 1)
      points++
      if (painted(covered, v.width, v.height, Math.round(x - dx), Math.round(y - dy))) torn++
    }
    return torn > points / 2 ? [...sides].sort((a, b) => b[1] - a[1]).map(([id]) => id) : null
  }
  // With more than eight gaps in a frame, drop the drawn openings here, so that
  // many of them cannot hide a tear: a gap that was clear all over at rest, then
  // one that traces back to a clear spot. Tracing takes time, so only the 24
  // largest are traced. `more` counts the ones that nobody looked at.
  const gaps = (values) => {
    const alpha = cover(),
      all = findGaps(alpha, covered, v.width, v.height, least),
      open = all.length > 8 ? all.filter((gap) => gap.covered > 0) : all,
      now = open.length > 8 ? landed(values) : null,
      kept = now ? open.slice(0, 24).filter((gap) => trace(gap, alpha, now)) : open
    return {
      gaps: kept.map(({ size, box, covered }) => ({ size, box, covered })),
      more: Math.max(0, open.length - 24),
    }
  }
  window.capturePose = (values) => {
    render(values)
    const found = gaps(values)
    return { png: v.toDataURL('image/png').split(',')[1], ...change(rest, pixels()), ...found }
  }
  // Open one gap again. Name the parts beside it, or return nothing for a natural opening.
  window.openGap = (pose, box) => {
    const shot = () => v.toDataURL('image/png').split(',')[1]
    const values = typeof pose === 'number' ? scenePose(pose) : pose
    render(values)
    const alpha = cover()
    const gap = findGaps(alpha, covered, v.width, v.height, least).find((g) => g.box.join() === box.join())
    const parts = gap && trace(gap, alpha, landed(values))
    if (!parts) return null
    const mark = canvas(v.width, v.height),
      g = mark.getContext('2d')
    g.drawImage(v, 0, 0)
    g.fillStyle = '#ff0a78'
    for (const i of gap.samples) g.fillRect(i % v.width, Math.floor(i / v.width), 1, 1)
    return {
      parts,
      seen: shot(),
      marked: mark.toDataURL('image/png').split(',')[1],
    }
  }
  // Every trial sees exactly the same ten seconds. Keep every consecutive
  // measurement and twenty full-motion samples, including short blinks.
  window.captureMotion = (soles) => {
    const floor = soles && { box: soles, compared: 0, changed: [], empty: false }
    function solePixels() {
      const [x, y, w, h] = soles.map((v) => Math.round(v * scale))
      const image = canvas(Math.max(1, w), Math.max(1, h))
      const g = image.getContext('2d')
      g.drawImage(v, -x, -y)
      if (!floor.compared)
        floor.empty = !g
          .getImageData(0, 0, image.width, image.height)
          .data.some((n, i) => i % 4 === 3 && n > 0)
      return image.toDataURL('image/png')
    }
    render({})
    const planted = soles && solePixels()
    const frames = [],
      checks = [],
      open = []
    const shots = new Set([0, 6, 11, 16, 20, 21, 25, 28, 32, 38, 45, 50, 56, 64, 68, 74, 79, 83, 91, 98])
    let last
    for (let i = 0; i <= 100; i++) {
      const t = (i * duration) / 100
      const values = scenePose(t)
      render(values)
      if (floor) {
        floor.compared++
        if (solePixels() !== planted) floor.changed.push(t)
      }
      const found = gaps(values)
      if (found.gaps.length || found.more) open.push({ time: t, ...found })
      const current = pixels()
      if (last) checks.push({ time: t, ...change(last, current) })
      if (shots.has(i)) {
        const thumb = canvas(Math.round((485 * v.width) / v.height), 485)
        const c = thumb.getContext('2d')
        c.fillStyle = 'white'
        c.fillRect(0, 0, thumb.width, thumb.height)
        c.drawImage(v, 0, 0, thumb.width, thumb.height)
        frames.push({ time: t, png: thumb.toDataURL('image/png').split(',')[1] })
      }
      last = current
    }
    return { checks, frames, floor, open }
  }
  window.nearPeaks = (times) =>
    times.flatMap((t) =>
      [-0.15, -0.1, -0.05, 0, 0.05].map((offset) => {
        const time = Math.max(0, Math.min(duration, t + offset))
        render(scenePose(time))
        const thumb = canvas(Math.round((490 * v.width) / v.height), 490)
        const c = thumb.getContext('2d')
        c.fillStyle = 'white'
        c.fillRect(0, 0, thumb.width, thumb.height)
        c.drawImage(v, 0, 0, thumb.width, thumb.height)
        return { time, png: thumb.toDataURL('image/png').split(',')[1] }
      })
    )
  return {
    width: v.width,
    height: v.height,
    modelSize: rig.canvas,
    parts: rig.parts.length,
    controls: [...ids],
  }
}
