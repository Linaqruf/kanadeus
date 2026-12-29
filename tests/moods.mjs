// Tails bend along their line without losing length or width, ears turn at their root, and both follow the
// expression chosen in the player.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { IkiMotion, ParameterStore } from '@ikijs/engine'
import { loadIkiModel } from '@ikijs/format'
import { createCanvas } from '@napi-rs/canvas'
import { moodLoops, rigMoods } from '../kit/src/moods.js'
import { rehearse } from '../kit/src/dynamics.js'

const run = promisify(execFile)
const width = 360,
  height = 420
// The tail is a stroke of even width along its line. The dog carries a thick one on the other side.
const art = (mirror, thick) => `
const boxes = {
  hair_back: [70, 60, 160, 170], body: [90, 215, 120, 180], face: [95, 80, 110, 130], nose: [148, 145, 4, 6],
  mouth: [138, 165, 24, 5], eye_R: [105, 120, 28, 16], eye_L: [167, 120, 28, 16],
  swing_hair_back__10EarR: [80, 10, 40, 70], swing_hair_back__11EarL: [180, 10, 40, 70], piece_hair_back__12Inner: [192, 30, 16, 40],
}
export const paint = (createCanvas) => {
  const out = Object.fromEntries(Object.entries(boxes).map(([id, box], i) => {
    const c = createCanvas(${width}, ${height}), g = c.getContext('2d')
    g.fillStyle = 'hsl(' + i * 29 + ' 60% 50%)'
    g.fillRect(...box)
    return [id + '.png', c]
  }))
  const c = createCanvas(${width}, ${height}), g = c.getContext('2d')
  g.lineWidth = ${thick}
  g.strokeStyle = '#a06030'
  if (${mirror}) { g.translate(${width}, 0); g.scale(-1, 1) }
  g.moveTo(200, 350)
  g.bezierCurveTo(262, 385, 330, 350, 300, 262)
  g.stroke()
  out['swing_body__20Tail.png'] = c
  return out
}
export const roots = { swing_hair_back__10EarR: [100, 79], swing_hair_back__11EarL: { at: [200, 79] } }
export const follow = { piece_hair_back__12Inner: 'swing_hair_back__11EarL' }
`
// The middle of the stroke above.
const stroke = Array.from({ length: 7 }, (_, i) => {
  const t = i / 6,
    u = 1 - t
  return [0, 1].map((k) =>
    Math.round(u ** 3 * [200, 350][k] + 3 * u * u * t * [262, 385][k] + 3 * u * t * t * [330, 350][k] + t ** 3 * [300, 262][k])
  )
})
const ears = ['swing_hair_back__10EarR', 'swing_hair_back__11EarL']
const faces = `export const repertoire = { faces: {
  cross: { MouthForm: -0.7 }, left_shut: { EyeLOpen: 0 }, cheeky: { MouthForm: 0.4 }, gloomy: { MouthForm: -1 }
}, scenes: { Look: { intent: 'She looks aside.', play: (t) => ({ AngleX: 8 * Math.sin((Math.PI * t) / 5) }) } } }
`
const tail = 'ParamDetail_20Tail'
// The inner rim of a bend gets shorter, on a thick tail as well. Below this it looks crumpled.
const EDGE = 0.6

export async function checkMoods(offline, library, browser, studio) {
  const cwd = path.join(library, 'tail moods')
  for (const [name, body] of Object.entries(offline)) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true })
    fs.writeFileSync(path.join(cwd, name), body)
  }
  fs.symlinkSync(path.resolve(import.meta.dirname, '../node_modules'), path.join(cwd, 'node_modules'), 'junction')
  const write = (name, text) => fs.writeFileSync(path.join(cwd, name + '.mjs'), text)
  const build = async (name, text) => {
    write(name, text)
    const { stdout } = await run(process.execPath, ['tools/rig.mjs', '--draw', name + '.mjs', 'take-' + name], { cwd })
    const read = (file) => JSON.parse(fs.readFileSync(path.join(cwd, 'take-' + name, file), 'utf8'))
    return { rig: read('character.iki'), report: read('inspection.json'), stdout }
  }
  const named = (value) => 'export const moods = ' + JSON.stringify(value) + '\n'
  const flipped = stroke.map(([x, y]) => [width - x, y])
  const [plain, cat, dog] = await Promise.all([
    build('plain', art(false, 16) + faces),
    build(
      'cat',
      art(false, 16) +
        faces +
        named({ tails: { swing_body__20Tail: stroke }, ears, faces: { cheeky: 'happy' } }) +
        "moods.scene = (t) => (t < 5 ? 'calm' : { calm: 0.5, sad: 0.5 })\n" +
        'export const scene = (t) => ({ AngleX: 5 * Math.sin((Math.PI * t) / 5), Detail_20TailCurl: 0.25 })\n'
    ),
    build('dog', art(true, 44) + faces + named({ animal: 'dog', tails: { swing_body__20Tail: { line: flipped, front: true } }, ears })),
  ])

  // Positions of the mesh in canvas pixels, with the shapes added up as the player does.
  const shape = (rig, id, values = {}) => {
    const p = rig.parts.find((q) => q.id === id),
      sum = new Float64Array(p.mesh.vertices.length)
    for (const w of p.warps ?? []) {
      const key = w.keyforms.find((k) => k.value === (values[w.parameter.replace('ParamDetail_', '')] ?? 0))
      if (key) key.offsets.forEach((v, i) => (sum[i] += v))
    }
    if (p.warp2d) {
      const at = (list, id) => list.indexOf(values[id.replace('ParamDetail_', '')] ?? 0),
        { valuesX, valuesY, parameter, parameterY, keyforms2d } = p.warp2d
      keyforms2d[at(valuesY, parameterY) * valuesX.length + at(valuesX, parameter)].offsets.forEach((v, i) => (sum[i] += v))
    }
    const out = []
    for (let i = 0; i < sum.length; i += 2)
      out.push([
        width / 2 + p.transform.x + (p.mesh.vertices[i] + sum[i]) * p.width,
        height / 2 - p.transform.y - (p.mesh.vertices[i + 1] + sum[i + 1]) * p.height,
      ])
    return out
  }
  const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
  const areas = (rig, points) => {
    const { indices } = rig.parts.find((q) => q.id === 'swing_body__20Tail').mesh,
      out = []
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [points[indices[i]], points[indices[i + 1]], points[indices[i + 2]]]
      out.push((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))
    }
    return out
  }
  for (const { rig, report } of [cat, dog]) {
    const id = 'swing_body__20Tail',
      rest = shape(rig, id),
      rows = rest.length / 5,
      middle = (points, i) => points[i * 5 + 2]
    const angle = (points, i) => Math.atan2(middle(points, i + 1)[1] - middle(points, i)[1], middle(points, i + 1)[0] - middle(points, i)[0])
    const turned = (points, i) => Math.abs(((angle(points, i) - angle(rest, i)) * 180) / Math.PI)
    for (const values of [{ '20TailSway': 1 }, { '20TailSway': -1 }, { '20TailFollow': 1 }, { '20TailCurl': 1 }, { '20TailCurl': -1 }]) {
      const now = shape(rig, id, values)
      assert.ok(Math.max(...now.map((v, i) => far(v, rest[i]))) > 12, 'The tail has to move: ' + JSON.stringify(values))
      assert.ok(far(middle(now, 2), middle(rest, 2)) < 0.1, 'The root stays')
      for (let i = 2; i < rows - 3; i++) {
        const along = far(middle(now, i), middle(now, i + 1)) / far(middle(rest, i), middle(rest, i + 1)),
          across = far(now[i * 5], now[i * 5 + 4]) / far(rest[i * 5], rest[i * 5 + 4])
        assert.ok(Math.abs(along - 1) < 0.02 && Math.abs(across - 1) < 0.02, 'Length and width stay: ' + [along, across])
        for (const edge of [0, 4]) {
          const rim = far(now[i * 5 + edge], now[i * 5 + 5 + edge]) / far(rest[i * 5 + edge], rest[i * 5 + 5 + edge])
          assert.ok(rim > EDGE, 'The inner edge may not crumple: ' + rim)
        }
      }
    }
    // Every slider at its end at once must not fold the drawing over.
    const flat = areas(rig, rest)
    for (const a of [-1, 1])
      for (const b of [-1, 1])
        for (const c of [-1, 1])
          assert.ok(
            areas(rig, shape(rig, id, { '20TailSway': a, '20TailFollow': b, '20TailCurl': c })).every((v, i) => Math.abs(flat[i]) < 1 || v * flat[i] > 0),
            'No folds at ' + [a, b, c]
          )
    // The wave travels. The root answers to the first shape and the middle to the second.
    const sway = shape(rig, id, { '20TailSway': 1 }),
      trail = shape(rig, id, { '20TailFollow': 1 }),
      half = 2 + Math.round((32 * 0.5) / 1.15)
    assert.ok(turned(sway, 2) > 2 * turned(trail, 2) && turned(trail, half) > 3 * turned(sway, half), 'The bend has to run toward the tip')
    // At rest every texture sample stays where it was painted.
    const p = rig.parts.find((q) => q.id === id),
      { uv } = p.texture
    p.mesh.vertices.forEach((v, i) => {
      const [k, origin, size] = i % 2 ? [0.5 - v, uv.y, uv.height] : [v + 0.5, uv.x, uv.width]
      assert.ok(Math.abs(p.mesh.uvs[i] - origin - k * size) < 1e-9, 'The resting picture may not change')
      assert.ok(k > -1e-9 && k < 1 + 1e-9)
    })
    assert.ok(report.moods.tails[id].wave > 4)
  }
  const value = (keys, t) => {
    const i = Math.max(1, keys.findIndex(([at]) => at >= t)),
      [a, b] = [keys[i - 1], keys[i]]
    return a[1] + ((b[1] - a[1]) * (t - a[0])) / (b[0] - a[0])
  }
  // No mood carries the tail over the edge, where it would be cut off.
  const between = (list, v) => {
    const i = Math.max(0, Math.min(list.length - 2, list.findIndex((k) => k >= v) - 1))
    return [i, (v - list[i]) / (list[i + 1] - list[i])]
  }
  const beyond = (rig, clip) => {
    const p = rig.parts.find((q) => q.id === 'swing_body__20Tail'),
      { pivot, bindings } = rig.deformers.find((d) => d.id === 'tail_20Tail'),
      { to } = bindings.find((b) => b.parameter === tail + 'Lift'),
      curl = p.warps.find((w) => w.parameter === tail + 'Curl').keyforms,
      { valuesX, valuesY, keyforms2d } = p.warp2d
    let worst = -Infinity
    for (let n = 0; n <= 60; n++) {
      const at = (k) => value(clip.curves.find((c) => c.parameter === tail + k).keys, (n / 60) * clip.duration),
        [i, u] = between(valuesX, at('Sway')),
        [j, v] = between(valuesY, at('Follow')),
        [k, w] = between(curl.map((q) => q.value), at('Curl')),
        turn = (at('Lift') * to * Math.PI) / 180,
        cell = (a, b, m) => keyforms2d[b * valuesX.length + a].offsets[m],
        sum = p.mesh.vertices.map(
          (z, m) =>
            z +
            (cell(i, j, m) * (1 - u) + cell(i + 1, j, m) * u) * (1 - v) +
            (cell(i, j + 1, m) * (1 - u) + cell(i + 1, j + 1, m) * u) * v +
            curl[k].offsets[m] * (1 - w) +
            curl[k + 1].offsets[m] * w
        )
      for (let m = 0; m < sum.length; m += 2) {
        const x = p.transform.x + sum[m] * p.width - pivot.x,
          y = p.transform.y + sum[m + 1] * p.height - pivot.y,
          X = pivot.x + x * Math.cos(turn) - y * Math.sin(turn),
          Y = pivot.y + x * Math.sin(turn) + y * Math.cos(turn)
        worst = Math.max(worst, Math.abs(X) - width / 2, Math.abs(Y) - height / 2)
      }
    }
    return worst
  }
  for (const [name, { rig }] of [['cat', cat], ['dog', dog]])
    for (const [id, [clip]] of Object.entries(rig.loops)) assert.ok(beyond(rig, clip) < 7, name + ' leaves the canvas in ' + id + ' by ' + beyond(rig, clip))
  const limits = (take) => take.report.moods.tails.swing_body__20Tail
  assert.ok(limits(dog).wave < limits(cat).wave && limits(dog).curl < limits(cat).curl, 'A thick tail bends less than a slim one')

  // Raising turns the tail up on either side. The spring still answers to the body.
  const lift = ({ rig }) => rig.deformers.find((d) => d.id === 'tail_20Tail').bindings.find((b) => b.parameter === tail + 'Lift')
  assert.ok(lift(cat).to > 0 && lift(dog).to < 0)
  assert.deepEqual(cat.rig.physics.find((q) => q.output.parameter === tail).inputs.map((q) => q.parameter), ['ParamBodyAngleX', 'ParamBodyAngleZ'])
  const z = ({ rig }, id) => rig.parts.find((q) => q.id === id).order
  assert.ok(z(plain, 'swing_body__20Tail') > z(plain, 'body') && z(cat, 'swing_body__20Tail') < z(cat, 'body'), 'A tail grows behind the body')
  assert.ok(z(dog, 'swing_body__20Tail') > z(dog, 'body'), 'front keeps it before the body')

  // Ears fold outward and down, and take the paint on them along.
  for (const [id, label, side] of [[ears[0], '10EarR', -1], [ears[1], '11EarL', 1]]) {
    const rest = shape(cat.rig, id),
      down = shape(cat.rig, id, { [label + 'Pose']: -1 }),
      up = shape(cat.rig, id, { [label + 'Pose']: 1 }),
      foot = 10 * 7 + 3
    assert.ok(far(down[foot], rest[foot]) < 1.5, 'The ear stays on the head')
    for (const corner of [foot - 3, foot + 3]) assert.ok(far(down[corner], rest[corner]) < 9, 'The whole foot stays: ' + far(down[corner], rest[corner]))
    assert.ok((down[3][0] - rest[3][0]) * side > 20 && down[3][1] - rest[3][1] > 10, 'The tip falls outward')
    assert.ok((up[3][0] - rest[3][0]) * side <= 0 && up[3][1] < rest[3][1], 'The tip rises')
  }
  const inner = (v) => shape(cat.rig, 'piece_hair_back__12Inner', { '11EarLPose': v })
  assert.ok(far(inner(-1)[3], inner(0)[3]) > 15, 'Paint that follows an ear moves with it')

  // One loop per expression. Clips close without a jump.
  // The generator may bring more faces of its own.
  const expected = {
    smile: 'happy', laugh: 'happy', surprised: 'surprised', relieved: 'calm', cross: 'annoyed', left_shut: 'calm', cheeky: 'happy', gloomy: 'sad',
  }
  for (const [face, mood] of Object.entries(expected)) assert.equal(cat.report.moods.faces[face], mood, face)
  assert.match(cat.stdout, /Moods cat · .*cross → annoyed/)
  const { loops } = cat.rig
  for (const id of ['Idle', 'Listening', 'Thinking', 'smile', 'cross', 'left_shut', 'cheeky', 'gloomy']) {
    const [clip] = loops[id],
      own = clip.curves.filter((c) => c.parameter.startsWith('ParamDetail_'))
    assert.equal(own.length, 6, id + ' needs four tail curves and two ear curves')
    for (const { keys } of own) {
      assert.deepEqual([keys[0][0], keys.at(-1)[0]], [0, clip.duration])
      assert.ok(Math.abs(keys[0][1] - keys.at(-1)[1]) < 1e-4, 'The loop closes: ' + id)
    }
  }
  assert.equal(loops.relieved, undefined, 'A calm expression keeps the idle loop')
  const last = (id, parameter) => loops[id][0].curves.find((c) => c.parameter === parameter).keys.map(([, v]) => v)
  assert.ok(Math.max(...last('left_shut', 'ParamDetail_11EarLPose')) <= -0.7 && Math.max(...last('left_shut', 'ParamDetail_10EarRPose')) > -0.1, 'A wink takes the ear on its side')
  assert.notEqual(dog.rig.loops.smile[0].duration, loops.smile[0].duration, 'A dog wags where a cat holds still')

  // A scene keeps the tail alive, and its own values win.
  const curve = (name, parameter) => cat.rig.motions[name][0].curves.find((c) => c.parameter === parameter)?.keys
  assert.ok(curve('Scene_Look', tail + 'Sway')?.length > 20 && curve('Rehearsal', tail + 'Sway')?.length > 20)
  for (const k of ['Sway', 'Follow', 'Lift', 'Curl']) {
    const keys = curve('Scene_Look', tail + k)
    assert.ok(Math.abs(keys[0][1] - keys.at(-1)[1]) < 1e-3, 'The scene ends where it began: ' + k)
  }
  assert.ok(value(curve('Rehearsal', tail + 'Lift'), 2) > -0.05 && value(curve('Rehearsal', tail + 'Lift'), 8) < -0.15, 'Weights mix two moods')
  assert.ok(curve('Rehearsal', tail + 'Curl').every(([, v]) => v === 0.25), 'A control keyed by the scene stays with the scene')

  // The engine plays it: idle moves by itself, and the loop of an expression lowers the ears.
  const model = loadIkiModel(JSON.stringify(cat.rig)),
    store = new ParameterStore(model.parameters),
    motion = new IkiMotion(model, store.get.bind(store), store.set.bind(store))
  const watch = (from, to) => {
    const seen = []
    for (let t = from; t < to; t += 16) {
      motion.update(t)
      seen.push(store.get(tail + 'Sway'))
    }
    return Math.max(...seen) - Math.min(...seen)
  }
  assert.ok(watch(1, 5000) > 0.8, 'The idle tail sweeps')
  assert.ok(motion.setLoop('cross'))
  watch(5000, 6500)
  assert.ok(store.get('ParamDetail_10EarRPose') < -0.75 && store.get('ParamDetail_11EarLPose') < -0.75)

  // The same through the menu of the finished page.
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } })
  try {
    page.setDefaultTimeout(15000)
    await page.goto(pathToFileURL(path.join(cwd, 'take-cat/index.html')).href)
    await page.waitForFunction(() => /Idle/.test(document.querySelector('#status').textContent))
    const ear = () => page.evaluate(() => Number(document.querySelector('#detailControls [aria-label="11EarL pose"]').value))
    const reach = (low, high) =>
      page.waitForFunction(
        ([a, b]) => {
          const v = Number(document.querySelector('#detailControls [aria-label="11EarL pose"]').value)
          return v >= a && v <= b
        },
        [low, high]
      )
    assert.ok((await ear()) > -0.45)
    await page.selectOption('#emotion', 'cross')
    await reach(-0.82, -0.78)
    await page.selectOption('#emotion', 'relieved')
    await reach(-0.05, 0.05)
    await page.selectOption('#emotion', 'gloomy')
    await reach(-0.67, -0.63)
    await page.click('#home')
    await reach(-0.05, 0.05)
  } finally {
    await page.close()
  }

  // The dog has no scene of its own. Its tail goes on while the standard exercise moves the head.
  assert.equal(dog.rig.motions?.Rehearsal, undefined)
  const act = rehearse(loadIkiModel(JSON.stringify(dog.rig)), (t) => ({ AngleX: 20 * Math.sin((Math.PI * t) / 5) }), 10),
    sway = Array.from({ length: 101 }, (_, i) => act(i / 10)['Detail_20TailSway'])
  assert.ok(Math.max(...sway) - Math.min(...sway) > 0.8, 'The tail moves in the standard exercise')
  assert.ok(Math.abs(sway[0] - sway[100]) < 0.02, 'The exercise ends where it began')
  assert.ok(act(2.5).AngleX > 19)

  // The studio's list of resting faces moves tail and ears as well.
  const desk = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  try {
    desk.setDefaultTimeout(15000)
    await desk.goto(studio)
    await desk.waitForSelector('body[data-ready]')
    const c = createCanvas(width, height)
    c.getContext('2d').fillRect(90, 80, 120, 300)
    await desk.setInputFiles('#inputArt', { name: 'Cat.png', mimeType: 'image/png', buffer: c.toBuffer('image/png') })
    await desk.waitForSelector('#loaded')
    await desk.fill('#direction', 'Look around.')
    await desk.click('#prepare')
    await desk.waitForSelector('#modal[open]')
    await desk.keyboard.press('Escape')
    await desk.setInputFiles('#inputProof', { name: 'cat.iki', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(cat.rig)) })
    await desk.waitForFunction(() => document.querySelector('#sceneTitle').textContent === 'cat.iki')
    await desk.click('#inspectRig')
    await desk.evaluate(() => { for (const d of document.querySelectorAll('#knobs details')) d.open = true })
    await desk.selectOption('#expression', 'cross')
    await desk.waitForFunction(() => document.querySelector('[data-control="ParamDetail_11EarLPose"]').value < -0.75)
  } finally {
    await desk.close()
  }

  // The words in a name decide, not a shorter word inside of them.
  const words = { unhappy: 'sad', chagrin: 'sad', displeased: 'annoyed', happy: 'happy', grin: 'happy' },
    other = structuredClone(plain.rig)
  other.expressions = Object.keys(words).map((id) => ({ id, parameters: [{ parameter: 'ParamMouthForm', value: 0.5, blend: 'add' }] }))
  const wish = { ears }
  const guessed = moodLoops(other, wish, rigMoods(other, wish, { roots: { [ears[0]]: [100, 79], [ears[1]]: [200, 79] } }))
  assert.deepEqual(guessed.faces, words)

  // Without the export nothing is added.
  assert.equal(plain.report.moods, undefined)
  assert.equal(plain.rig.loops?.Idle, undefined)
  assert.ok(!plain.rig.parameters.some((q) => /(Sway|Follow|Lift|Curl|Pose)$/.test(q.id) && q.id.startsWith('ParamDetail_')))

  // Mistakes get an answer that names them.
  const alpha = (id, cut = 0) => {
    const data = new Uint8ClampedArray(4 * (width - 2 * cut) * height)
    for (const [x, y] of Array.from({ length: 400 }, (_, i) => {
      const u = (i / 400) * (stroke.length - 1),
        k = Math.floor(u)
      return [0, 1].map((n) => Math.round(stroke[k][n] + (stroke[k + 1][n] - stroke[k][n]) * (u - k)))
    }))
      for (let b = -6; b <= 6; b++) for (let a = -6; a <= 6; a++) data[4 * ((y + b) * (width - 2 * cut) + x + a - cut) + 3] = 255
    return { data, width: width - 2 * cut, height }
  }
  const roots = { [ears[0]]: [100, 79] }
  // With hardly any margin beside the tail the moods move less and are named.
  const tight = structuredClone(plain.rig),
    cut = 18
  tight.canvas.width -= 2 * cut
  const near = rigMoods(tight, { tails: { swing_body__20Tail: stroke.map(([x, y]) => [x - cut, y]) } }, { alpha: (id) => alpha(id, cut) })
  assert.deepEqual([near.cramped, cat.report.moods.cramped], [['annoyed'], []], 'Only the wide lashing has no room')
  const widest = (mood) => Math.max(...Array.from({ length: 84 }, (_, i) => near.one(mood, i / 10)[tail + 'Sway']))
  assert.ok(widest('annoyed') < 0.7 && widest('calm') > 0.49)
  const refuse = (moods, message, more) => assert.throws(() => rigMoods(structuredClone(plain.rig), moods, { alpha, roots, ...more }), message)
  refuse([], /object with tails or ears/)
  refuse({}, /at least one tail or ear/)
  refuse({ tail: {} }, /Unknown setting tail/)
  refuse({ animal: 'fish', ears }, /cat or dog/)
  refuse({ animal: 'toString', ears }, /cat or dog/)
  refuse({ ears: 'left' }, /list of layer IDs/)
  refuse({ ears, scene: 'happy' }, /function of seconds/)
  refuse({ ears }, /Name the root of swing_hair_back__11EarL/)
  refuse({ ears: ['face'] }, /detail or swing layers/)
  refuse({ tails: { body: stroke } }, /detail or swing layer/)
  refuse({ tails: { swing_body__20Tail: stroke.slice(0, 2) } }, /3 to 16 points/)
  refuse({ tails: { swing_body__20Tail: null } }, /3 to 16 points/)
  refuse({ tails: { swing_body__20Tail: [...stroke, [400, 200]] } }, /leaves the canvas/)
  refuse({ tails: { swing_body__20Tail: stroke.slice(0, 5) } }, /shorter than its paint/)
  refuse({ tails: { swing_body__20Tail: [[20, 20], [40, 30], [60, 20]] } }, /shorter than its paint|does not follow its paint/)
  refuse({ tails: { swing_body__20Tail: stroke } }, /has no followers/, { follow: { piece_body__21Stripe: 'swing_body__20Tail' } })
  await assert.rejects(build('unknown', art(false, 16) + named({ tails: { swing_body__20Tail: stroke }, faces: { jolly: 'happy' } })), /unknown expression jolly/)
  await assert.rejects(build('alone', art(false, 16) + named({ tails: { swing_body__20Tail: stroke } }) + "moods.scene = () => 'calm'\n"), /needs an exported scene/)
  await assert.rejects(build('wrong', art(false, 16) + named({ tails: { swing_body__20Tail: stroke }, faces: { smile: 'giddy' } })), /Unknown mood giddy/)
  console.log('PASS · tails keep their length in every pose, ears stay on the head, and both follow the expression')
}
