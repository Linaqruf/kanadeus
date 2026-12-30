// The optional rigPlan turns chest and head as solid forms instead of sliding them, and a drawing module may reuse
// the name of a built-in expression.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { landParts } from '@ikijs/engine'
import { faceLabels } from '../kit/src/blind.js'

const run = promisify(execFile)
const width = 480,
  height = 760
const art = `
const boxes = {
  hair_back: [110, 30, 260, 250], body: [120, 320, 240, 430], face: [150, 60, 180, 230], nose: [234, 190, 12, 12],
  mouth: [210, 235, 60, 8], eye_R: [175, 150, 46, 26], eye_L: [259, 150, 46, 26],
  piece_body__10Ribbon: [220, 440, 40, 30], piece_body__11Right: [130, 440, 30, 30], piece_body__12Left: [320, 440, 30, 30],
}
export const paint = (createCanvas) => Object.fromEntries(Object.entries(boxes).map(([id, box], i) => {
  const c = createCanvas(${width}, ${height}), g = c.getContext('2d')
  g.fillStyle = 'hsl(' + i * 33 + ' 60% 50%)'
  g.fillRect(...box)
  return [id + '.png', c]
}))
`
// The same drawing with both eyes further out, `room` pixels from the side of the face.
const spread = (room) => `Object.assign(boxes, { eye_R: [${150 + room}, 150, 46, 26], eye_L: [${284 - room}, 150, 46, 26] })\n`
const plan = (value) => 'export const rigOptions = ' + JSON.stringify({ rigPlan: value }) + '\n'
const full = { turn: { angle: 28 }, nod: { angle: 18 }, body: { angle: 10 } }
const pitch = 'export const pitch = { angle: 10, down: 0.54, up: 0.46 }\n'

export async function checkRotation(offline, library) {
  const cwd = path.join(library, 'solid turns')
  for (const [name, body] of Object.entries(offline)) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true })
    fs.writeFileSync(path.join(cwd, name), body)
  }
  fs.symlinkSync(path.resolve(import.meta.dirname, '../node_modules'), path.join(cwd, 'node_modules'), 'junction')
  const build = async (name, text = '') => {
    fs.writeFileSync(path.join(cwd, name + '.mjs'), art + text)
    await run(process.execPath, ['tools/rig.mjs', '--draw', name + '.mjs', 'take-' + name], { cwd })
    return JSON.parse(fs.readFileSync(path.join(cwd, 'take-' + name, 'character.iki'), 'utf8'))
  }
  const [flat, solid, nodded] = await Promise.all([build('flat'), build('solid', plan(full)), build('nodded', pitch)])

  // Left and right edge of a layer in a pose, in canvas pixels.
  const edges = (model, id, values) => {
    const points = [...landParts(model, values, [id]).get(id)],
      x = points.filter((_, i) => i % 2 === 0)
    return [Math.min(...x), Math.max(...x)]
  }
  const travel = (model, id, values) => {
    const a = edges(model, id, {}),
      b = edges(model, id, values)
    return { shift: (b[0] + b[1] - a[0] - a[1]) / 2, width: (b[1] - b[0]) / (a[1] - a[0]) }
  }
  const chest = (model, turn) =>
    ['11Right', '10Ribbon', '12Left'].map((id) => travel(model, 'piece_body__' + id, { ParamBodyAngleX: turn }))
  const [slideR, slideM, slideL] = chest(flat, 10)
  assert.ok(Math.abs(slideR.width - slideL.width) < 0.1 && slideM.shift < Math.max(slideR.shift, slideL.shift), 'Without the plan the chest slides as one piece')
  for (const turn of [10, -10]) {
    const [right, middle, left] = chest(solid, turn),
      [far, near] = turn > 0 ? [left, right] : [right, left]
    assert.ok(Math.sign(middle.shift) === Math.sign(turn), 'The chest turns to the same side as before')
    assert.ok(Math.abs(middle.shift) > 1.5 * Math.max(Math.abs(far.shift), Math.abs(near.shift)), 'The middle of the chest leads both sides')
    assert.ok(near.width > 1.1 && far.width < 0.9, `The near side opens and the far side narrows: ${near.width} and ${far.width}`)
  }
  // The far eye gets narrower than on the sliding head.
  const eye = (model) => travel(model, 'eye_L', { ParamAngleX: 30 }).width / travel(model, 'eye_R', { ParamAngleX: 30 }).width
  assert.ok(eye(solid) < eye(flat) - 0.03, `The head turns as a solid form: ${eye(solid)} against ${eye(flat)}`)
  // Without room beside the eyes Iki shrinks the turn. The guide sends the artist to these fields and to the review.
  const read = (...file) => JSON.parse(fs.readFileSync(path.join(cwd, ...file), 'utf8'))
  const solved = (name) => {
    const { turn, plan } = read('take-' + name, 'inspection.json')
    return { ...turn, left: plan.effective['turn.amount'] }
  }
  await Promise.all([build('near', plan(full) + spread(8)), build('tight', plan(full) + spread(7))])
  const [free, near, tight] = ['solid', 'near', 'tight'].map(solved)
  assert.ok(!free.clamped.length && !near.clamped.length && near.left === 1)
  assert.deepEqual(tight.clamped, ['eyeShift'], 'A turn that was cut down has to be named')
  assert.ok(tight.left < 0.6 && tight.achieved.eyeShift < 0.6 * near.achieved.eyeShift, `One pixel cuts the turn down to ${tight.left}`)
  await run(process.execPath, ['tools/review.mjs', 'take-tight', 'check-tight'], { cwd })
  const flag = read('check-tight', 'report.json').flags.filter((s) => s.includes('head turn in rigPlan'))
  assert.deepEqual(flag, [`Only ${Math.round(100 * tight.left)} % of the head turn in rigPlan is left. README.md names the usual cause.`])
  // With hardly any room the head would stand still. The same drawing builds without the plan.
  await assert.rejects(build('stuck', plan(full) + spread(3)), /rigPlan\.turn leaves the head almost still, with \d % of its turn/)
  await build('slides', spread(3))
  // At rest nothing moves.
  for (const p of flat.parts) {
    const a = landParts(flat, {}, [p.id]).get(p.id),
      b = landParts(solid, {}, [p.id]).get(p.id),
      box = (v) => [0, 1].flatMap((k) => { const n = [...v].filter((_, i) => i % 2 === k); return [Math.min(...n), Math.max(...n)] })
    box(a).forEach((v, i) => assert.ok(Math.abs(v - box(b)[i]) < 0.01, 'The resting picture may not change: ' + p.id))
  }

  // pitch still shapes the standard nod everywhere, and does not mix with the one of the plan.
  const stops = [...nodded.parts, ...nodded.deformers].flatMap((o) => [
    ...(o.warps ?? []).filter((w) => w.parameter === 'ParamAngleY').map((w) => w.keyforms.map((k) => k.value).join()),
    ...(o.warp2d?.parameterY === 'ParamAngleY' ? [o.warp2d.valuesY.join()] : []),
  ])
  assert.ok(stops.length > 4)
  assert.deepEqual([...new Set(stops)], ['-30,-10,0,10,30'], 'Every nodding part has the shaped stops')
  await assert.rejects(build('mixed', plan(full) + pitch), /pitch and rigPlan\.nod both shape the nod/)
  await assert.rejects(build('lone', plan({ nod: { angle: 18 } })), /only works together with rigPlan\.turn/)
  await assert.rejects(build('steep', plan({ body: { angle: 40 } })), /rigPlan\.body\.angle 40 is outside/)

  // A drawing module that names a face like a built-in one replaces it.
  const names = flat.expressions.map((e) => e.id)
  assert.ok(names.includes('smile') && names.length > 3)
  const own = await build('own', 'export const repertoire = { faces: { smile: { AngleZ: 7 }, sly: { AngleZ: -4 } } }\n')
  assert.deepEqual(own.expressions.map((e) => e.id), [...names.filter((n) => n !== 'smile'), 'smile', 'sly'], 'No face twice, and the own ones come last')
  assert.deepEqual(own.expressions.find((e) => e.id === 'smile').parameters, [{ parameter: 'ParamAngleZ', value: 7, blend: 'add' }])
  // Together with the built-in faces eight own ones can be more than a sheet for the blind read holds.
  const mine = Array.from({ length: 8 }, (_, i) => 'own' + i),
    many = await build('many', 'export const repertoire = { faces: ' + JSON.stringify(Object.fromEntries(mine.map((id, i) => [id, { AngleZ: i + 1 }]))) + ' }\n'),
    labels = faceLabels(many)
  assert.ok(many.expressions.length > 16 && labels.length === 17)
  assert.ok(mine.every((id) => labels.includes(id)), 'Every own face is on the sheet: ' + labels)
  console.log('PASS · chest and head turn as solid forms on request, and own faces replace built-in ones')
}
