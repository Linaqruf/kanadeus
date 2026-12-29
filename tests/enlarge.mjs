// Enlarge a drawing with fine marks. All of them must survive, without halos or invented lines.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createCanvas, loadImage } from '@napi-rs/canvas'

const size = 96
const skin = [255, 222, 196]
const freckles = Array.from({ length: 12 }, (_, i) => [20 + (i % 6) * 9, 60 + (i > 5 ? 8 : 0) + (i % 2) * 3])
function draw(scale, plain) {
  const canvas = createCanvas(size * scale, size * scale),
    g = canvas.getContext('2d')
  g.scale(scale, scale)
  // A round face with transparent surroundings, a frame, thin strands and pale freckles.
  g.fillStyle = `rgb(${skin})`
  g.beginPath()
  g.arc(48, 48, 44, 0, 7)
  g.fill()
  if (plain) return canvas
  g.strokeStyle = '#201818'
  g.lineWidth = 1.4
  g.beginPath()
  g.arc(36, 36, 13, 0, 7)
  g.stroke()
  g.lineWidth = 0.8
  for (let i = 0; i < 4; i++) {
    g.beginPath()
    g.moveTo(58 + i * 5, 20)
    g.lineTo(64 + i * 5, 50)
    g.stroke()
  }
  g.fillStyle = '#e9b594'
  for (const [x, y] of freckles) g.fillRect(x, y, 1, 1)
  return canvas
}
const pixels = (image) => {
  const g = createCanvas(image.width, image.height).getContext('2d')
  g.drawImage(image, 0, 0)
  return g.getImageData(0, 0, image.width, image.height).data
}
export async function checkEnlarge(kit, folder) {
  assert.ok(kit['tools/enlarge.mjs'], 'The kit must contain the enlarge tool')
  assert.equal(JSON.parse(kit['package.json']).scripts.enlarge, 'node tools/enlarge.mjs')
  const cwd = path.join(folder, 'enlarge')
  fs.mkdirSync(cwd)
  const save = (name, canvas) => fs.writeFileSync(path.join(cwd, name), canvas.toBuffer('image/png'))
  save('small.png', draw(1))
  // Another program that keeps the frame and erases everything pale.
  const smooth = draw(4)
  smooth.getContext('2d').fillStyle = `rgb(${skin})`
  smooth.getContext('2d').fillRect(16, 57, 60, 18)
  save('smooth.png', smooth)
  save('tiny.png', draw(1))
  const other = createCanvas(size * 2, size * 2)
  other.getContext('2d').fillRect(0, 0, size * 2, size * 2)
  save('other.png', other)
  const tool = path.resolve(import.meta.dirname, '../kit/tools/enlarge.mjs')
  const run = (...args) => spawnSync(process.execPath, [tool, ...args], { cwd, encoding: 'utf8' })
  const load = async (name) => pixels(await loadImage(fs.readFileSync(path.join(cwd, name))))

  const source = await load('small.png'),
    S = size * 2
  const inspect = async (name, room) => {
    const big = await load(name)
    assert.equal(big.length, source.length * 4)
    const at = (x, y, c) => big[(y * S + x) * 4 + c]
    let worst = 0
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++)
        for (let c = 0; c < 4; c++) {
          // Compare premultiplied, color below alpha 0 is not visible.
          const value = (X, Y) => (c < 3 ? (at(X, Y, c) * at(X, Y, 3)) / 255 : at(X, Y, 3)),
            i = (y * size + x) * 4,
            want = c < 3 ? (source[i + c] * source[i + 3]) / 255 : source[i + 3]
          const half = (value(2 * x, 2 * y) + value(2 * x + 1, 2 * y) + value(2 * x, 2 * y + 1) + value(2 * x + 1, 2 * y + 1)) / 4
          worst = Math.max(worst, Math.abs(half - want))
          let low = 255,
            high = 0
          for (let v = Math.max(0, y - 1); v <= Math.min(size - 1, y + 1); v++)
            for (let u = Math.max(0, x - 1); u <= Math.min(size - 1, x + 1); u++) {
              const j = (v * size + u) * 4,
                near = c < 3 ? (source[j + c] * source[j + 3]) / 255 : source[j + 3]
              low = Math.min(low, near)
              high = Math.max(high, near)
            }
          const slack = (high - low) * room + 2
          for (const [X, Y] of [[2 * x, 2 * y], [2 * x + 1, 2 * y], [2 * x, 2 * y + 1], [2 * x + 1, 2 * y + 1]])
            assert.ok(value(X, Y) >= low - slack && value(X, Y) <= high + slack, `A halo appeared at ${X},${Y}`)
        }
    assert.ok(worst <= 6, 'Reduced to half, the picture must show the source again. Largest difference ' + worst)
    for (const [x, y] of freckles) {
      const depth = skin[2] - (at(2 * x, 2 * y, 2) + at(2 * x + 1, 2 * y, 2) + at(2 * x, 2 * y + 1, 2) + at(2 * x + 1, 2 * y + 1, 2)) / 4
      assert.ok(depth > 0.85 * (skin[2] - 148), `The freckle at ${x},${y} faded to ${depth}`)
    }
    // The soft rim keeps the color of the skin instead of mixing in the empty surroundings.
    for (let i = 0; i < big.length; i += 4)
      if (big[i + 3] > 40 && big[i + 3] < 200) assert.ok(big[i] > 245, 'A dark fringe appeared on the rim')
  }
  const plain = run('small.png', 'plain.png')
  assert.equal(plain.status, 0, plain.stderr)
  assert.match(plain.stdout, /192 × 192\. Reduced to half it differs from the source by 0\.\d\d of 255/)
  await inspect('plain.png', 0)

  const helped = run('small.png', 'helped.png', 'smooth.png')
  assert.equal(helped.status, 0, helped.stderr)
  assert.match(helped.stdout, /smooth\.png changed \d+\.\d % of the source samples, most by \d+ of 255 near \d+,\d+\. Corrected\./)
  await inspect('helped.png', 0.15)

  for (const [args, message] of [
    [['small.png', 'plain.png'], /already exists/],
    [['small.png', 'no.png', 'tiny.png'], /at least 192 × 192/],
    [['small.png', 'no.png', 'other.png'], /does not match the source/],
    [['small.png'], /npm run enlarge/],
  ]) {
    const refused = run(...args)
    assert.notEqual(refused.status, 0)
    assert.match(refused.stderr, message)
  }
  assert.ok(!fs.existsSync(path.join(cwd, 'no.png')))
  console.log('PASS · an enlarged picture keeps every fine mark and gets no halo, also after another program erased some')
}
