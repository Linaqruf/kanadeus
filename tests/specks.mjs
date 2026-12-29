// Loose paint: the builder names traces beside a layer's drawing and stays silent about clean layers.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { createCanvas } from '@napi-rs/canvas'

const run = promisify(execFile)
const layers = {
  hair_back: ['#803020', [70, 30, 160, 200]],
  body: ['#3c5a78', [90, 215, 120, 160]],
  face: ['#fcd4bc', [80, 50, 140, 160]],
  eye_R: ['#224466', [105, 120, 28, 16]],
  eye_L: ['#224466', [167, 120, 28, 16]],
  // Two equal marks are a drawing, not a trace.
  nose: ['#c08070', [146, 145, 3, 3], [152, 145, 3, 3]],
  mouth: ['#a04848', [138, 165, 24, 5]],
}

export async function checkLoosePaint(kit, folder) {
  const cwd = path.join(folder, 'loose paint')
  for (const [name, body] of Object.entries(kit)) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true })
    fs.writeFileSync(path.join(cwd, name), body)
  }
  fs.symlinkSync(path.resolve(import.meta.dirname, '../node_modules'), path.join(cwd, 'node_modules'), 'junction')
  const build = async (name, extra = {}) => {
    fs.mkdirSync(path.join(cwd, name))
    for (const [id, [color, ...boxes]] of Object.entries(layers)) {
      const canvas = createCanvas(300, 380),
        g = canvas.getContext('2d')
      g.fillStyle = color
      for (const box of [...boxes, ...(extra[id] ?? [])]) g.fillRect(...box)
      fs.writeFileSync(path.join(cwd, name, id + '.png'), canvas.toBuffer('image/png'))
    }
    const { stdout } = await run(process.execPath, ['tools/rig.mjs', name, 'take-' + name], { cwd })
    const info = JSON.parse(fs.readFileSync(path.join(cwd, 'take-' + name, 'inspection.json'), 'utf8'))
    return { stdout, found: info.loosePaint }
  }

  const clean = await build('clean')
  assert.equal(clean.found, undefined, 'A clean stack needs no entry')
  assert.doesNotMatch(clean.stdout, /Loose paint/)

  // The first trace lies outside the body. The second consists of two diagonal samples.
  const dirty = await build('dirty', { body: [[217, 300, 3, 2]], hair_back: [[250, 40, 1, 1], [251, 41, 1, 1]] })
  const found = Object.fromEntries(dirty.found.map(({ role, ...trace }) => [role, trace]))
  assert.deepEqual(found, {
    body: { pieces: 1, pixels: 6, at: [[217, 300]], boxGrowth: 8 },
    hair_back: { pieces: 1, pixels: 2, at: [[250, 40]], boxGrowth: 14 },
  })
  assert.match(dirty.stdout, /Loose paint in body: 1 piece, 6 px near 217,300\. It makes the layer box 8 % larger\./)

  // Above the shoulders the same trace moves the pivots until the rig can't be built.
  await assert.rejects(build('broken', { body: [[236, 60, 3, 2]] }), ({ stderr }) => {
    assert.match(stderr, /Check this first:\r?\nLoose paint in body: 1 piece, 6 px near 236,60\./, 'Name the trace when the build fails')
    return true
  })

  // A layer of grain: far more loose dots than a spread into Math.max can take (about 125 000), and still quick.
  const { loosePaint } = await import(pathToFileURL(path.join(cwd, 'src/rig.js')).href)
  const side = 1000,
    grain = new Uint8Array(side * side * 4)
  for (let y = 0; y < 100; y++) for (let x = 0; x < 100; x++) grain[(y * side + x) * 4 + 3] = 255
  let dots = 0
  for (let y = 110; y < side && dots < 150000; y += 2)
    for (let x = 0; x < side && dots < 150000; x += 2, dots++) grain[(y * side + x) * 4 + 3] = 255
  assert.equal(dots, 150000)
  const began = Date.now(),
    trace = loosePaint(grain, side, { x: 0, y: 0, w: side, h: side })
  assert.deepEqual(
    { pieces: trace.pieces, pixels: trace.pixels, boxGrowth: trace.boxGrowth },
    { pieces: 150000, pixels: 150000, boxGrowth: 6983 },
    'Every dot is named and the box grows from 100 x 100 to the grain'
  )
  assert.ok(Date.now() - began < 5000, 'Naming 150 000 dots took ' + (Date.now() - began) + ' ms')
  console.log('PASS · the builder names loose paint, its place and how far it enlarges the layer')
}
