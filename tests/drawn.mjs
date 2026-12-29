import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createCanvas } from '@napi-rs/canvas'
import { loadIkiModel } from '@ikijs/format'
import { landParts, occlusionAmount, PhysicsMotion, ParameterStore } from '@ikijs/engine'
import { levelHead, drawnTilt, drawnLimit } from '../kit/src/drawn.js'
import { layerReader } from '../kit/src/rig.js'
import { authorScene, authorRepertoire } from '../kit/src/dynamics.js'

// A flat synthetic drawing. SLANT lowers the left eye (pixels), POSE and PITCH switch the optional exports.
const art = `
export function paint(createCanvas) {
  const slant = Number(process.env.SLANT ?? 0)
  const out = {}
  const draw = (name, shape) => {
    const c = createCanvas(256, 320), g = c.getContext('2d')
    g.fillStyle = '#' + ((name.length * 2654435) % 0xffffff).toString(16).padStart(6, '0')
    g.beginPath()
    shape(g)
    g.fill()
    out[name + '.png'] = c
  }
  const oval = (x, y, rx, ry) => (g) => g.ellipse(x, y, rx, ry, 0, 0, 7)
  draw('hair_back', oval(128, 120, 100, 110))
  draw('body', (g) => g.rect(70, 230, 116, 90))
  draw('face', oval(128, 130, 68, 82))
  draw('nose', oval(128, 150, 5, 8))
  draw('mouth', oval(128, 190, 18, 6))
  draw('eye_L', oval(158, 125 + slant, 14, 9))
  draw('eye_R', oval(98, 125, 14, 9))
  draw('hair_front', (g) => g.rect(60, 40, 136, 36))
  return out
}
// What a rigger writes against the old zero: a nudge of the key at 0, a scene and a face with a tilt.
export const tools = {
  calibrate(model) {
    const key = model.parts.find((p) => p.id === 'face').warps.find((w) => w.parameter === 'ParamAngleX').keyforms.find((k) => k.value === 0)
    key.offsets = key.offsets.map((v) => v + 0.5)
    return { nudged: true }
  },
  scene: (t) => ({ AngleX: 12 * Math.sin(t * 1.5), AngleZ: 8 * Math.sin(t) }),
  repertoire: { faces: { tilted: { AngleZ: -10, MouthForm: 0.5 } } },
}
export const calibrate = process.env.STAGED ? tools.calibrate : undefined
export const scene = process.env.STAGED ? tools.scene : undefined
export const repertoire = process.env.STAGED ? tools.repertoire : undefined
export const pitch = process.env.PITCH ? { angle: 10, down: 0.5, up: 0.5 } : undefined
export const drawnPose = process.env.POSE ? JSON.parse(process.env.POSE) : undefined
`

// What the engine does with a rig, spelled out for one value per control. Held at the ends of the keys.
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)
function between(keys, sample, v) {
  v = clamp(v, keys[0], keys.at(-1))
  let i = 0
  while (i < keys.length - 2 && keys[i + 1] <= v) i++
  return mix(sample(i), sample(i + 1), (v - keys[i]) / (keys[i + 1] - keys[i]))
}
function entries(model, values = {}) {
  const params = new Map(model.parameters.map((p) => [p.id, p]))
  const at = (id) => values[id] ?? params.get(id).default
  const out = []
  for (const o of [...model.parts, ...model.deformers]) {
    for (const b of o.bindings ?? []) {
      const { min, max } = params.get(b.parameter)
      out.push([o.id + ' ' + b.parameter + ' ' + b.channel, 'binding', [b.from + ((b.to - b.from) * (at(b.parameter) - min)) / (max - min)]])
    }
    for (const w of o.warps ?? []) {
      const keys = w.keyforms.map((k) => k.value)
      out.push([o.id + ' ' + w.parameter, 'warp', between(keys, (i) => w.keyforms[i].offsets, at(w.parameter))])
    }
    const g = o.warp2d
    if (g) {
      const wide = g.valuesX.length,
        row = (j) => between(g.valuesX, (i) => g.keyforms2d[j * wide + i].offsets, at(g.parameter))
      out.push([o.id + ' ' + g.parameter + '+' + g.parameterY, 'grid', between(g.valuesY, row, at(g.parameterY))])
    }
    if (o.occlusion) out.push([o.id + ' hidden by ' + o.occlusion.parameter, 'hidden', [occlusionAmount(o.occlusion, at(o.occlusion.parameter))]])
  }
  return out
}
function same(a, b, label, tolerance = 1e-9) {
  assert.deepEqual(a.map(([name]) => name), b.map(([name]) => name), label)
  for (const [i, [name, , values]] of a.entries())
    for (const [j, v] of values.entries())
      assert.ok(Math.abs(v - b[i][2][j]) <= tolerance, `${label}: ${name} [${j}] ${v} against ${b[i][2][j]}`)
}
const keysOf = (model, id) => model.parts.concat(model.deformers).find((o) => o.id === id).warps.map((w) => w.keyforms.map((k) => k.value))
const lands = (model, values) => {
  const ids = model.parts.map((p) => p.id)
  const parts = landParts(model, values, ids)
  return ids.map((id) => [id, 'part', [...parts.get(id)]])
}
// The value in the old rig that a value of the new rig stands for, and the same names as parameter ids.
const head = (pose, values) =>
  Object.fromEntries(Object.entries(values).map(([k, v]) => ['Param' + k, v - (pose[k] ?? 0)]))
const set = (values) => Object.fromEntries(Object.entries(values).map(([k, v]) => ['Param' + k, v]))

export async function checkDrawnPose(offline, library) {
  // The kit as a client gets it, with the packages of this checkout.
  const kit = path.join(library, 'drawn kit')
  for (const [name, body] of Object.entries(offline)) {
    const file = path.join(kit, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, body)
  }
  assert.ok(offline['src/drawn.js'], 'The kit must carry src/drawn.js')
  const packages = path.join(kit, 'node_modules')
  fs.symlinkSync(path.resolve(import.meta.dirname, '..', 'node_modules'), packages, 'junction')
  try {
    await check(kit)
  } finally {
    fs.rmSync(packages, { recursive: true, force: true })
  }
}

async function check(kit) {
  fs.writeFileSync(path.join(kit, 'art.mjs'), art)
  const run = (name, env = {}) =>
    promisify(execFile)(process.execPath, ['tools/rig.mjs', '--draw', 'art.mjs', name], {
      cwd: kit,
      env: { ...process.env, SLANT: '', POSE: '', PITCH: '', STAGED: '', ...env },
    }).then(
      ({ stdout }) => ({ code: 0, stdout }),
      (e) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr })
    )
  const pose = { AngleX: -7, AngleY: 4, AngleZ: -20 }
  const [plain, drawn, slanted, tooSlanted, refused, pitched, staged] = await Promise.all([
    run('plain'),
    run('drawn', { POSE: JSON.stringify(pose) }),
    run('slanted', { SLANT: '7' }),
    run('too-slanted', { SLANT: '14' }),
    run('refused', { POSE: JSON.stringify({ AngleZ: 40 }) }),
    run('pitched', { PITCH: '1', POSE: JSON.stringify({ AngleY: 6 }) }),
    run('staged', { STAGED: '1', POSE: JSON.stringify(pose) }),
  ])
  for (const r of [plain, drawn, slanted, tooSlanted, pitched]) assert.equal(r.code, 0, r.stderr)
  const read = (name, file = 'character.iki') => fs.readFileSync(path.join(kit, name, file), 'utf8')

  // The order in the command. The pitch curve needs the keys -30, 0, 30, so it comes first and moves along.
  const curve = keysOf(JSON.parse(read('pitched')), 'face').find((keys) => keys.length > 3)
  assert.deepEqual(curve, [-30, -24, -4, 6, 16, 30])
  assert.deepEqual(keysOf(JSON.parse(read('drawn')), 'face').find((keys) => keys.includes(4)), [-30, -26, 4, 30])

  // Without drawnPose nothing changes: the bytes are what the layer reader makes, the report has no trace.
  const module = await import('data:text/javascript,' + encodeURIComponent(art))
  const images = module.paint(createCanvas)
  const reader = layerReader(Object.keys(images), createCanvas)
  for (const name of Object.keys(images)) reader.add(name, images[name])
  const built = reader.finish().data
  assert.equal(read('plain'), built, 'A rig without drawnPose must stay as the builder made it')
  assert.ok(!('drawnPose' in JSON.parse(read('plain', 'inspection.json'))))
  assert.deepEqual(JSON.parse(read('drawn', 'inspection.json')).drawnPose, pose)

  const base = JSON.parse(built)
  assert.ok(base.parameters.every((p) => p.id !== 'ParamAngleZ' || p.default === 0))
  const level = structuredClone(base)
  levelHead(level, pose)
  assert.equal(read('drawn'), JSON.stringify(level), 'The command applies exactly levelHead')
  loadIkiModel(read('drawn'))

  // The kinds the generated rig has: bindings, grid warps of one control and of two. Add a hidden-by part to it.
  const withOcclusion = (model) => {
    model.parts.find((p) => p.id === 'nose').occlusion = {
      by: ['face'],
      parameter: 'ParamAngleX',
      stops: [
        { value: -25, amount: 1 },
        { value: -5, amount: 0.5 },
        { value: 5, amount: 0 },
        { value: 20, amount: 0.2 },
      ],
    }
    return model
  }
  const old = withOcclusion(structuredClone(base))
  const first = entries(old)
  for (const kind of ['binding', 'warp', 'grid', 'hidden'])
    assert.ok(first.some(([, k]) => k === kind), 'The fixture needs a ' + kind)
  const ids = (m) => m.parts.map((p) => p.id)
  assert.deepEqual(keysOf(old, 'face')[0], [-30, 0, 30])
  assert.ok(ids(old).length > 5)

  for (const drawnPose of [pose, { AngleX: -20 }, { AngleY: -12 }, { AngleZ: 15, AngleX: 9 }]) {
    const fresh = structuredClone(old)
    levelHead(fresh, drawnPose)
    loadIkiModel(JSON.stringify(fresh))
    const label = JSON.stringify(drawnPose)
    // The resting picture stays the drawing: every warp, binding and 2D warp at the new default is the old one at zero.
    for (const p of fresh.parameters) assert.equal(p.default, drawnPose[p.id.slice(5)] ?? old.parameters.find((q) => q.id === p.id).default)
    same(entries(old), entries(fresh), 'rest ' + label)
    same(lands(old, {}), lands(fresh, {}), 'rest picture ' + label, 1e-4)
    // Zero is the level head: the same as the old rig at the opposite of the drawn pose.
    const zero = { AngleX: 0, AngleY: 0, AngleZ: 0 }
    same(entries(old, head(drawnPose, zero)), entries(fresh, set(zero)), 'zero ' + label)
    same(lands(old, head(drawnPose, zero)), lands(fresh, set(zero)), 'level picture ' + label, 1e-4)
    // Every value of the new control that the old one reached. This takes both axes of the 2D warps together.
    for (const x of [-30, -12, 0, 8, 30])
      for (const y of [-30, -9, 0, 14, 30])
        for (const z of [-30, -4, 0, 17, 30]) {
          const to = { AngleX: x, AngleY: y, AngleZ: z },
            was = Object.entries(head(drawnPose, to))
          const inside = was.every(([, v]) => Math.abs(v) <= 30)
          const want = entries(old, Object.fromEntries(was)),
            got = entries(fresh, set(to))
          // A warp stops at its last key in the old rig. The new rig goes on, but a hidden-by amount holds in both.
          if (inside) same(want, got, `${label} at ${JSON.stringify(to)}`)
          else
            same(
              want.filter(([, k]) => k === 'hidden'),
              got.filter(([, k]) => k === 'hidden'),
              `${label} hidden at ${JSON.stringify(to)}`
            )
        }
  }

  // Both ends of the control. Near the drawn pose the old rig is the reference, away from it the last stretch goes on.
  const ends = structuredClone(old)
  levelHead(ends, { AngleX: -20, AngleZ: -20 })
  for (const control of ['AngleX', 'AngleZ']) {
    const id = 'Param' + control
    const low = entries(ends, { [id]: -30 }),
      high = entries(ends, { [id]: 30 })
    same(entries(old, { [id]: -10 }), low, 'near end of ' + control)
    const a = entries(old, { [id]: 0 }),
      b = entries(old, { [id]: 30 }),
      far = b.map(([name, kind, v], i) => [
        name,
        kind,
        v.map((x, j) => (kind === 'hidden' ? x : x + ((x - a[i][2][j]) * 20) / 30)),
      ])
    same(far, high, 'far end of ' + control)
    assert.ok(
      far.some(([, kind, v], i) => kind !== 'hidden' && v.some((x, j) => Math.abs(x - b[i][2][j]) > 1e-6)),
      'The far end must reach further than the old end'
    )
    const parameter = ends.parameters.find((p) => p.id === id)
    assert.deepEqual([parameter.min, parameter.default, parameter.max], [-30, -20, 30])
  }
  // The hidden-by stops stay inside the range and keep their amounts at both ends.
  for (const by of [-25, -20, 7, 25]) {
    const model = withOcclusion(structuredClone(base))
    levelHead(model, { AngleX: by })
    const { stops } = model.parts.find((p) => p.id === 'nose').occlusion
    assert.ok(stops.every((s, i) => s.value >= -30 && s.value <= 30 && (!i || s.value > stops[i - 1].value)), 'stops of ' + by)
    for (const v of [-30, -17, -3, 0, 6, 22, 30])
      assert.ok(
        Math.abs(occlusionAmount(model.parts.find((p) => p.id === 'nose').occlusion, v) - occlusionAmount(old.parts.find((p) => p.id === 'nose').occlusion, v - by)) < 1e-9,
        `hidden by ${by} at ${v}`
      )
    loadIkiModel(JSON.stringify(model))
  }

  // The springs react to the same relative movement as before. A weight that stayed would swing them by the wrong amount.
  const springs = (model, to, start) => {
    const store = new ParameterStore(model.parameters)
    const motion = new PhysicsMotion(model.physics, model.parameters, (id) => store.get(id), (id, v) => store.set(id, v))
    const outputs = model.physics.map((p) => p.output.parameter)
    const frames = []
    for (let i = 0; i <= 240; i++) {
      const t = i / 60,
        { X, Z } = to(t)
      store.set('ParamAngleX', start.AngleX + X)
      store.set('ParamAngleZ', start.AngleZ + Z)
      motion.update((i * 1000) / 60 + (i ? 1e-6 : 0))
      frames.push(outputs.map((id) => store.get(id)))
    }
    return frames
  }
  assert.ok(old.physics.length >= 2 && old.physics.some((p) => (p.inputs ?? [p.input]).some((i) => i.parameter === 'ParamAngleX')))
  const moves = {
    right: (t) => ({ X: 10 * Math.sin(t * 3), Z: 0 }),
    towardTheDrawing: (t) => ({ X: -8 * Math.min(1, t), Z: -4 * Math.min(1, t) }),
    both: (t) => ({ X: 6 * Math.sin(t * 5), Z: 5 * Math.sin(t * 2) }),
  }
  for (const [name, move] of Object.entries(moves)) {
    const before = springs(old, move, { AngleX: 0, AngleZ: 0 }),
      after = springs(fresh(), move, pose)
    const peak = Math.max(...before.flat().map(Math.abs))
    const gap = Math.max(...before.flatMap((frame, i) => frame.map((v, j) => Math.abs(v - after[i][j]))))
    assert.ok(peak > 0.3, name + ': the springs must move for this to prove anything, peak ' + peak)
    assert.ok(gap < 1e-9, `${name}: springs differ by ${gap}`)
  }
  function fresh() {
    const model = structuredClone(old)
    levelHead(model, pose)
    return model
  }

  // Refused input never changes the rig.
  const bad = [
    [{}, /Use drawnPose with/],
    [[], /Use drawnPose with/],
    [null, /Use drawnPose with/],
    [{ AngleZ: 40 }, /from -25 to 25/],
    [{ AngleZ: -26 }, /from -25 to 25/],
    [{ AngleZ: NaN }, /from -25 to 25/],
    [{ AngleZ: '5' }, /from -25 to 25/],
    [{ Nose: 3 }, /Unknown: Nose/],
    [{ EyeLOpen: 0.5 }, /Unknown: EyeLOpen/],
  ]
  const before = JSON.stringify(old)
  for (const [value, message] of bad) {
    const model = structuredClone(old)
    assert.throws(() => levelHead(model, value), message, JSON.stringify(value))
    assert.equal(JSON.stringify(model), before)
  }
  const twice = fresh()
  assert.throws(() => levelHead(twice, { AngleZ: -5 }), /already starts at -20/)
  const missing = structuredClone(old)
  missing.parameters = missing.parameters.filter((p) => p.id !== 'ParamAngleY')
  assert.throws(() => levelHead(missing, { AngleY: 3 }), /no AngleY/)
  const narrow = structuredClone(old)
  narrow.parameters.find((p) => p.id === 'ParamAngleZ').max = 10
  assert.throws(() => levelHead(narrow, { AngleZ: 15 }), /outside ParamAngleZ/)
  const fades = structuredClone(old)
  fades.deformers.find((d) => d.bindings?.length).bindings.push({ parameter: 'ParamAngleX', channel: 'opacity', from: 1, to: 0 })
  assert.throws(() => levelHead(fades, { AngleZ: 5, AngleX: 3 }), /fades with ParamAngleX/)
  const sameBefore = structuredClone(fades)
  assert.throws(() => levelHead(fades, { AngleZ: 5, AngleX: 3 }))
  assert.deepEqual(fades, sameBefore, 'A refused fade leaves the rig as it was')
  assert.equal(refused.code === 0, false)
  assert.match(refused.stderr, /Use drawnPose\.AngleZ from -25 to 25/)
  assert.ok(!fs.existsSync(path.join(kit, 'refused')), 'A refused pose writes no take')

  // The order in the command. Calibrate looks for the key at 0, so it runs before the zero moves and its change moves along.
  // The repertoire stores its targets minus the defaults, so it comes after. Scene values are absolute.
  assert.equal(staged.code, 0, staged.stderr)
  const { tools } = module
  const ordered = structuredClone(base)
  tools.calibrate(ordered)
  levelHead(ordered, pose)
  authorScene(ordered, tools.scene)
  authorRepertoire(ordered, tools.repertoire)
  assert.equal(read('staged'), JSON.stringify(ordered))
  const early = structuredClone(base)
  tools.calibrate(early)
  authorRepertoire(early, tools.repertoire)
  levelHead(early, pose)
  assert.notEqual(JSON.stringify(early), read('staged'), 'The fixture must tell the two orders apart')
  const result = JSON.parse(read('staged'))
  const key = result.parts.find((p) => p.id === 'face').warps.find((w) => w.parameter === 'ParamAngleX').keyforms.find((k) => k.value === -7)
  assert.ok(key.offsets.some((v) => v !== 0), 'The nudge of calibrate rests at the drawn pose')
  assert.equal(result.expressions.find((e) => e.id === 'tilted').parameters.find((p) => p.parameter === 'ParamAngleZ').value, 10)
  assert.equal(result.motions.Rehearsal[0].curves.find((c) => c.parameter === 'ParamAngleZ').keys[0][1], 0, 'Scene values stay absolute')
  assert.deepEqual(JSON.parse(read('staged', 'inspection.json')).calibration, { nudged: true })

  // The hint. A slanted drawing gets one line with the measured value and nothing is applied.
  const measure = (name) => drawnTilt(JSON.parse(read(name)), JSON.parse(read(name, 'inspection.json')).layers)
  const measured = measure('slanted')
  assert.ok(Math.abs(measured.degrees) >= 4 && Math.abs(measured.value) <= drawnLimit)
  const lines = (r) => r.stdout.split(/\r?\n/).filter((line) => /slants/.test(line))
  assert.equal(lines(slanted).length, 1)
  assert.match(lines(slanted)[0], new RegExp(`slants about ${Math.round(measured.degrees)}°.*drawnPose = \\{ AngleZ: ${measured.value} \\}`))
  assert.ok(
    JSON.parse(read('slanted')).parameters.filter((p) => /^ParamAngle[XYZ]$/.test(p.id)).every((p) => p.default === 0),
    'The hint changes nothing'
  )
  assert.ok(!('drawnPose' in JSON.parse(read('slanted', 'inspection.json'))))
  // The value of the hint is accepted, and then there is nothing left to point out.
  const taken = await run('slanted-drawn', { SLANT: '7', POSE: JSON.stringify({ AngleZ: measured.value }) })
  assert.equal(taken.code, 0, taken.stderr)
  assert.equal(lines(taken).length, 0, 'No hint once drawnPose is set')
  // A slant beyond the limit is named, but no value is offered that would be refused.
  assert.ok(Math.abs(measure('too-slanted').value) > drawnLimit)
  assert.match(lines(tooSlanted)[0], /more than drawnPose can level/)
  assert.doesNotMatch(lines(tooSlanted)[0], /AngleZ:/)
  assert.equal(measure('plain').value, 0)
  assert.equal(lines(plain).length, 0, 'A level drawing needs no hint')

  console.log('PASS · drawn pose: the resting picture stays, zero is the upright head, both ends work, springs and order hold')
}
