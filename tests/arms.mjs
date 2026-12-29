// Arms with original pixels: the rig splits each painted arm and keeps it at its place in the stack.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { createCanvas } from '@napi-rs/canvas'

const run = promisify(execFile)
const features = [
  ['eye_R', '#224466', 105, 120, 28, 16],
  ['eye_L', '#224466', 167, 120, 28, 16],
  ['mouth', '#a04848', 138, 165, 24, 5],
]
// Back to front, as in the manifest.
const stack = [
  ['body', '#3c5a78', 90, 215, 120, 160],
  ['arm_R', '#fcd4bc', 60, 220, 24, 140],
  ['arm_L', '#fcd4bc', 216, 220, 24, 140],
  ['face', '#fcd4bc', 80, 50, 140, 160],
  ...features,
]

export async function checkCutoutArms(kit, folder) {
  const cwd = path.join(folder, 'cutout arms')
  for (const [name, body] of Object.entries(kit)) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true })
    fs.writeFileSync(path.join(cwd, name), body)
  }
  fs.symlinkSync(path.resolve(import.meta.dirname, '../node_modules'), path.join(cwd, 'node_modules'), 'junction')
  fs.mkdirSync(path.join(cwd, 'parts'))
  const paint = (file, layers, cut = []) => {
    const canvas = createCanvas(300, 380),
      g = canvas.getContext('2d')
    for (const [, color, ...box] of layers) {
      g.fillStyle = color
      g.fillRect(...box)
    }
    for (const [, , ...box] of cut) g.clearRect(...box)
    fs.writeFileSync(path.join(cwd, file), canvas.toBuffer('image/png'))
  }
  // The hidden paint of an arm is what the layers above cover, so it overlaps every one of them.
  const covered = ([, color, ...box], above) => {
    const canvas = createCanvas(300, 380),
      g = canvas.getContext('2d'),
      mask = createCanvas(300, 380),
      m = mask.getContext('2d')
    g.fillStyle = color
    g.fillRect(...box)
    for (const [, , ...other] of above) m.fillRect(...other)
    g.globalCompositeOperation = 'destination-in'
    g.drawImage(mask, 0, 0)
    return canvas
  }
  const build = async (name, layers, shelter = false) => {
    fs.mkdirSync(path.join(cwd, name))
    // The front layer owns a shared sample. What it covers is hidden paint.
    paint('reference.png', layers)
    const manifest = layers.map((layer, i) => {
      const [id] = layer,
        above = layers.slice(i + 1)
      paint(name + '/' + id + '.png', [layer], above)
      const entry = { id, visible: id + '.png' }
      if (shelter && id.startsWith('arm')) {
        fs.writeFileSync(path.join(cwd, name, id + '-hidden.png'), covered(layer, above).toBuffer('image/png'))
        entry.hidden = id + '-hidden.png'
      } else if (id.startsWith('arm') && above.some(([other]) => other === 'body')) {
        paint(name + '/' + id + '-hidden.png', [[id, layer[1], layer[2] + (id === 'arm_R' ? 30 : 0), layer[3], layer[4] - 30, layer[5]]])
        entry.hidden = id + '-hidden.png'
      }
      return entry
    })
    fs.writeFileSync(path.join(cwd, name, 'manifest.json'), JSON.stringify({ width: 300, height: 380, layers: manifest }))
    await run(process.execPath, ['tools/rig.mjs', '--cutout', name, 'take-' + name], { cwd })
    const { parts } = JSON.parse(fs.readFileSync(path.join(cwd, 'take-' + name, 'character.iki'), 'utf8'))
    return parts.sort((a, b) => a.order - b.order)
  }
  fs.writeFileSync(path.join(cwd, 'commission.json'), JSON.stringify({ artwork: 'cutout' }))
  const arm = (side) => ['elbow_' + side, 'forearm_' + side, 'arm_' + side]
  const order = ['body', ...arm('R'), ...arm('L'), 'face']

  const front = await build('front', stack)
  assert.deepEqual(front.slice(0, 8).map((p) => p.id), order, 'Keep both arms between body and face')
  assert.ok(!front.some((p) => p.occlusion), 'Arms in front of the body need no cover')

  // The usual drawing: the torso covers the inner side of both arms.
  const [body, armR, armL, ...rest] = stack
  const wide = ([id, color, x, y, w, h], from) => [id, color, x + from, y, w + 30, h]
  const back = await build('back', [wide(armR, 0), wide(armL, -30), body, ...rest])
  assert.deepEqual(back.slice(0, 8).map((p) => p.id), order)
  for (const p of back.slice(1, 7)) {
    const { by, parameter, stops } = p.occlusion
    assert.deepEqual([by, parameter], [['body'], 'ParamElbow' + p.id.at(-1)])
    assert.equal(stops[0].amount, 1, 'At rest the body covers ' + p.id)
    assert.equal(stops.at(-1).amount, p.id.startsWith('arm') ? 1 : 0, 'Only the bent forearm comes to the front')
  }
  // A side lock lies over the right arm. A small body piece touches neither arm, and where the
  // list puts it must not decide whether the arm shows over the lock.
  const lock = ['hair_side_R', '#6040a0', 55, 230, 30, 100],
    bangs = ['hair_front', '#8060c0', 75, 45, 150, 45],
    pin = ['piece_body__pin', '#ffd000', 145, 330, 10, 10],
    [, , , face, ...features2] = stack,
    base = [wide(armR, 0), wide(armL, -30), body, face, ...features2]
  const position = (parts, id) => parts.findIndex((p) => p.id === id)
  for (const [name, layers] of [
    ['pin-early', [wide(armR, 0), wide(armL, -30), body, pin, face, ...features2, bangs, lock]],
    ['pin-last', [...base, bangs, lock, pin]],
  ]) {
    const parts = await build(name, layers, true)
    assert.ok(position(parts, 'body') < position(parts, 'arm_R'), name + ': the arm comes in front of the body')
    assert.ok(position(parts, 'arm_R') < position(parts, 'hair_side_R'), name + ': the lock stays over the arm')
    assert.ok(position(parts, 'arm_L') > position(parts, 'body'), name + ': the other arm still passes the body')
  }

  // The same lock below the body: the arm cannot stay behind the lock and pass the body.
  const clash = await build('clash', [wide(armR, 0), wide(armL, -30), lock, body, face, ...features2, bangs], true).then(
    () => '',
    (error) => String(error.stderr)
  )
  for (const named of ['Cannot resolve cutout order', 'arm_R', 'hair_side_R', 'body'])
    assert.ok(clash.includes(named), 'The message names ' + named + ': ' + clash)
  console.log('PASS · arms with original pixels bend at the elbow, behind or in front of the body')
}
