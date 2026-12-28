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
  paint('reference.png', stack)
  for (const layer of stack) paint('parts/' + layer[0] + '.png', [layer], layer[0] === 'face' ? features : [])
  const layers = stack.map(([id]) => ({ id, visible: id + '.png' }))
  fs.writeFileSync(path.join(cwd, 'parts/manifest.json'), JSON.stringify({ width: 300, height: 380, layers }))
  fs.writeFileSync(path.join(cwd, 'commission.json'), JSON.stringify({ artwork: 'cutout' }))

  await run(process.execPath, ['tools/rig.mjs', '--cutout', 'parts', 'take'], { cwd })
  const { parts } = JSON.parse(fs.readFileSync(path.join(cwd, 'take/character.iki'), 'utf8'))
  const ids = parts.sort((a, b) => a.order - b.order).map((p) => p.id)
  const arm = (side) => ['elbow_' + side, 'forearm_' + side, 'arm_' + side]
  assert.deepEqual(ids.slice(0, 8), ['body', ...arm('R'), ...arm('L'), 'face'], 'Keep both arms between body and face')
  console.log('PASS · arms with original pixels bend at the elbow and keep their place in the stack')
}
