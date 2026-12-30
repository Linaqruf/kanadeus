// One visible ear: the face mesh still covers jaw and temple on the other side.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { createCanvas } from '@napi-rs/canvas'

const run = promisify(execFile)
const width = 300,
  height = 380
const layers = {
  hair_back: ['#803020', [70, 30, 160, 200]],
  body: ['#3c5a78', [90, 215, 120, 160]],
  eye_R: ['#224466', [105, 120, 28, 16]],
  eye_L: ['#224466', [167, 120, 28, 16]],
  nose: ['#c08070', [148, 145, 4, 6]],
  mouth: ['#a04848', [138, 165, 24, 5]],
}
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
  // The drawn jaw line, which the generator follows on a turn.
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
// Painted samples of the face whose center lies in no triangle of its mesh.
function uncovered(rig, canvas) {
  const p = rig.parts.find((part) => part.id === 'face'),
    v = p.mesh.vertices,
    n = p.mesh.indices,
    at = (i) => [width / 2 + p.transform.x + v[2 * i] * p.width, height / 2 - p.transform.y - v[2 * i + 1] * p.height],
    covered = new Uint8Array(width * height)
  for (let i = 0; i < n.length; i += 3) {
    const [a, b, c] = [at(n[i]), at(n[i + 1]), at(n[i + 2])],
      side = (p, q, x, y) => (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]),
      xs = [a[0], b[0], c[0]],
      ys = [a[1], b[1], c[1]]
    for (let y = Math.max(0, Math.floor(Math.min(...ys))); y < Math.min(height, Math.max(...ys)); y++)
      for (let x = Math.max(0, Math.floor(Math.min(...xs))); x < Math.min(width, Math.max(...xs)); x++) {
        const s = [side(a, b, x + 0.5, y + 0.5), side(b, c, x + 0.5, y + 0.5), side(c, a, x + 0.5, y + 0.5)]
        if (s.every((k) => k >= -0.01) || s.every((k) => k <= 0.01)) covered[y * width + x] = 1
      }
  }
  const { data } = canvas.getContext('2d').getImageData(0, 0, width, height)
  let lost = 0
  for (let i = 0; i < covered.length; i++) if (data[4 * i + 3] >= 128 && !covered[i]) lost++
  return lost
}

export async function checkOneEar(kit, folder) {
  const cwd = path.join(folder, 'one ear')
  for (const [name, body] of Object.entries(kit)) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true })
    fs.writeFileSync(path.join(cwd, name), body)
  }
  fs.symlinkSync(path.resolve(import.meta.dirname, '../node_modules'), path.join(cwd, 'node_modules'), 'junction')
  const build = async (name, face) => {
    fs.mkdirSync(path.join(cwd, name))
    fs.writeFileSync(path.join(cwd, name, 'face.png'), face.toBuffer('image/png'))
    for (const [id, [color, box]] of Object.entries(layers)) {
      const canvas = createCanvas(width, height),
        g = canvas.getContext('2d')
      g.fillStyle = color
      g.fillRect(...box)
      fs.writeFileSync(path.join(cwd, name, id + '.png'), canvas.toBuffer('image/png'))
    }
    await run(process.execPath, ['tools/rig.mjs', name, 'take-' + name], { cwd })
    const read = (file) => JSON.parse(fs.readFileSync(path.join(cwd, 'take-' + name, file), 'utf8'))
    return { rig: read('character.iki'), box: read('inspection.json').layers.find((l) => l.role === 'face').bbox }
  }

  const right = 208,
    left = 50
  const plain = await build('plain', head())
  assert.equal(plain.box.x + plain.box.w / 2, 150)
  assert.ok(plain.box.w <= 124, 'An even head keeps its painted box')
  assert.equal(uncovered(plain.rig, head()), 0)

  // A lock or cheek that sticks out a little costs nothing, so the layer stays exactly as it was measured.
  const uneven = head()
  uneven.getContext('2d').fillRect(205, 110, 12, 20)
  const near = await build('uneven', uneven)
  assert.ok(Math.abs(near.box.x + near.box.w - 218) <= 1 && Math.abs(near.box.x - plain.box.x) <= 1, 'Leave a nearly even head alone')
  assert.equal(uncovered(near.rig, uneven), 0)

  // A few samples on the rim are lost with two ears as well. One ear must not cost more than that.
  const pair = await build('pair', head(left, right)),
    allowed = uncovered(pair.rig, head(left, right))
  assert.ok(allowed < 100, 'Two ears lose ' + allowed + ' samples')
  for (const [name, ear] of Object.entries({ right, left })) {
    const { rig, box } = await build(name, head(ear)),
      lost = uncovered(rig, head(ear))
    assert.ok(lost <= allowed, `The mesh cuts ${lost} samples off a head with its ${name} ear, ${allowed} with both`)
    assert.ok(Math.abs(box.x + box.w / 2 - 150) <= 1, 'The head turns about its own middle, not about head and ear')
    assert.ok(box.x <= ear && box.x + box.w >= ear + 42, 'The ear stays on the layer')
  }
  // A bit of paint that sticks out of the other cheek is no second ear. The head keeps its middle there too.
  const tip = head(right)
  tip.getContext('2d').fillRect(78, 132, 16, 14)
  const cheek = await build('tip', tip),
    lost = uncovered(cheek.rig, tip)
  assert.ok(lost <= allowed, `The mesh cuts ${lost} samples off a head with one ear and a tip on the other cheek`)
  console.log('PASS · a head with one visible ear keeps its whole jaw')
}
