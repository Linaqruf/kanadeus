// A hand the picture hides: a second forearm waits unseen and replaces the hanging one on demand.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { createCanvas, loadImage } from '@napi-rs/canvas'

const run = promisify(execFile)
const glove = '#d0a020'
// Back to front. The torso covers the inner half of the right arm.
const stack = [
  ['arm_R', '#fcd4bc', 60, 220, 50, 140],
  ['arm_L', '#fcd4bc', 216, 220, 24, 140],
  ['body', '#3c5a78', 90, 215, 120, 160],
  ['face', '#fcd4bc', 80, 50, 140, 160],
  ['eye_R', '#224466', 105, 120, 28, 16],
  ['eye_L', '#224466', 167, 120, 28, 16],
  ['mouth', '#a04848', 138, 165, 24, 5],
]
export async function checkHiddenHand(browser, kit, folder) {
  const cwd = path.join(folder, 'hidden hand')
  for (const [name, body] of Object.entries(kit)) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true })
    fs.writeFileSync(path.join(cwd, name), body)
  }
  fs.symlinkSync(path.resolve(import.meta.dirname, '../node_modules'), path.join(cwd, 'node_modules'), 'junction')
  const paint = (file, layers, cut = []) => {
    const g = createCanvas(300, 380).getContext('2d')
    for (const [, color, ...box] of layers) {
      g.fillStyle = color
      g.fillRect(...box)
    }
    for (const [, , ...box] of cut) g.clearRect(...box)
    fs.writeFileSync(path.join(cwd, file), g.canvas.toBuffer('image/png'))
  }
  const build = async (name, pose, layer = { id: 'forearm_pose_R', alternate: 'pose.png' }) => {
    fs.mkdirSync(path.join(cwd, name))
    const layers = stack.map((part, i) => {
      paint(`${name}/${part[0]}.png`, [part], stack.slice(i + 1))
      return { id: part[0], visible: part[0] + '.png' }
    })
    paint(name + '/hidden.png', [['', '#fcd4bc', 90, 220, 20, 140]])
    layers[0].hidden = 'hidden.png'
    if (pose) {
      paint(name + '/pose.png', [['', glove, ...pose]])
      layers.push(layer)
    }
    fs.writeFileSync(path.join(cwd, name, 'manifest.json'), JSON.stringify({ width: 300, height: 380, layers }))
    return run(process.execPath, ['tools/rig.mjs', '--cutout', name, 'take-' + name], { cwd })
  }
  fs.writeFileSync(path.join(cwd, 'commission.json'), JSON.stringify({ artwork: 'cutout' }))
  paint('reference.png', stack)
  await build('plain')
  const beside = await build('beside', [20, 200, 30, 100])
  const [, x, y] = beside.stdout.match(/forearm_pose_R ends at 35,300, but the elbow of arm_R is at (\d+),(\d+)/) ?? []
  assert.ok(x, 'Name a forearm beside the elbow: ' + beside.stdout)
  const fitting = await build('hand', [x - 20, y - 90, 40, 100])
  assert.ok(!fitting.stdout.includes('forearm_pose_R ends'), 'A forearm on the elbow needs no note')
  // A drawing whose lower edge is exactly the elbow, or a pixel or two off it, is on it.
  for (const gap of [0, 2]) {
    const edge = await build('edge' + gap, [x - 20, y - 100 - gap, 40, 100])
    assert.ok(!edge.stdout.includes('forearm_pose_R ends'), `A forearm ending ${gap} above the elbow needs no note: ` + edge.stdout)
  }
  // One that really stops short still gets the note, with the true lower edge.
  const short = await build('short', [x - 20, y - 110, 40, 100])
  assert.ok(short.stdout.includes(`forearm_pose_R ends at ${x},${y - 10}, but`), 'Name a forearm that stops short: ' + short.stdout)
  await assert.rejects(build('wrong', [20, 200, 30, 100], { id: 'hat', alternate: 'pose.png' }), /Use alternate only/)

  const p = await browser.newPage({ viewport: { width: 1200, height: 900 }, acceptDownloads: true })
  const look = async () => {
    const [d] = await Promise.all([p.waitForEvent('download'), p.click('#still')])
    const image = await loadImage(fs.readFileSync(await d.path())),
      g = createCanvas(image.width, image.height).getContext('2d')
    g.drawImage(image, 0, 0)
    return g.getImageData(0, 0, image.width, image.height).data
  }
  const show = async (name) => {
    await p.goto(pathToFileURL(path.join(cwd, 'take-' + name, 'index.html')).href)
    await p.waitForFunction(() => !document.querySelector('#act').disabled)
    // Keep the stage equally large for every take.
    await p.addStyleTag({ content: '#sliders { height: 300px; overflow: auto }' })
    await p.waitForFunction(() => {
      const view = document.querySelector('#view')
      return view.height === Math.round(view.getBoundingClientRect().height)
    })
    await p.getByRole('slider', { name: 'Turn', exact: true }).fill('0')
  }
  const gloved = (data) => {
    let n = 0
    for (let i = 0; i < data.length; i += 4)
      if (data[i + 3] > 200 && Math.abs(data[i] - 208) + Math.abs(data[i + 1] - 160) + Math.abs(data[i + 2] - 32) < 24) n++
    return n
  }
  await show('plain')
  assert.equal(await p.getByRole('slider', { name: 'Show right hand' }).count(), 0, 'No second forearm, no control')
  const plain = await look()
  await show('hand')
  // The layers sit elsewhere in the texture, so a few samples round differently.
  const rest = await look()
  assert.equal(rest.length, plain.length)
  assert.ok(rest.every((v, i) => Math.abs(v - plain[i]) <= 8), 'The resting picture must not change')
  await p.getByRole('slider', { name: 'Show right hand' }).fill('1')
  assert.ok(gloved(await look()) > 1000, 'The hand must appear')
  await p.close()
  console.log('PASS · a hand the picture hides stays unseen at rest and appears on demand')
}
