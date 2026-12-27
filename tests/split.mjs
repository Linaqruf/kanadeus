// Cut a drawing whose parts are known and compare the result with the truth.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createCanvas, loadImage } from '@napi-rs/canvas'

const size = 360
const tools = path.resolve(import.meta.dirname, '../kit/tools')
const pixels = (image) => {
  const g = createCanvas(image.width, image.height).getContext('2d')
  g.drawImage(image, 0, 0)
  return g.getImageData(0, 0, image.width, image.height).data
}
const face = (g) => g.ellipse(180, 190, 110, 130, 0, 0, 7)
const iris = (g) => g.ellipse(180, 200, 26, 34, 0, 0, 7)
const lash = (g) => g.rect(140, 158, 80, 14)
const strand = (g) => {
  g.moveTo(96, 40)
  g.lineTo(140, 40)
  g.lineTo(122, 230)
}
function draw(shape, fill, line) {
  const canvas = createCanvas(size, size),
    g = canvas.getContext('2d')
  g.beginPath()
  shape(g)
  g.closePath()
  g.fillStyle = fill
  g.fill()
  if (line) {
    g.strokeStyle = line
    g.lineWidth = 3
    g.stroke()
  }
  return canvas
}
export async function checkSplit(kit, folder) {
  assert.ok(kit['tools/split.mjs'], 'The kit must contain the split tool')
  assert.equal(JSON.parse(kit['package.json']).scripts.split, 'node tools/split.mjs')

  const parts = [
    draw((g) => g.rect(40, 30, 280, 240), '#6f7fb5', '#1c1c2a'),
    draw(face, '#ffd9bd', '#2a1a1a'),
    draw(iris, '#2f8f7a'),
    draw(lash, '#101014'),
    draw(strand, '#f3f3ee', '#1c1c2a'),
  ]
  // A glint and a pupil touch the lash. Neither belongs to it.
  const eye = parts[2].getContext('2d')
  eye.fillStyle = '#b9f5df'
  eye.fillRect(166, 172, 12, 16)
  eye.fillStyle = '#0c3a32'
  eye.fillRect(180, 186, 12, 24)
  const art = createCanvas(size, size)
  for (const part of parts) art.getContext('2d').drawImage(part, 0, 0)
  const cwd = path.join(folder, 'split')
  fs.mkdirSync(cwd)
  fs.writeFileSync(path.join(cwd, 'reference.png'), art.toBuffer('image/png'))

  // Every rough point is a few pixels off.
  const round = (x, y, a, b) =>
    Array.from({ length: 14 }, (_, i) => [
      Math.round(x + (a + (i % 2 ? 4 : -4)) * Math.cos((i * Math.PI) / 7)),
      Math.round(y + (b + (i % 2 ? 4 : -4)) * Math.sin((i * Math.PI) / 7)),
    ])
  const rough = [[92, 34], [145, 37], [126, 236], [116, 226]]
  const plan = {
    slack: 8,
    parts: [
      { id: 'hair_back', shapes: [[[36, 34], [324, 27], [317, 275], [43, 268]]] },
      { id: 'face', shapes: [round(180, 190, 110, 130)] },
      { id: 'iris_R', slack: 4, shapes: [round(180, 200, 26, 34)] },
      { id: 'lash_R', slack: 3, shapes: [[[138, 156], [222, 159], [221, 174], [141, 171]]] },
      { id: 'hair_front', shapes: [rough] },
    ],
  }
  fs.writeFileSync(path.join(cwd, 'shapes.json'), JSON.stringify(plan))
  const run = (tool, ...args) => spawnSync(process.execPath, [path.join(tools, tool), ...args], { cwd, encoding: 'utf8' })
  const cut = run('split.mjs', 'shapes.json', 'parts-01')
  assert.equal(cut.status, 0, cut.stderr)
  assert.ok(fs.existsSync(path.join(cwd, 'parts-01/check.png')))

  // The existing proof compares every visible sample with the source.
  const proof = run('cutout.mjs', 'parts-01', 'proof-01')
  assert.equal(proof.status, 0, proof.stderr)

  const load = async (name) => pixels(await loadImage(fs.readFileSync(path.join(cwd, 'parts-01', name))))
  const truth = pixels(parts[4]),
    found = await load('masks/hair_front.png'),
    guess = pixels(draw((g) => rough.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))), '#000'))
  const overlap = (mask) => {
    let both = 0,
      any = 0
    for (let i = 3; i < truth.length; i += 4) {
      const a = truth[i] > 127,
        b = mask[i] > 127
      both += a && b
      any += a || b
    }
    return both / any
  }
  assert.ok(overlap(guess) < 0.85, 'The rough strand must start out wrong')
  assert.ok(overlap(found) > 0.94, 'The edge must follow the drawing, got ' + overlap(found).toFixed(3))

  // Skin continues below the strand in the color of the face.
  const skin = await load('fills/face.png'),
    at = (150 * size + 124) * 4
  assert.equal(skin[at + 3], 255)
  ;[255, 217, 189].forEach((v, c) => assert.ok(Math.abs(skin[at + c] - v) < 12, 'Unexpected skin below the strand'))

  // A closing lid must not carry the glint of the iris along.
  const lid = await load('masks/lash_R.png'),
    source = pixels(art)
  let glint = 0
  for (let y = 173; y < 190; y++)
    for (let x = 166; x < 178; x++) {
      const i = (y * size + x) * 4
      if (lid[i + 3] && source[i + 1] > 200) glint++
    }
  assert.equal(glint, 0, 'The lash took ' + glint + ' samples of the glint')

  // Grid lines sit on the source coordinates they are labeled with.
  assert.equal(run('split.mjs', '--grid', 'eye.png', '150,150,70,70').status, 0)
  const view = await loadImage(fs.readFileSync(path.join(cwd, 'eye.png')))
  assert.deepEqual([view.width, view.height], [1400, 1400])
  const seen = pixels(view),
    pink = (x, y) => seen[(y * 1400 + x) * 4] - seen[(y * 1400 + x) * 4 + 1] > 60
  assert.ok(pink(600, 1130) && !pink(590, 1130), 'x = 180 must be marked at 30 of 70 pixels')
  const outside = run('split.mjs', '--grid', 'no.png', '300,300,100,100')
  assert.notEqual(outside.status, 0)
  assert.match(outside.stderr, /Choose an area x,y,width,height inside 360 × 360/)
  assert.ok(!fs.existsSync(path.join(cwd, 'no.png')))
  console.log('PASS · one flat picture becomes an exact stack with clean edges, hidden paint and readable grid views')
}
