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
  // The command also starts from a linked folder. Creating links on Windows needs special rights.
  if (process.platform !== 'win32') {
    fs.symlinkSync(tools, path.join(cwd, 'linked'))
    const linked = spawnSync(process.execPath, ['linked/split.mjs', '--grid', 'linked.png'], { cwd, encoding: 'utf8' })
    assert.equal(linked.status, 0, linked.stderr)
    assert.ok(fs.existsSync(path.join(cwd, 'linked.png')), 'A linked folder must not turn the command into a no-op')
  }
  await checkLine(folder)
  await checkEmptyGround(folder)
  checkPlans(folder)
  console.log('PASS · one flat picture becomes an exact stack with clean edges, hidden paint and readable grid views')
}
// A cut out character on an empty ground. The rough face stops a few pixels
// short of its black outline, which must still move with the face.
async function checkEmptyGround(folder) {
  const cwd = path.join(folder, 'split-empty')
  fs.mkdirSync(cwd)
  const art = createCanvas(size, size),
    g = art.getContext('2d')
  const disc = (r, color) => {
    g.fillStyle = color
    g.beginPath()
    g.arc(180, 180, r, 0, 7)
    g.fill()
  }
  disc(150, '#000000')
  disc(144, '#f0c0a0')
  g.fillStyle = '#3050a0'
  g.fillRect(150, 230, 60, 40)
  // A speck apart from the character stays on the paper.
  g.fillStyle = '#000000'
  g.fillRect(4, 4, 5, 5)
  fs.writeFileSync(path.join(cwd, 'reference.png'), art.toBuffer('image/png'))
  const ring = (r) => Array.from({ length: 48 }, (_, i) => [180 + r * Math.cos((i * Math.PI) / 24), 180 + r * Math.sin((i * Math.PI) / 24)])
  const plan = { slack: 3, parts: [{ id: 'face', shapes: [ring(145)] }, { id: 'mouth', shapes: [[[150, 230], [210, 230], [210, 270], [150, 270]]] }] }
  fs.writeFileSync(path.join(cwd, 'shapes.json'), JSON.stringify(plan))
  const run = (tool, ...args) => spawnSync(process.execPath, [path.join(tools, tool), ...args], { cwd, encoding: 'utf8' })
  const cut = run('split.mjs', 'shapes.json', 'parts-01')
  assert.equal(cut.status, 0, cut.stderr)
  const proof = run('cutout.mjs', 'parts-01', 'proof-01')
  assert.equal(proof.status, 0, proof.stderr)
  const load = async (name) => pixels(await loadImage(fs.readFileSync(path.join(cwd, 'parts-01', name))))
  const paper = await load('paper.png'),
    face = await load('masks/face.png'),
    source = pixels(art)
  let left = 0,
    outline = 0,
    kept = 0
  for (let i = 0; i < size * size; i++) {
    const x = i % size,
      y = Math.floor(i / size),
      d = Math.hypot(x + 0.5 - 180, y + 0.5 - 180)
    if (paper[i * 4 + 3] && (x > 8 || y > 8)) left++
    if (d < 144.5 || d > 152 || !source[i * 4 + 3]) continue
    outline++
    kept += face[i * 4 + 3] > 0
  }
  assert.equal(left, 0, left + ' samples of the outline stayed on the paper')
  assert.equal(kept, outline, 'The face holds ' + kept + ' of ' + outline + ' outline samples')
  // Say what stays behind on the paper, and where a shape fell short.
  assert.match(cut.stdout, /^25 visible samples touch no shape and stay in .*paper\.png/m)
  assert.match(cut.stdout, /^\d+ visible samples lay beyond the rough shapes and joined the part they touch/m)
}
// A plan that cannot be cut stops before any file exists and names the part.
function checkPlans(folder) {
  const cwd = path.join(folder, 'split-plans')
  fs.mkdirSync(cwd)
  const art = createCanvas(200, 200),
    g = art.getContext('2d')
  g.fillStyle = '#f0c0a0'
  g.fillRect(20, 20, 160, 160)
  g.strokeStyle = '#201010'
  g.lineWidth = 4
  for (const [a, b] of [[[50, 80], [150, 80]], [[50, 84], [150, 100]]]) {
    g.beginPath()
    g.moveTo(...a)
    g.lineTo(...b)
    g.stroke()
  }
  fs.writeFileSync(path.join(cwd, 'reference.png'), art.toBuffer('image/png'))
  const face = { id: 'face', shapes: [[[20, 20], [180, 20], [180, 180], [20, 180]]] },
    body = { id: 'body', shapes: [[[20, 150], [180, 150], [180, 180], [20, 180]]] },
    inner = (id, shapes = [[[80, 130], [120, 130], [120, 140], [80, 140]]]) => ({ id, alternate: true, color: '#800000', shapes })
  const run = (name, parts) => {
    fs.writeFileSync(path.join(cwd, name + '.json'), JSON.stringify({ parts }))
    return spawnSync(process.execPath, [path.join(tools, 'split.mjs'), name + '.json', 'out'], { cwd, encoding: 'utf8' })
  }
  const wrong = [
    ['climb', [face, body, inner('../../outside')], /Check \.\.\/\.\.\/outside\./],
    ['missing', [face, body, inner()], /Check undefined\./],
    ['twice', [face, body, inner('body')], /Check body\./],
    ['case', [face, body, inner('Face')], /Check Face\./],
    ['points', [face, body, inner('mouth_inner', [[[1, 1], [2, 2]]])], /shape of mouth_inner at least three/],
    ['beyond', [face, body, inner('mouth_inner', [[[500, 500], [520, 500], [520, 520]]])], /Nothing of mouth_inner lies inside the picture/],
    ['hidden', [face, body, { id: 'hair', color: '#000000', shapes: [[[500, 500], [520, 500], [520, 520]]] }], /Nothing of hair is visible or painted/],
  ]
  for (const [name, parts, message] of wrong) {
    const cut = run(name, parts)
    assert.notEqual(cut.status, 0, name + ' must fail')
    assert.match(cut.stderr, message)
    assert.ok(!fs.existsSync(path.join(cwd, 'out')), name + ' left an output folder behind')
  }
  assert.deepEqual(fs.readdirSync(cwd).filter((f) => f.startsWith('outside')), [], 'A file was written outside the output folder')
  // The corrected plan works in the same folder. Two crossing lines are fine.
  const lines = [face, body, inner('mouth_inner'),
    { id: 'lash_upper', ink: true, shapes: [[[45, 74], [155, 74], [155, 92], [45, 92]]] },
    { id: 'lash_lower', ink: true, shapes: [[[45, 76], [155, 90], [155, 108], [45, 90]]] }]
  const cut = run('fixed', lines)
  assert.equal(cut.status, 0, cut.stderr)
  const proof = spawnSync(process.execPath, [path.join(tools, 'cutout.mjs'), 'out', 'proof'], { cwd, encoding: 'utf8' })
  assert.equal(proof.status, 0, proof.stderr)
  const { layers } = JSON.parse(fs.readFileSync(path.join(cwd, 'out/manifest.json')))
  assert.deepEqual(layers.map((l) => l.id), ['face', 'body', 'mouth_inner', 'lash_upper', 'lash_lower'])
  assert.ok(layers.find((l) => l.id === 'lash_lower').mask, 'The line in front must keep its samples')
}
// Two strands cover a brow on shaded skin. It must continue below them.
async function checkLine(folder) {
  const cwd = path.join(folder, 'split-line')
  fs.mkdirSync(cwd)
  const skin = createCanvas(size, size),
    brow = createCanvas(size, size),
    ring = createCanvas(size, size),
    hair = createCanvas(size, size)
  const g = skin.getContext('2d')
  g.fillStyle = '#ffd9bd'
  g.fillRect(20, 20, 320, 320)
  const course = (ctx, width, color) => {
    ctx.strokeStyle = color
    ctx.lineWidth = width
    ctx.beginPath()
    ctx.moveTo(80, 118)
    ctx.quadraticCurveTo(170, 74, 280, 112)
    ctx.stroke()
  }
  // The hair throws a narrow shadow here. The calm color of the face misses it.
  course(g, 34, '#dba08a')
  course(brow.getContext('2d'), 14, '#2a2430')
  course(brow.getContext('2d'), 7, '#8b93b8')
  const r = ring.getContext('2d')
  r.strokeStyle = '#201818'
  r.lineWidth = 6
  r.beginPath()
  r.arc(180, 250, 50, 0, 7)
  r.stroke()
  const h = hair.getContext('2d')
  h.fillStyle = '#f3f3ee'
  h.strokeStyle = '#1c1c2a'
  h.lineWidth = 3
  const strands = [[[150, 30], [186, 30], [172, 330], [160, 330]], [[218, 30], [330, 30], [330, 200], [228, 200]]]
  for (const list of strands) {
    h.beginPath()
    for (const p of list) h.lineTo(...p)
    h.closePath()
    h.fill()
    h.stroke()
  }
  const art = createCanvas(size, size)
  for (const part of [skin, brow, ring, hair]) art.getContext('2d').drawImage(part, 0, 0)
  fs.writeFileSync(path.join(cwd, 'reference.png'), art.toBuffer('image/png'))
  const parts = [
    { id: 'face', shapes: [[[18, 18], [342, 18], [342, 342], [18, 342]]] },
    { id: 'brow_R', ink: true, shapes: [[[72, 104], [175, 74], [288, 98], [288, 124], [175, 114], [76, 132]]] },
    { id: 'piece_face__50Ring', ink: true, shapes: [[[120, 190], [240, 190], [240, 310], [120, 310]]] },
    { id: 'hair_front', shapes: strands },
  ]
  fs.writeFileSync(path.join(cwd, 'shapes.json'), JSON.stringify({ slack: 5, parts }))
  const run = (tool, ...args) => spawnSync(process.execPath, [path.join(tools, tool), ...args], { cwd, encoding: 'utf8' })
  const cut = run('split.mjs', 'shapes.json', 'parts-01')
  assert.equal(cut.status, 0, cut.stderr)
  const proof = run('cutout.mjs', 'parts-01', 'proof-01')
  assert.equal(proof.status, 0, proof.stderr)
  const load = async (name) => pixels(await loadImage(fs.readFileSync(path.join(cwd, 'parts-01', name + '.png'))))
  // The whole layer is the visible source below its mask and the hidden paint.
  const source = pixels(art)
  const layer = async (name) => {
    const px = await load('fills/' + name)
    ;(await load('masks/' + name)).forEach((v, i, mask) => mask[i | 3] && (px[i] = source[i]))
    return px
  }
  const found = await layer('brow_R'),
    face = await layer('face'),
    truth = pixels(brow),
    front = pixels(hair)
  let shifted = 0,
    extra = 0,
    columns = 0
  for (let x = 88; x < 272; x++) {
    const span = (px, least) => {
      const list = []
      for (let y = 60; y < 150; y++) if (px[(y * size + x) * 4 + 3] > least) list.push(y)
      return list
    }
    const want = span(truth, 127),
      got = span(found, 0),
      middle = (want[0] + want.at(-1)) >> 1,
      i = (middle * size + x) * 4
    assert.ok(got.length && got.at(-1) - got[0] === got.length - 1, 'The brow is cut at x = ' + x)
    shifted = Math.max(shifted, Math.abs((got[0] + got.at(-1) - want[0] - want.at(-1)) / 2))
    if (x < 215) extra = Math.max(extra, got.length - want.length)
    if (front[i + 3] !== 255) continue
    columns++
    ;[139, 147, 184].forEach((v, c) => assert.ok(Math.abs(found[i + c] - v) < 20, 'Unexpected brow color below the hair at x = ' + x))
  }
  assert.ok(columns > 60, 'The strands must cover the brow')
  assert.ok(shifted <= 2.5, 'The covered brow left its course by ' + shifted + ' pixels')
  assert.ok(extra <= 4, 'The brow took ' + extra + ' pixels of skin along')
  // A raised brow uncovers the shaded skin around it, not the light tone of the face.
  for (const x of [105, 125, 200, 210]) {
    const i = (Math.round(118 - (44 * (x - 80)) / 90 + (22 * (x - 80) ** 2) / 90 ** 2) * size + x) * 4
    assert.ok(found[i + 3], 'Expected the brow at x = ' + x)
    ;[219, 160, 138].forEach((v, c) => assert.ok(Math.abs(face[i + c] - v) < 12, 'A pale brow shape stayed on the skin at x = ' + x))
  }
  // A ring crosses each slice twice. No bar may appear in it.
  const { layers } = JSON.parse(fs.readFileSync(path.join(cwd, 'parts-01/manifest.json')))
  assert.ok(!layers.find((l) => l.id === 'piece_face__50Ring').hidden, 'A line was drawn through the ring')
}
