// Put the clothes of another take on the first one. Both keep the same controls and joints.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadIkiModel } from '@ikijs/format'
import { pack } from './bundle.mjs'

const worn = /^(body|arm|forearm|elbow|leg|shoe)(_|$)|^(piece|under|detail|swing)_body__/
export function dress(base, other, label) {
  if (!/^[a-z][a-z0-9]{0,23}$/i.test(label ?? '')) throw Error('Name the outfit with up to 24 letters or digits.')
  const name = (id) => id + '__' + label.toLowerCase(),
    parameter = 'ParamSwap_Outfit_' + label
  if (base.parameters.some((p) => p.id.toLowerCase() === parameter.toLowerCase()))
    throw Error('Choose another name. The take already has ' + label + '.')
  if (base.canvas.width !== other.canvas.width || base.canvas.height !== other.canvas.height)
    throw Error('Both takes need the same canvas.')
  const known = new Map(base.parameters.map((p) => [p.id, p]))
  for (const p of other.parameters) {
    const q = known.get(p.id)
    if (!q || q.min !== p.min || q.max !== p.max || q.default !== p.default)
      throw Error('Both takes need the same controls. Check ' + p.id + '.')
  }
  const next = structuredClone(base)
  const clothes = structuredClone(other.parts.filter((p) => worn.test(p.id))),
    ids = new Set(clothes.map((p) => p.id))
  // Bring the joints the clothes hang from. They listen to the same controls.
  const joints = new Map(other.deformers.map((d) => [d.id, d])),
    needed = new Set()
  for (const p of clothes) for (let id = p.deformer; id && !needed.has(id); id = joints.get(id).parent) needed.add(id)
  for (const d of structuredClone(other.deformers.filter((d) => needed.has(d.id)))) {
    d.id = name(d.id)
    if (d.parent) d.parent = name(d.parent)
    next.deformers.push(d)
  }
  const shift = next.textures.length
  next.textures.push(...structuredClone(other.textures))
  const fade = (p, from, to) => (p.bindings = [...(p.bindings ?? []), { parameter, channel: 'opacity', from, to }])
  const place = new Map(base.parts.map((p) => [p.id, p.order]))
  for (const p of next.parts) if (worn.test(p.id)) fade(p, 1, 0)
  for (const p of clothes) {
    const rename = (id) => (ids.has(id) ? name(id) : id)
    p.order = place.get(p.id) ?? p.order
    p.id = name(p.id)
    if (p.deformer) p.deformer = name(p.deformer)
    if (p.texture) p.texture.index += shift
    if (p.clip) p.clip.masks = p.clip.masks.map(rename)
    if (p.occlusion) p.occlusion.by = p.occlusion.by.map(rename)
    fade(p, 0, 1)
  }
  next.parts = [...next.parts, ...clothes].sort((a, b) => a.order - b.order)
  next.parts.forEach((p, i) => (p.order = i))
  next.parameters.push({ id: parameter, name: label, min: 0, max: 1, default: 0 })
  return next
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [first, second, out, label] = process.argv.slice(2)
  if (!label) throw Error('Use npm run outfit -- take-01 take-02 take-both Sweater')
  if (fs.existsSync(out)) throw Error('Keep the last take. Choose a new output folder.')
  const read = (take) => JSON.parse(fs.readFileSync(path.join(take, 'character.iki'), 'utf8'))
  const data = JSON.stringify(dress(read(first), read(second), label))
  const { parts, parameters } = loadIkiModel(data)
  fs.mkdirSync(out, { recursive: true })
  fs.writeFileSync(path.join(out, 'character.iki'), data)
  // The review reads the crops of head and shoes from here.
  const info = path.join(first, 'inspection.json')
  if (fs.existsSync(info)) {
    const report = { ...JSON.parse(fs.readFileSync(info, 'utf8')), parts: parts.length, parameters: parameters.map((p) => p.id) }
    fs.writeFileSync(path.join(out, 'inspection.json'), JSON.stringify(report, null, 2))
  }
  await pack(out, data, 'character')
  console.log('Saved', out, 'with the outfit', label, '·', parts.length, 'parts,', parameters.length, 'controls')
}
