// A layer whose paint lies outside its mesh is named, and nothing else changes.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { createCanvas } from '@napi-rs/canvas'
import { clippedLine } from '../kit/src/clipped.js'

const run = promisify(execFile)
const width = 300,
  height = 520
const layers = {
  hair_back: ['#803020', [70, 30, 160, 200]],
  body: ['#3c5a78', [90, 215, 120, 280]],
  // One role, several parts: each arm is an upper arm, an elbow and a forearm.
  arm_R: ['#a8c0d8', [48, 220, 40, 220]],
  arm_L: ['#a8c0d8', [212, 220, 40, 220]],
  eye_R: ['#224466', [105, 120, 28, 16]],
  eye_L: ['#224466', [167, 120, 28, 16]],
  nose: ['#c08070', [148, 145, 4, 6]],
  mouth: ['#a04848', [138, 165, 24, 5]],
}
// An oval head with the jaw line drawn in. Each ear is a block beside the temple.
function head(...ears) {
  const canvas = createCanvas(width, height),
    g = canvas.getContext('2d')
  g.fillStyle = '#fcd4bc'
  g.beginPath()
  g.moveTo(90, 60)
  g.lineTo(210, 60)
  g.lineTo(210, 140)
  g.quadraticCurveTo(205, 180, 150, 212)
  g.quadraticCurveTo(95, 180, 90, 140)
  g.fill()
  g.strokeStyle = '#30180f'
  g.lineWidth = 4
  g.beginPath()
  g.moveTo(208, 145)
  g.quadraticCurveTo(202, 179, 150, 209)
  g.quadraticCurveTo(98, 179, 92, 145)
  g.stroke()
  for (const x of ears) g.fillRect(x, 105, 42, 34)
  return canvas
}
// Two loose strokes beside the head. The mesh follows the head and leaves the left one out.
function strays() {
  const canvas = head(),
    g = canvas.getContext('2d')
  g.fillStyle = '#fcd4bc'
  g.fillRect(230, 90, 30, 30)
  g.fillRect(30, 170, 30, 30)
  return canvas
}
// A plain mark with paint up to every edge of its box, drawn on the face.
function mark() {
  const canvas = createCanvas(width, height),
    g = canvas.getContext('2d')
  g.fillStyle = '#c05050'
  g.fillRect(120, 70, 60, 24)
  return canvas
}

// A trusted drawing module: it paints the PNGs of a folder and then changes the face mesh in calibrate.
// cut drops the right half of the face triangles. cover replaces the mesh by one quad over the whole tile.
const fitting = `import fs from 'node:fs'
import path from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
export async function paint() {
  const out = {}
  for (const file of fs.readdirSync(process.env.LAYERS)) {
    const image = await loadImage(fs.readFileSync(path.join(process.env.LAYERS, file))),
      canvas = createCanvas(image.width, image.height)
    canvas.getContext('2d').drawImage(image, 0, 0)
    out[file] = canvas
  }
  return out
}
export function calibrate(model) {
  const face = model.parts.find((p) => p.id === 'face'),
    { uvs, indices } = face.mesh,
    xs = uvs.filter((_, i) => i % 2 === 0),
    left = Math.min(...xs),
    right = Math.max(...xs),
    top = Math.min(...uvs.filter((_, i) => i % 2)),
    bottom = Math.max(...uvs.filter((_, i) => i % 2))
  if (process.env.FIT === 'cut')
    face.mesh.indices = indices.filter((_, i) => {
      const t = i - (i % 3)
      return (uvs[2 * indices[t]] + uvs[2 * indices[t + 1]] + uvs[2 * indices[t + 2]]) / 3 < (left + right) / 2
    })
  else {
    face.mesh = {
      vertices: [-0.5, 0.5, 0.5, 0.5, 0.5, -0.5, -0.5, -0.5],
      uvs: [left, top, right, top, right, bottom, left, bottom],
      indices: [0, 1, 2, 0, 2, 3],
    }
    for (const warp of face.warps) for (const keyform of warp.keyforms) keyform.offsets = new Array(8).fill(0)
  }
}
`

export async function checkClippedPaint(kit, folder) {
  assert.ok(kit['src/clipped.js'], 'The kit must carry src/clipped.js')
  const make = (name, patch = {}) => {
    const cwd = path.join(folder, name)
    for (const [file, body] of Object.entries({ ...kit, ...patch })) {
      fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true })
      fs.writeFileSync(path.join(cwd, file), body)
    }
    fs.symlinkSync(path.resolve(import.meta.dirname, '../node_modules'), path.join(cwd, 'node_modules'), 'junction')
    return cwd
  }
  const real = make('clipped kit')
  // The same kit with the finding code reduced to nothing.
  const quiet = make('quiet kit', {
    'src/clipped.js': 'export const clippedPaint = () => []\nexport const clippedLine = () => ""\n',
  })
  const build = async (cwd, name, face, extra = {}, fit) => {
    const input = path.join(cwd, name)
    fs.mkdirSync(input)
    fs.writeFileSync(path.join(input, 'face.png'), face.toBuffer('image/png'))
    for (const [id, [color, box]] of Object.entries(layers)) {
      const canvas = createCanvas(width, height),
        g = canvas.getContext('2d')
      g.fillStyle = color
      g.fillRect(...box)
      fs.writeFileSync(path.join(input, id + '.png'), canvas.toBuffer('image/png'))
    }
    for (const [id, canvas] of Object.entries(extra)) fs.writeFileSync(path.join(input, id + '.png'), canvas.toBuffer('image/png'))
    const args = fit ? ['tools/rig.mjs', '--draw', 'fit.mjs', 'take-' + name] : ['tools/rig.mjs', name, 'take-' + name]
    const { stdout } = await run(process.execPath, args, { cwd, env: { ...process.env, LAYERS: input, FIT: fit } })
    const take = path.join(cwd, 'take-' + name)
    return {
      stdout,
      iki: fs.readFileSync(path.join(take, 'character.iki')),
      info: JSON.parse(fs.readFileSync(path.join(take, 'inspection.json'), 'utf8')),
      take,
    }
  }

  const one = await build(real, 'one', strays())
  assert.equal(one.info.clippedPaint?.length, 1, 'Loose strokes must name one layer')
  const [found] = one.info.clippedPaint
  assert.equal(found.role, 'face')
  assert.ok(found.samples > 300 && found.share > 2, `The face loses ${found.samples} samples, ${found.share} %`)
  assert.ok(found.at.length >= 1 && found.at.length <= 3)
  const [p] = found.at
  assert.ok(p.x > 30 && p.x < 60 && p.y > 170 && p.y < 200, 'The first position lies on the lost stroke: ' + JSON.stringify(p))
  const lines = one.stdout.split(/\r?\n/).filter((s) => s.startsWith('face loses '))
  assert.equal(lines.length, 1, 'One plain line for the layer')
  assert.equal(lines[0], clippedLine(found))
  assert.ok(lines[0].includes(found.samples + ' ') && lines[0].includes(found.at[0].x + ',' + found.at[0].y))

  // Normal heads lose only a rim and say nothing.
  for (const [name, ears] of Object.entries({ plain: [], pair: [50, 208] })) {
    const { stdout, info } = await build(real, name, head(...ears))
    assert.ok(!('clippedPaint' in info), 'A normal head (' + name + ') is not named')
    assert.doesNotMatch(stdout, /loses/)
  }

  // A regular grid on a detail part covers its whole tile, also next to a face that is named.
  const detail = await build(real, 'detail', strays(), { detail_face__mark: mark() })
  assert.deepEqual(detail.info.clippedPaint.map((f) => f.role), ['face'])
  assert.ok(detail.info.layers.some((l) => l.role === 'detail_face__mark'))

  // The warning follows the saved rig. A fitting module that cuts away half of a normal face makes it lose paint
  // that the generated mesh still covered, and one that covers the stray strokes takes the warning away.
  fs.writeFileSync(path.join(real, 'fit.mjs'), fitting)
  for (const [name, face, fit] of [['cut', head(), 'cut'], ['cover', strays(), 'cover']]) {
    const { stdout, info } = await build(real, name, face, {}, fit)
    const printed = stdout.split(/\r?\n/).filter((l) => l.startsWith('face loses '))
    if (fit === 'cut') {
      assert.equal(info.clippedPaint?.map((f) => f.role).join(), 'face', 'A mesh cut by calibrate loses paint')
      assert.ok(info.clippedPaint[0].share > 10, 'Half the face is lost: ' + info.clippedPaint[0].share + ' %')
      assert.deepEqual(printed, [clippedLine(info.clippedPaint[0])], 'The printed line is the one in inspection.json')
    } else {
      assert.ok(!('clippedPaint' in info), 'A mesh that covers the strokes loses nothing')
      assert.deepEqual(printed, [])
    }
  }

  // The warning never changes the rig: same bytes, same report apart from the new key.
  for (const [name, face, extra] of [
    ['one', strays()],
    ['plain', head()],
    ['detail', strays(), { detail_face__mark: mark() }],
  ]) {
    const quietly = await build(quiet, name, face, extra)
    const loud = name === 'one' ? one : name === 'detail' ? detail : await build(real, 'again', face)
    assert.ok(quietly.iki.equals(loud.iki), 'character.iki differs with the finding code in ' + name)
    const { clippedPaint, ...rest } = loud.info
    assert.deepEqual(rest, quietly.info)
    assert.equal(quietly.info.clippedPaint, undefined)
  }

  // The review adds one flag per layer, the same line the build printed.
  await run(process.execPath, ['tools/review.mjs', one.take, 'check-one'], { cwd: real, timeout: 120000 })
  const { flags } = JSON.parse(fs.readFileSync(path.join(real, 'check-one', 'report.json'), 'utf8'))
  assert.deepEqual(flags.filter((s) => s.startsWith('face loses ')), [clippedLine(found)])
  console.log('PASS · paint outside the mesh is named, normal heads and detail parts are not, the rig stays byte for byte')
}
