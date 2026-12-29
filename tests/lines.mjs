// The review names painted lines that the export lost or moved, and stays quiet about a faithful one.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { compareLines, checkLines, lineFlags } from '../kit/tools/line-check.mjs'

const run = promisify(execFile)
const width = 480,
  height = 640
const order = ['hair_back', 'body', 'face', 'nose', 'mouth', 'eye_R', 'eye_L']

// A simple head with dark contours. The mouth is a line of its own.
function layers(lower = 0) {
  const layer = (draw) => {
    const canvas = createCanvas(width, height),
      g = canvas.getContext('2d')
    g.lineWidth = 4
    g.strokeStyle = '#30180f'
    draw(g)
    return canvas
  }
  const box = (color, x, y, w, h) =>
    layer((g) => {
      g.fillStyle = color
      g.fillRect(x, y, w, h)
      g.strokeRect(x + 2, y + 2, w - 4, h - 4)
    })
  return {
    hair_back: box('#803020', 110, 40, 260, 250),
    body: box('#3c5a78', 140, 300, 200, 320),
    face: layer((g) => {
      g.fillStyle = '#fcd4bc'
      g.beginPath()
      g.moveTo(146, 80)
      g.lineTo(334, 80)
      g.lineTo(334, 210)
      g.quadraticCurveTo(326, 270, 240, 318)
      g.quadraticCurveTo(154, 270, 146, 210)
      g.closePath()
      g.fill()
      g.stroke()
    }),
    nose: box('#c08070', 236, 214, 8, 12),
    mouth: layer((g) => {
      g.beginPath()
      g.moveTo(216, 254 + lower)
      g.lineTo(264, 254 + lower)
      g.stroke()
    }),
    eye_R: box('#224466', 172, 172, 44, 26),
    eye_L: box('#224466', 264, 172, 44, 26),
  }
}
function flat(parts) {
  const canvas = createCanvas(width, height),
    g = canvas.getContext('2d')
  for (const id of order) g.drawImage(parts[id], 0, 0)
  return canvas
}
const shifted = (image, x, y) => {
  const canvas = createCanvas(width, height)
  canvas.getContext('2d').drawImage(image, x, y)
  return canvas
}

export async function checkPaintedLines(offline, library) {
  // The comparison alone.
  const painting = flat(layers())
  const same = compareLines(painting, painting)
  assert.ok(same.painted > 1000 && same.reach === 2, 'The contours count as lines')
  assert.deepEqual([same.missing, same.added, same.lost, same.extra], [0, 0, [], []])
  const near = compareLines(painting, shifted(painting, 1, 1))
  assert.deepEqual([near.missing, near.added], [0, 0], 'Rounding by a pixel is not a fault')
  const far = compareLines(painting, shifted(painting, 9, 0))
  assert.ok(far.missing > 500 && far.added > 500, 'A moved picture loses and gains lines')
  // The same thin stroke a little paler, as sampling leaves it, and much paler.
  const stroke = (gray) => {
    const canvas = createCanvas(width, height),
      g = canvas.getContext('2d')
    g.fillStyle = '#fff'
    g.fillRect(0, 0, width, height)
    g.fillStyle = `rgb(${gray}, ${gray}, ${gray})`
    g.fillRect(100, 300, 200, 4)
    return canvas
  }
  const thin = compareLines(stroke(195), stroke(210))
  assert.ok(thin.painted > 300 && thin.missing === 0, 'A slightly paler line is still there')
  assert.ok(compareLines(stroke(195), stroke(240)).missing > 300, 'A faded line is missing')
  const bare = layers()
  bare.mouth = createCanvas(width, height)
  const mute = compareLines(painting, flat(bare))
  assert.equal(mute.lost.length, 1, 'One missing stroke is one place')
  const [x, y, w, h] = mute.lost[0].box
  assert.ok(x >= 210 && x + w <= 270 && y >= 248 && y + h <= 260 && w > 40, 'The place is the mouth: ' + mute.lost[0].box)
  assert.equal(mute.added, 0)
  const pixel = (image, px, py) => [...image.getContext('2d').getImageData(px, py, 1, 1).data.slice(0, 3)]
  assert.deepEqual(pixel(mute.map, 240, 254), [225, 20, 30], 'Missing lines are red')
  assert.deepEqual(pixel(compareLines(flat(bare), painting).map, 240, 254), [235, 140, 0], 'Added lines are orange')
  assert.deepEqual(pixel(same.map, 240, 254), [0, 130, 160], 'Lines in both are teal')

  // A flag names a sample of the line itself. The corner of its box is far from a diagonal or a ring.
  const board = (...strokes) => {
    const canvas = createCanvas(600, 800),
      g = canvas.getContext('2d')
    g.fillStyle = '#f4d0b0'
    g.fillRect(0, 0, 600, 800)
    g.strokeStyle = '#201010'
    g.lineWidth = 3
    for (const trace of strokes) {
      g.beginPath()
      trace(g)
      g.stroke()
    }
    return canvas
  }
  const frame = (g) => (g.moveTo(40, 40), g.lineTo(560, 40))
  const diagonal = (g) => (g.moveTo(60, 700), g.lineTo(540, 100))
  const ring = (g) => g.arc(300, 400, 200, 0, 2 * Math.PI)
  // Distance from a point to the stroke, in the pixels of a model twice as large as the picture.
  const away = {
    diagonal: ([x, y]) => Math.abs(600 * (x / 2 - 60) + 480 * (y / 2 - 700)) / Math.hypot(480, 600),
    ring: ([x, y]) => Math.abs(Math.hypot(x / 2 - 300, y / 2 - 400) - 200),
  }
  for (const [name, stroke] of [['diagonal', diagonal], ['ring', ring]]) {
    for (const [kind, from, to, list] of [['missing', [frame, stroke], [frame], 'lost'], ['added', [frame], [frame, stroke], 'extra']]) {
      const titles = []
      const found = checkLines({ canvas: { width: 1200, height: 1600 } }, board(...from), board(...to), (id, title, items) => titles.push(...items.map((item) => item.label)))
      assert.equal(found[list].length, 1, `A ${kind} ${name} is one place`)
      const [{ at, box }] = found[list]
      assert.ok(at, 'The place names a point of the line')
      assert.ok(away[name](at) < 6, `The ${kind} ${name} is named at a sample of it, got ${at} (${away[name](at).toFixed(0)} px away)`)
      assert.ok(Math.hypot(at[0] - box[0], at[1] - box[1]) > 100, 'The corner of the box is not the point')
      assert.ok(titles.some((label) => label.includes(`${kind} near ${at.join(',')}`)), 'The sheet names the same point: ' + titles)
      if (kind === 'missing') assert.ok(lineFlags(found)[0].includes(`near ${at.join(',')}.`), 'The flag names the same point')
    }
  }

  // The packaged review with a take built from these layers.
  const cwd = path.join(library, 'painted lines')
  for (const [name, body] of Object.entries(offline)) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true })
    fs.writeFileSync(path.join(cwd, name), body)
  }
  fs.symlinkSync(path.resolve(import.meta.dirname, '../node_modules'), path.join(cwd, 'node_modules'), 'junction')
  fs.mkdirSync(path.join(cwd, 'layers'))
  for (const [id, canvas] of Object.entries(layers())) fs.writeFileSync(path.join(cwd, 'layers', id + '.png'), canvas.toBuffer('image/png'))
  // A crumb of three pixels is counted, but it is no reason to look.
  const crumb = flat(layers())
  crumb.getContext('2d').fillStyle = '#10202c'
  crumb.getContext('2d').fillRect(240, 420, 3, 3)
  fs.writeFileSync(path.join(cwd, 'right.png'), crumb.toBuffer('image/png'))
  fs.writeFileSync(path.join(cwd, 'wrong.png'), flat(layers(14)).toBuffer('image/png'))
  await run(process.execPath, ['tools/rig.mjs', 'layers', 'take-01'], { cwd })
  const review = async (out, ...more) => {
    await run(process.execPath, ['tools/review.mjs', 'take-01', out, ...more], { cwd, maxBuffer: 1 << 24 })
    return JSON.parse(fs.readFileSync(path.join(cwd, out, 'report.json'), 'utf8'))
  }
  const named = (report) => report.flags.filter((s) => s.includes('00-lines'))
  const [right, wrong, none] = await Promise.all([
    review('check-right', '--painting', 'right.png'),
    review('check-wrong', '--painting', 'wrong.png'),
    review('check-none'),
  ])
  assert.deepEqual([right.lines.lost, right.lines.extra, named(right)], [[], [], []], 'A faithful export gets no warning')
  assert.ok(right.lines.painted > 1000 && right.lines.missing > 0 && right.lines.missing < 12)
  assert.equal(wrong.lines.lost.length, 1)
  assert.equal(wrong.lines.extra.length, 1)
  const [lost, extra] = [wrong.lines.lost[0].box, wrong.lines.extra[0].box]
  assert.ok(Math.abs(lost[1] - 266) < 5 && Math.abs(extra[1] - 252) < 5, 'Both places are given in canvas pixels: ' + [lost, extra])
  assert.equal(named(wrong).length, 2)
  assert.match(named(wrong)[0], /misses or moves a painted line near \d+,\d+\. Compare sheet 00-lines\./)
  assert.match(named(wrong)[1], /not in the painting near \d+,\d+\. Compare sheet 00-lines\./)
  // One row for the whole figure, and one row for a stroke that is missing here and added beside it.
  const rows = async (out) => ((await loadImage(fs.readFileSync(path.join(cwd, out, '00-lines.png')))).height - 84) / 456
  assert.deepEqual([await rows('check-right'), await rows('check-wrong')], [1, 2])
  assert.equal(none.lines, undefined, 'Without a painting there is nothing to compare')
  assert.ok(!fs.existsSync(path.join(cwd, 'check-none/00-lines.png')))
  console.log('PASS · the review names painted lines the export lost or moved, and no others')
}
