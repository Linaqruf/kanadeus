import { authorScene, authorRepertoire } from '../src/dynamics.js'
import { cutout, saveProof } from './cutout.mjs'
import { loadIkiModel } from '@ikijs/format'
import { pack } from './bundle.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createCanvas, Path2D, loadImage } from '@napi-rs/canvas'
import { checkBudget, layerReader, pngSize, linkBends, joinLayers, shapePitch } from '../src/rig.js'
import { assignmentArgs } from './settings.mjs'
import { assessment } from '../src/commission.js'

const { args, order } = assignmentArgs()
if (!args[0] || args[0] === '--demo') throw Error('Supply registered layers, --draw or --cutout.')
const from = args[0],
  custom = from === '--draw',
  keep = from === '--cutout'
if (custom && !args[1])
  throw Error('Supply a trusted drawing module. Example: npm run rig -- --draw art.mjs take-01')
if (keep && !args[1]) throw Error('Supply a folder with manifest.json.')
let output = args[custom || keep ? 2 : 1]
if (!output) {
  let i = 1
  do {
    output = 'take-' + String(i++).padStart(2, '0')
  } while (fs.existsSync(output))
}
if (fs.existsSync(output)) throw Error('Keep the last take. Choose a new output folder.')
const title = 'character'
if ((order.artwork === 'cutout') !== keep)
  throw Error(
    'Match commission.json to the build. Use --cutout for original pixels and --draw or a PNG folder for redraw.'
  )
const checkedStack = keep ? cutout(args[1]) : null
const painted = new Map(checkedStack?.images)
let result
const moduleFile = custom ? args[1] : keep ? args[3] : null
const program = moduleFile ? await import(pathToFileURL(path.resolve(moduleFile)).href) : null
if (custom) {
  const draw = program.paint
  const images = await draw(createCanvas, Path2D, order)
  if (Object.keys(images).some((name) => !/^[a-z0-9_-]+\.png$/i.test(name)))
    throw Error('Use role names with the .png extension for painted layers.')
  const reader = layerReader(Object.keys(images), createCanvas, program?.rigOptions)
  for (const name of Object.keys(images)) {
    // A large drawing can supply a lazy painter per part to bound canvas memory.
    const image = typeof images[name] === 'function' ? await images[name]() : images[name]
    reader.add(name, image)
    painted.set(name, image.toBuffer('image/png'))
  }
  result = reader.finish()
} else {
  const files = keep
    ? Array.from(painted.keys(), (name) => ({ name }))
    : fs.readdirSync(from, { withFileTypes: true }).filter((f) => f.isFile() && /\.png$/i.test(f.name))
  checkBudget(files.length, 'painted layers')
  const reader = layerReader(
    files.map((f) => f.name),
    createCanvas,
    program?.rigOptions
  )
  let surface
  for (const { name } of files) {
    const bytes = keep ? painted.get(name) : fs.readFileSync(path.join(from, name))
    const [w, h] = pngSize(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), files.length)
    surface ??= createCanvas(w, h)
    if (w !== surface.width || h !== surface.height)
      throw Error('Use the same canvas dimensions for ' + name)
    const g = surface.getContext('2d')
    g.clearRect(0, 0, w, h)
    g.drawImage(await loadImage(bytes), 0, 0)
    reader.add(name, surface)
  }
  result = reader.finish()
}
const { data: base, report, atlas } = result
let data = base
if (
  keep ||
  program?.calibrate ||
  program?.scene !== undefined ||
  program?.repertoire !== undefined ||
  program?.follow !== undefined ||
  program?.joins ||
  program?.pitch
) {
  const model = JSON.parse(base)
  if (keep) {
    const stack = new Map(checkedStack.report.layers.map(({ role }, i) => [role, i]))
    // The rig splits a painted arm into an elbow cap, a forearm and an upper arm.
    const roleOf = (p) =>
      p.id.replace(/^lash_(closed|smile)_/, 'lash_').replace(/^(elbow|forearm)_(?=[LR]$)/, 'arm_')
    const z = (p) => stack.get(roleOf(p))
    if (model.parts.some((p) => z(p) === undefined))
      throw Error('Cannot resolve cutout order for generated rig parts.')
    // Arms listed below the body stay hidden behind it. A forearm comes to the front as soon as
    // its elbow bends, while the two hardly overlap.
    const isTorso = (p) => p.mesh && /^(body|(leg|shoe)_[LR])$|_body__/.test(p.id),
      isArm = (p) => /^(elbow|forearm|arm)_[LR]$/.test(p.id),
      torso = model.parts.filter(isTorso),
      behind = new Set(),
      lift = new Map()
    for (const p of model.parts) {
      const [, joint, side] = p.id.match(/^(elbow|forearm|arm)_([LR])$/) ?? []
      const by = joint ? torso.filter((q) => z(q) > z(p)).map((q) => q.id) : []
      if (!by.length) continue
      behind.add(p)
      const stops = [{ value: 0, amount: 1 }]
      if (joint !== 'arm') stops.push({ value: 4, amount: 0 })
      p.occlusion = { by, parameter: 'ParamElbow' + side, stops }
    }
    // Lift an arm only past the torso parts that stand in its way. A part listed over the arm that
    // covers it (a side lock of hair) has to stay over it, so the arm may not pass that one.
    const { width: w, height: h } = checkedStack.report,
      sheet = createCanvas(w, h).getContext('2d'),
      alpha = async (role) => {
        sheet.clearRect(0, 0, w, h)
        sheet.drawImage(await loadImage(painted.get(role + '.png')), 0, 0)
        return sheet.getImageData(0, 0, w, h).data
      }
    for (const arm of new Set([...behind].map(roleOf))) {
      const mine = await alpha(arm),
        over = model.parts.filter((q) => !isArm(q) && z(q) > stack.get(arm)),
        covers = new Set()
      for (const role of new Set(over.map(roleOf))) {
        const theirs = await alpha(role)
        for (let i = 3; i < mine.length; i += 4)
          if (mine[i] && theirs[i]) {
            covers.add(role)
            break
          }
      }
      const stays = over.filter((q) => covers.has(roleOf(q)) && !isTorso(q)),
        limit = Math.min(...stays.map(z)),
        stuck = over.find((q) => covers.has(roleOf(q)) && isTorso(q) && z(q) > limit)
      if (stuck) {
        const above = stays.find((q) => z(q) === limit).id
        throw Error(
          `Cannot resolve cutout order: ${arm} has to stay behind ${above}, which covers it, and in front of ${stuck.id}, which is listed above ${above}. Change the listing of one of them.`
        )
      }
      const low = torso.filter((q) => z(q) > stack.get(arm) && z(q) < limit)
      if (low.length) lift.set(arm, Math.max(...low.map(z)))
    }
    const depth = (p) => (lift.has(roleOf(p)) ? lift.get(roleOf(p)) + z(p) / 1000 : z(p))
    model.parts.sort((a, b) => depth(a) - depth(b)).forEach((p, i) => (p.order = i))
    const { layers, ...proof } = checkedStack.report
    report.cutout = { ...proof, layers: layers.length }
  }
  // A second forearm hangs from the elbow. Name a drawing whose lower end sits beside it.
  for (const side of ['R', 'L']) {
    const joint = model.deformers.find((d) => d.id === 'armPoseDeformer_' + side),
      bytes = painted.get(`forearm_pose_${side}.png`)
    if (!joint || !bytes) continue
    const image = await loadImage(bytes),
      g = createCanvas(image.width, image.height).getContext('2d')
    g.drawImage(image, 0, 0)
    const { data: px } = g.getImageData(0, 0, image.width, image.height),
      row = []
    for (let y = image.height - 1; y >= 0 && !row.length; y--)
      for (let x = 0; x < image.width; x++) if (px[(y * image.width + x) * 4 + 3] > 127) row.push([x, y])
    if (!row.length) continue
    const elbow = [joint.pivot.x + image.width / 2, image.height / 2 - joint.pivot.y].map(Math.round),
      // Both coordinates are edges, as the elbow is: the lower edge of the last opaque row is y + 1.
      end = [Math.round((row[0][0] + row.at(-1)[0] + 1) / 2), row[0][1] + 1],
      arm = model.parts.find((p) => p.id === 'arm_' + side)
    // The elbow is rounded from the pivot and a drawn end is soft over a pixel or two, so an end
    // that stops 3 pixels short still meets it.
    if (Math.abs(end[0] - elbow[0]) <= arm.width * 0.15 && end[1] >= elbow[1] - 3 && end[1] - elbow[1] <= arm.width) continue
    const note = `forearm_pose_${side} ends at ${end}, but the elbow of arm_${side} is at ${elbow}. Center its lower end there.`
    ;(report.notes ??= []).push(note)
    console.log(note)
  }
  if (program?.follow !== undefined) {
    linkBends(model, program.follow)
    report.follow = program.follow
  }
  if (program?.joins) {
    joinLayers(model, program.joins)
    report.joins = program.joins
  }
  if (program?.pitch) {
    shapePitch(model, program.pitch)
    report.pitch = program.pitch
  }
  if (program?.calibrate) report.calibration = await program.calibrate(model, report, order)
  if (program?.scene !== undefined) authorScene(model, program.scene)
  if (program?.repertoire !== undefined) authorRepertoire(model, program.repertoire)
  checkBudget(model.parts.length)
  data = JSON.stringify(model)
  const checked = loadIkiModel(data)
  report.parts = checked.parts.length
  report.parameters = checked.parameters.map((p) => p.id)
}
report.commission = assessment(order, report.parts)
console.log(
  'Commission',
  order.frame,
  order.chibi ? 'chibi' : 'original proportions',
  '·',
  report.parts,
  report.commission.status,
  'target range',
  report.commission.min + '–' + report.commission.max
)
fs.mkdirSync(output, { recursive: true })
if (keep) saveProof(output, checkedStack)
if (custom || keep) {
  fs.mkdirSync(path.join(output, 'layers'))
  for (const [name, bytes] of painted) fs.writeFileSync(path.join(output, 'layers', name), bytes)
}
fs.writeFileSync(path.join(output, title + '.iki'), data)
fs.writeFileSync(path.join(output, 'inspection.json'), JSON.stringify(report, null, 2))
fs.writeFileSync(path.join(output, 'atlas.png'), atlas.toBuffer('image/png'))
await pack(output, data, title)
console.log(
  'Saved',
  output,
  report.layers.length,
  'painted layers →',
  report.parts,
  'rig parts,',
  report.parameters.length,
  'controls, embedded PNG',
  report.atlas
)
