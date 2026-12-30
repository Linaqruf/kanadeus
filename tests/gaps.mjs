// Background inside the character: name a tear, accept its repair, ignore an opening that was drawn.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { createCanvas, loadImage } from '@napi-rs/canvas'

const run = promisify(execFile)
// The back hair misses paint behind the lock in front of it. The bun has a hole that belongs there.
// A crowd of drawn openings in the body, larger and more than the tear, must not hide it.
// `hole` is an opening drawn into the lock itself. The tear opens right beside it.
const art = (torn, crowd = false, hole = null) => `
const layer = (createCanvas, draw) => {
  const canvas = createCanvas(300, 380)
  draw(canvas.getContext('2d'))
  return canvas
}
const oval = (g, x, y, a, b, color) => {
  g.fillStyle = color
  g.beginPath()
  g.ellipse(x, y, a, b, 0, 0, 7)
  g.fill()
}
export const paint = (createCanvas) => ({
  'hair_back.png': layer(createCanvas, (g) => {
    oval(g, 150, 170, 118, 130, '#5a3f78')
    if (${torn}) g.clearRect(224, 130, 23, 90)
  }),
  'body.png': layer(createCanvas, (g) => {
    g.fillStyle = '#3c5a78'
    g.fillRect(75, 280, 150, 100)
    if (${crowd}) {
      for (let i = 0; i < 9; i++) g.clearRect(83 + i * 15, 300, 11, 60)
      for (let i = 0; i < 20; i++) g.clearRect(80 + i * 7, 365, 4, 5)
    }
  }),
  'face.png': layer(createCanvas, (g) => oval(g, 150, 180, 72, 98, '#fcd4bc')),
  'eye_L.png': layer(createCanvas, (g) => oval(g, 180, 190, 14, 9, '#224466')),
  'eye_R.png': layer(createCanvas, (g) => oval(g, 120, 190, 14, 9, '#224466')),
  'mouth.png': layer(createCanvas, (g) => { g.fillStyle = '#a04848'; g.fillRect(138, 235, 24, 4) }),
  'hair_front.png': layer(createCanvas, (g) => {
    g.fillStyle = '#8f6fb0'
    g.fillRect(70, 70, 160, 60)
    g.fillRect(222, 100, 26, 130)
    if (${!!hole}) g.clearRect(${hole})
    oval(g, 150, 48, 34, 34, '#8f6fb0')
    g.globalCompositeOperation = 'destination-out'
    oval(g, 150, 34, 12, 12, '#000')
  }),
})
`

export async function checkGaps(kit, folder) {
  const cwd = path.join(folder, 'gaps')
  for (const [name, body] of Object.entries(kit)) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true })
    fs.writeFileSync(path.join(cwd, name), body)
  }
  fs.symlinkSync(path.resolve(import.meta.dirname, '../node_modules'), path.join(cwd, 'node_modules'), 'junction')
  const review = async (name, hole) => {
    fs.writeFileSync(path.join(cwd, name + '.mjs'), art(name !== 'sound', name === 'crowd', hole))
    await run(process.execPath, ['tools/rig.mjs', '--draw', name + '.mjs', name], { cwd })
    await run(process.execPath, ['tools/review.mjs', name, 'check-' + name], { cwd })
    const report = JSON.parse(fs.readFileSync(path.join(cwd, 'check-' + name, 'report.json'), 'utf8'))
    return {
      gaps: report.gaps,
      flags: report.flags.filter((flag) => flag.startsWith('Background shows through')),
      limit: report.gapLimit,
      left: report.flags.filter((flag) => flag.includes('background inside the character left out')),
      sheet: path.join(cwd, 'check-' + name, '28-gaps.png'),
    }
  }
  const [torn, sound] = await Promise.all([review('torn'), review('sound')])
  const crowd = await review('crowd')
  const beside = [await review('small-hole', [230, 172, 5, 6]), await review('large-hole', [226, 134, 18, 80])]

  const [gap] = torn.gaps
  assert.deepEqual(gap?.parts, ['hair_back', 'hair_front'], 'Name the two layers beside the tear')
  assert.ok(gap.scene.length && gap.poses.length, 'Look in the scene and in the test poses')
  const [x, y, w, h] = gap.box
  assert.ok(x > 200 && x + w < 260 && y > 90 && y + h < 250, 'Point at the lock, got ' + gap.box)
  assert.equal(torn.flags.length, 1)
  assert.match(torn.flags[0], /in the scene between hair_back and hair_front at \d+\.\d s/)
  // The last column marks exactly the background, in a color the drawing never uses.
  const image = await loadImage(fs.readFileSync(torn.sheet)),
    g = createCanvas(image.width, image.height).getContext('2d')
  g.drawImage(image, 0, 0)
  const marked = [0, 1, 2].map((column) => {
    const { data } = g.getImageData(12 + column * 400, 65, 400, 380)
    let count = 0
    for (let i = 0; i < data.length; i += 4) if (data[i] > 240 && data[i + 1] < 40 && data[i + 2] < 150) count++
    return count
  })
  assert.ok(!marked[0] && !marked[1] && marked[2] > 100, 'Mark the gap in the last column only, got ' + marked)

  // The hole in the bun travels with the head and is no tear.
  assert.deepEqual(sound.gaps, [], 'A repaired rig and a drawn opening need no warning')
  assert.equal(sound.flags.length, 0)
  assert.ok(!fs.existsSync(sound.sheet))
  for (const { limit, left } of [torn, sound, crowd]) assert.ok(!limit && !left.length, 'Nothing was left out here: ' + left)

  // A drawn opening beside the tear is there all the time. Only the moments of the tear belong in the report, and all of them.
  assert.ok(!gap.poses.includes('rest') && gap.scene.length < 40, 'The seam is closed at rest and for most of the scene')
  for (const { gaps, flags } of beside) {
    assert.deepEqual(gaps, torn.gaps, 'A drawn opening beside the tear changed what the report says about it')
    assert.deepEqual(flags, torn.flags)
  }

  // Drawn openings go before the limit of gaps per frame, so many of them neither hide the tear nor count as left out.
  assert.deepEqual(crowd.gaps, torn.gaps, 'The drawn openings hid the tear')
  assert.deepEqual(crowd.flags, torn.flags)

  // What the limit cuts is reported. With a limit of zero that is every gap that has to be looked at.
  const player = path.join(cwd, 'src/review-player.js'),
    source = fs.readFileSync(player, 'utf8'),
    none = source.replace('const limit = 24', 'const limit = 0')
  assert.notEqual(none, source)
  fs.writeFileSync(player, none)
  const cut = await review('cut')
  fs.writeFileSync(player, source)
  assert.deepEqual(cut.gaps, [])
  assert.ok(cut.limit?.frames >= gap.scene.length && cut.limit.gaps >= cut.limit.frames, 'Report the gaps the limit left out')
  assert.equal(cut.left.length, 1)
  assert.match(cut.left[0], new RegExp('left out ' + cut.limit.gaps + ' gaps in ' + cut.limit.frames + ' frames or poses'))

  // Two seams side by side keep their own times.
  const { gapSpots } = await import(pathToFileURL(path.join(cwd, 'tools/gaps.mjs')))
  const at = (time, size, ...parts) => ({ time, more: time ? 0 : 2, gaps: [{ size, box: [40, 0, 4, 4], parts }] })
  const { spots, limit } = gapSpots([
    at(0, 50, 'body', 'leg_L'),
    at(1, 60, 'body', 'leg_R'),
    at(2, 70, 'body', 'leg_L'),
    // The space between both legs touches three parts. It belongs to the seam that is already listed.
    at(3, 65, 'leg_R', 'body', 'leg_L'),
    // A hole beside one part only stays on its own, even when it is the largest.
    at(4, 90, 'body'),
  ])
  assert.deepEqual(
    spots.map(({ parts, scene, worst }) => [parts.join(), scene, worst.time]),
    [['body', [4], 4], ['body,leg_L', [0, 2, 3], 2], ['body,leg_R', [1], 1]]
  )
  assert.deepEqual(limit, { frames: 1, gaps: 2 })
  console.log('PASS · the review finds background inside the character, names both layers, ignores drawn openings and reports what its limits leave out')
}
