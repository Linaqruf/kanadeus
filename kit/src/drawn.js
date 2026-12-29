// The picture often shows a tilted or turned head. The rig takes that pose for zero, so a tilt to one side only
// straightens the head and the other side doubles the slant. Move the zero to an upright head that faces the viewer
// and let the controls start at the drawn pose instead. The resting picture stays the drawing.
import { occlusionAmount } from '@ikijs/engine'

export const drawnLimit = 25
const LIMIT = drawnLimit
const HEAD = ['AngleX', 'AngleY', 'AngleZ']

const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)
// Linear between the keys. Beyond the ends the last stretch goes on, because the far side now reaches further.
function along(keys, sample, v) {
  if (keys.length === 1) return sample(0)
  let i = 0
  while (i < keys.length - 2 && keys[i + 1] <= v) i++
  if (v === keys[i]) return sample(i)
  return lerp(sample(i), sample(i + 1), (v - keys[i]) / (keys[i + 1] - keys[i]))
}
// The old keys at their new place, and both ends of the control.
const moved = (keys, by, { min, max }) =>
  [...new Set([min, ...keys.map((v) => v + by), max])].filter((v) => v >= min && v <= max).sort((a, b) => a - b)

export function levelHead(model, drawn) {
  if (!drawn || typeof drawn !== 'object' || Array.isArray(drawn) || !Object.keys(drawn).length)
    throw Error('Use drawnPose with AngleX, AngleY or AngleZ, for example { AngleZ: -20 }.')
  const params = new Map(model.parameters.map((p) => [p.id, p]))
  const shift = {}
  for (const [name, by] of Object.entries(drawn)) {
    if (!HEAD.includes(name)) throw Error('drawnPose takes AngleX, AngleY and AngleZ. Unknown: ' + name)
    const p = params.get('Param' + name)
    if (!p) throw Error('This rig has no ' + name + ' for drawnPose.')
    if (!Number.isFinite(by) || Math.abs(by) > LIMIT)
      throw Error(`Use drawnPose.${name} from -${LIMIT} to ${LIMIT}. A stronger pose needs another drawing.`)
    if (by < p.min || by > p.max) throw Error(`drawnPose.${name} lies outside ${p.id} (${p.min} to ${p.max}).`)
    if (p.default !== 0) throw Error(p.id + ' already starts at ' + p.default + '.')
    if (by) shift[p.id] = by
  }
  const objects = [...model.parts, ...(model.deformers ?? [])]
  // Refuse before anything is changed.
  for (const o of objects)
    for (const b of o.bindings ?? [])
      if (shift[b.parameter] && b.channel === 'opacity')
        throw Error(`${o.id} fades with ${b.parameter}. Bind it to another control before using drawnPose.`)
  for (const o of objects) {
    for (const b of o.bindings ?? []) {
      const by = shift[b.parameter]
      if (!by) continue
      const { min, max } = params.get(b.parameter),
        step = ((b.to - b.from) / (max - min)) * by
      b.from -= step
      b.to -= step
    }
    for (const w of o.warps ?? []) {
      const by = shift[w.parameter]
      if (!by) continue
      const keys = w.keyforms.map((k) => k.value),
        old = w.keyforms
      w.keyforms = moved(keys, by, params.get(w.parameter)).map((value) => ({
        value,
        offsets: along(keys, (i) => old[i].offsets, value - by),
      }))
    }
    const g = o.warp2d,
      x = shift[g?.parameter] ?? 0,
      y = shift[g?.parameterY] ?? 0
    if (x || y) {
      const { valuesX, valuesY, keyforms2d } = g,
        wide = valuesX.length,
        columns = x ? moved(valuesX, x, params.get(g.parameter)) : valuesX,
        rows = y ? moved(valuesY, y, params.get(g.parameterY)) : valuesY
      const row = (j, v) => along(valuesX, (i) => keyforms2d[j * wide + i].offsets, v)
      g.valuesX = columns
      g.valuesY = rows
      g.keyforms2d = rows.flatMap((b) =>
        columns.map((a) => ({ offsets: along(valuesY, (j) => row(j, a - x), b - y) }))
      )
    }
    // The stops have to stay inside the range, so the ends keep what the old stops gave there.
    const by = shift[o.occlusion?.parameter]
    if (by) {
      const { stops, parameter } = o.occlusion,
        { min, max } = params.get(parameter)
      o.occlusion.stops = [...new Set([min, max, ...stops.map((s) => s.value + by)])]
        .filter((v) => v >= min && v <= max)
        .sort((a, b) => a - b)
        .map((value) => ({ value, amount: occlusionAmount({ stops }, value - by) }))
    }
  }
  // A spring reads a control as a share of its way from the start to the farther end. That way grows with the start,
  // so without this the hair would swing less than before.
  for (const { input, inputs } of model.physics ?? [])
    for (const i of inputs ?? [input]) {
      const by = shift[i.parameter]
      if (!by) continue
      const { min, max } = params.get(i.parameter)
      i.weight = ((i.weight ?? 1) * Math.max(max - by, by - min)) / Math.max(max, -min)
    }
  for (const [id, by] of Object.entries(shift)) params.get(id).default = by
}

// How far the drawing tilts the head, read off the line between the eyes, in steps of the tilt control.
export function drawnTilt(model, layers) {
  const center = (role) => {
    const box = layers.find((l) => l.role === role)?.bbox
    return box && [box.x + box.w / 2, box.y + box.h / 2]
  }
  const right = center('eye_R'),
    left = center('eye_L'),
    tilt = model.deformers?.flatMap((d) => d.bindings ?? []).find((b) => b.parameter === 'ParamAngleZ' && b.channel === 'rotate'),
    p = model.parameters.find((q) => q.id === 'ParamAngleZ')
  if (!right || !left || !tilt || !p || tilt.to === tilt.from) return null
  // Canvas rows grow downward, the rig turns counterclockwise.
  const degrees = (-Math.atan2(left[1] - right[1], left[0] - right[0]) * 180) / Math.PI
  return { degrees, value: Math.round((degrees * (p.max - p.min)) / (tilt.to - tilt.from)) }
}
