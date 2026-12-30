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
  // A part without a mesh is one rectangle.
  const triangles = new Map(rig.parts.map((p) => [p.id, p.mesh?.indices ?? [0, 1, 2, 1, 2, 3]]))
  const place = ([x, y]) => [(x + 0.5) / scale - width / 2, height / 2 - (y + 0.5) / scale]
  // Where a sample was at rest, carried back by the triangle of the part that lies under `on`.
  // `inside` is below zero if the part has no triangle there.
  function atRest(id, on, sample, now) {
    const at = now.get(id),
      from = still.get(id),
      corners = triangles.get(id),
      [px, py] = place(on),
      [qx, qy] = place(sample)
    let inside = -Infinity,
      rest = sample
    for (let i = 0; i < corners.length && inside < 0; i += 3) {
      const [a, b, c] = [2 * corners[i], 2 * corners[i + 1], 2 * corners[i + 2]]
      const [ux, uy, vx, vy] = [at[b] - at[a], at[b + 1] - at[a + 1], at[c] - at[a], at[c + 1] - at[a + 1]]
      const area = ux * vy - uy * vx
      if (!area) continue
      const share = (x, y) => {
        const s = ((x - at[a]) * vy - (y - at[a + 1]) * vx) / area,
          t = ((y - at[a + 1]) * ux - (x - at[a]) * uy) / area
        return [1 - s - t, s, t]
      }
      // Paint on the rim of a mesh can miss it by a hair, so take the nearest triangle.
      const least = Math.min(...share(px, py))
      if (least <= inside) continue
      inside = least
      const [r, s, t] = share(qx, qy)
      rest = [
        Math.floor((r * from[a] + s * from[b] + t * from[c] + width / 2) * scale),
        Math.floor((height / 2 - r * from[a + 1] - s * from[b + 1] - t * from[c + 1]) * scale),
      ]
    }
    return { rest, inside }
  }
  // Follow the outline of a gap back to rest with the parts beside it. If the gap was clear there, it is an
  // opening that was drawn and only travelled. Often every part that reaches a point agrees, which needs no
  // drawing. The other points stay open. Returns nothing for an opening.
  function follow(gap, alpha, now) {
    const points = outline(gap, alpha, v.width, v.height),
      open = []
    let torn = 0,
      clear = 0
    for (const point of points) {
      const were = new Set()
      for (const id of now.keys()) {
        const { rest, inside } = atRest(id, point.part, point.gap, now)
        if (inside > -0.05) were.add(painted(covered, v.width, v.height, ...rest))
      }
      if (were.size !== 1) open.push(point)
      else if (were.has(true)) torn++
      else clear++
    }
    // Half of the outline is enough to rule a tear out.
    return clear < points.length / 2 ? { gap, points, open, torn, clear } : null
  }
  // Ask the player for the part on top at the points that are still open, which is slow.
  // Returns the parts beside a tear, the longest side first, or nothing.
  function sides({ points, open, torn, clear }, now) {
    const top = ({ part: [x, y] }) => player.hitTest(x + 0.5, y + 0.5)
    for (const point of open) {
      const id = top(point)
      if (!id) continue
      if (painted(covered, v.width, v.height, ...atRest(id, point.part, point.gap, now).rest)) torn++
      else if (++clear >= points.length / 2) return null
    }
    if (torn <= clear) return null
    const count = new Map()
    for (const id of points.map(top)) if (id) count.set(id, (count.get(id) ?? 0) + 1)
    return [...count].sort((a, b) => b[1] - a[1]).map(([id]) => id)
  }
  // Follow every gap back in its own frame. A seam can be open at one time and closed at the next, with a drawn
  // opening beside it in both. Drawn openings go before the limit.
  // `more` counts the gaps past it, which nobody looked at.
  const limit = 24
  const gaps = (values) => {
    const alpha = cover(),
      all = findGaps(alpha, covered, v.width, v.height, least),
      now = all.length ? landed(values) : null,
      left = all.map((gap) => follow(gap, alpha, now)).filter(Boolean)
    return {
      gaps: left.slice(0, limit).flatMap((found) => {
        const parts = sides(found, now)
        return parts ? [{ size: found.gap.size, box: found.gap.box, parts }] : []
      }),
      more: Math.max(0, left.length - limit),
    }
  }
  window.capturePose = (values) => {
    render(values)
    const found = gaps(values)
    return { png: v.toDataURL('image/png').split(',')[1], ...change(rest, pixels()), ...found }
  }
  // Open one gap again for its pictures.
  window.openGap = (pose, box) => {
    render(typeof pose === 'number' ? scenePose(pose) : pose)
    const gap = findGaps(cover(), covered, v.width, v.height, least).find((g) => g.box.join() === box.join())
    if (!gap) throw Error('The background gap at ' + box + ' is not there when its pose is drawn again.')
    const mark = canvas(v.width, v.height),
      g = mark.getContext('2d')
    g.drawImage(v, 0, 0)
    g.fillStyle = '#ff0a78'
    for (const i of gap.samples) g.fillRect(i % v.width, Math.floor(i / v.width), 1, 1)
    return [v, mark].map((c) => c.toDataURL('image/png').split(',')[1])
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
