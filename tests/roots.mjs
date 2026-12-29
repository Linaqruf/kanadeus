// Ears, tails and extra limbs bend from the point where they grow, not from the top edge of their layer.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { rootBends } from '../kit/src/roots.js'

const run = promisify(execFile)
const width = 300,
  height = 380
// The ear stands on the head, the tail rises beside the body and its stripe follows it. The scarf hangs as usual.
const art = `
const boxes = {
  hair_back: [70, 60, 160, 170], body: [90, 215, 120, 160], face: [95, 80, 110, 130], nose: [148, 145, 4, 6],
  mouth: [138, 165, 24, 5], eye_R: [105, 120, 28, 16], eye_L: [167, 120, 28, 16],
  swing_hair_back__10Ear: [180, 10, 40, 70], swing_body__20Tail: [200, 230, 60, 110],
  piece_body__21Stripe: [235, 240, 20, 20], swing_body__30Scarf: [110, 220, 30, 90], detail_body__40Arm: [60, 240, 50, 80],
}
export const paint = (createCanvas) => Object.fromEntries(Object.entries(boxes).map(([id, box], i) => {
  const c = createCanvas(${width}, ${height}), g = c.getContext('2d')
  g.fillStyle = 'hsl(' + i * 29 + ' 60% 50%)'
  g.fillRect(...box)
  return [id + '.png', c]
}))
`
const follow = "export const follow = { piece_body__21Stripe: 'swing_body__20Tail' }\n"
const roots = {
  swing_hair_back__10Ear: [200, 79],
  swing_body__20Tail: [201, 335],
  detail_body__40Arm: { at: [108, 242], angle: 30, stiff: true },
}

// Where the bend carries a point of the canvas, in canvas pixels.
function moved(model, id, driver, value, [x, y]) {
  const p = model.parts.find((part) => part.id === id),
    keys = p.warps.find((w) => w.parameter === 'ParamDetail_' + driver).keyforms,
    offsets = keys.find((k) => k.value === value).offsets,
    cols = 6,
    rows = 10,
    u = ((x - width / 2 - p.transform.x) / p.width + 0.5) * cols,
    v = (0.5 - (height / 2 - y - p.transform.y) / p.height) * rows,
    i = Math.max(0, Math.min(cols - 1, Math.floor(u))),
    j = Math.max(0, Math.min(rows - 1, Math.floor(v)))
  const at = (a, b, axis) => offsets[2 * (b * (cols + 1) + a) + axis],
    mix = (axis) =>
      (at(i, j, axis) * (i + 1 - u) + at(i + 1, j, axis) * (u - i)) * (j + 1 - v) +
      (at(i, j + 1, axis) * (i + 1 - u) + at(i + 1, j + 1, axis) * (u - i)) * (v - j)
  return [mix(0) * p.width, -mix(1) * p.height]
}

export async function checkRoots(offline, library) {
  const cwd = path.join(library, 'bend roots')
  for (const [name, body] of Object.entries(offline)) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true })
    fs.writeFileSync(path.join(cwd, name), body)
  }
  fs.symlinkSync(path.resolve(import.meta.dirname, '../node_modules'), path.join(cwd, 'node_modules'), 'junction')
  const build = async (name, extra) => {
    fs.writeFileSync(path.join(cwd, name + '.mjs'), art + extra)
    await run(process.execPath, ['tools/rig.mjs', '--draw', name + '.mjs', 'take-' + name], { cwd })
    const read = (file) => JSON.parse(fs.readFileSync(path.join(cwd, 'take-' + name, file), 'utf8'))
    return { rig: read('character.iki'), report: read('inspection.json') }
  }
  const named = 'export const roots = ' + JSON.stringify(roots)
  const [plain, rooted, alone] = await Promise.all([
    build('plain', follow),
    build('rooted', follow + named),
    build('alone', named),
  ])
  const { rig } = rooted,
    far = (point) => Math.hypot(...point)

  // The default stays: a hanging scarf holds its top edge.
  assert.ok(far(moved(plain.rig, 'swing_body__30Scarf', '30Scarf', 1, [125, 221])) < 0.1)
  assert.ok(moved(plain.rig, 'swing_body__30Scarf', '30Scarf', 1, [125, 308])[0] > 5)
  // That default tears an ear off the head, which is why roots exist.
  assert.ok(far(moved(plain.rig, 'swing_hair_back__10Ear', '10Ear', 1, [200, 79])) > 5)

  for (const [id, driver, root, tip] of [
    ['swing_hair_back__10Ear', '10Ear', [200, 79], [200, 12]],
    ['swing_body__20Tail', '20Tail', [201, 335], [255, 235]],
  ])
    for (const value of [-1, 1]) {
      assert.ok(far(moved(rig, id, driver, value, root)) < 0.6, id + ' has to stay on its support')
      assert.ok(moved(rig, id, driver, value, tip)[0] * value > 5, id + ' has to lean with the sign of its slider')
    }
  // A soft piece curves. Halfway up it has moved by about a quarter, a stiff one by half.
  const [half, whole] = [45.5, 12].map((y) => moved(rig, 'swing_hair_back__10Ear', '10Ear', 1, [200, y])[0])
  assert.ok(half / whole > 0.15 && half / whole < 0.35, 'The bend has to increase toward the tip')
  // The export works without any other one in the module.
  assert.deepEqual(
    moved(alone.rig, 'swing_hair_back__10Ear', '10Ear', 1, [200, 12]),
    moved(rig, 'swing_hair_back__10Ear', '10Ear', 1, [200, 12])
  )
  // The stripe was painted on the tail and has to stay there.
  const [stripe, tail] = [
    moved(rig, 'piece_body__21Stripe', '20Tail', 1, [245, 250]),
    moved(rig, 'swing_body__20Tail', '20Tail', 1, [245, 250]),
  ]
  assert.ok(far([stripe[0] - tail[0], stripe[1] - tail[1]]) < 0.6, 'A follower has to copy the bend from the root')

  // A stiff limb turns by the full angle and keeps its length.
  const hand = [62, 318],
    [dx, dy] = moved(rig, 'detail_body__40Arm', '40Arm', 1, hand),
    before = [hand[0] - 108, hand[1] - 242],
    after = [before[0] + dx, before[1] + dy],
    turned = Math.abs(Math.atan2(before[0] * after[1] - before[1] * after[0], before[0] * after[0] + before[1] * after[1]))
  assert.ok(Math.abs(far(after) - far(before)) < 0.5 && Math.abs((turned * 180) / Math.PI - 30) < 0.5)

  // Only the named bends change. Rest, springs and all other motion stay.
  assert.deepEqual(rooted.report.roots, roots)
  assert.equal(plain.report.roots, undefined)
  const rest = ({ rig }) => ({
    ...rig,
    parts: rig.parts.map((p) => ({ ...p, warps: p.warps?.filter((w) => !/_(10Ear|20Tail|40Arm)$/.test(w.parameter)) })),
  })
  assert.deepEqual(rest(rooted), rest(plain))
  for (const p of rig.parts)
    for (const w of p.warps ?? [])
      if (/Detail_/.test(w.parameter)) assert.ok(w.keyforms.find((k) => k.value === 0).offsets.every((v) => Math.abs(v) < 1e-12))

  // A root a pixel higher or lower on a level piece must not turn its slider around.
  const level = [334, 336].map((y) => {
    const model = structuredClone(plain.rig),
      tail = model.parts.find((p) => p.id === 'swing_body__20Tail')
    Object.assign(tail, { width: tail.width * 3 })
    const middle = height / 2 - tail.transform.y
    rootBends(model, { swing_body__20Tail: [width / 2 + tail.transform.x - tail.width / 2 + 2, middle + y - 335] })
    return tail.warps.find((w) => w.parameter === 'ParamDetail_20Tail').keyforms.at(-1).offsets.at(-1)
  })
  assert.ok(Math.abs(level[0]) > 0.02 && level[0] * level[1] > 0, 'A level piece keeps its direction: ' + level)

  const refuse = (value, message) => assert.throws(() => rootBends(structuredClone(plain.rig), value), message)
  refuse([], /map of layer IDs/)
  refuse({}, /map of layer IDs/)
  refuse({ piece_body__21Stripe: [245, 250] }, /detail or swing layer/)
  refuse({ swing_body__99Wing: [1, 1] }, /detail or swing layer/)
  refuse({ swing_body__20Tail: [201] }, /\[x, y\]/)
  refuse({ swing_body__20Tail: null }, /\[x, y\]/)
  refuse({ swing_body__20Tail: [20, 335] }, /outside its paint/)
  refuse({ swing_body__20Tail: { at: [201, 335], angle: 31 } }, /up to 30/)
  refuse({ swing_body__20Tail: { at: [201, 335], angle: 0 } }, /above 0/)
  console.log('PASS · ears, tails and extra limbs bend from the point where they grow')
}
