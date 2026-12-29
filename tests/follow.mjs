// Following a face: the character mirrors it, its springs react, and nothing leaves the computer.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { createCanvas } from '@napi-rs/canvas'
import { chromium } from 'playwright-core'
import { faceFollower, headPose } from '../kit/src/follow.js'

const rad = Math.PI / 180
// A head that first tilts, then nods, then turns, stored by columns like the tracker does.
function matrix(turn, nod, tilt) {
  const [cy, sy, cx, sx, cz, sz] = [turn, -nod, tilt].flatMap((a) => [Math.cos(a * rad), Math.sin(a * rad)])
  return [
    [cy * cz + sy * sx * sz, cx * sz, -sy * cz + cy * sx * sz, 0],
    [-cy * sz + sy * sx * cz, cx * cz, sy * sz + cy * sx * cz, 0],
    [sy * cx, -sx, cy * cx, 0],
    [0, 0, -40, 1],
  ].flat()
}
const range = (min, max, value = 0) => ({ min, max, default: value })
const controls = new Map(
  Object.entries({
    AngleX: range(-30, 30),
    AngleY: range(-30, 30),
    AngleZ: range(-30, 30),
    BodyAngleX: range(-10, 10),
    EyeLOpen: range(0, 1, 1),
    EyeROpen: range(0, 1, 1),
    EyeBallX: range(-1, 1),
    MouthOpenY: range(0, 1),
    MouthForm: range(-1, 1),
  }).map(([id, p]) => ['Param' + id, p])
)
function follower() {
  const f = faceFollower((id) => controls.get(id))
  const show = (m, scores, seconds = 3) => {
    for (let i = 0; i < seconds * 60; i++) {
      if (i % 2 === 0) f.see(m, scores)
      f.step(1000 / 60)
    }
  }
  return { ...f, show, value: (id, idle = controls.get('Param' + id).default) => f.apply('Param' + id, idle) }
}

function checkValues() {
  for (const pose of [[20, 0, 0], [0, 15, 0], [0, 0, -25], [18, -12, 9]]) {
    const h = headPose(matrix(...pose))
    for (const [i, k] of ['turn', 'nod', 'tilt'].entries()) assert.ok(Math.abs(h[k] - pose[i]) < 1e-9, k + ' of ' + pose)
  }
  // The place of the camera and a resting smile are not part of the acting.
  const rest = { mouthSmileLeft: 0.3, mouthSmileRight: 0.3 },
    f = follower()
  assert.equal(f.state(), 'lost')
  f.see(matrix(6, -10, 3), rest)
  assert.equal(f.state(), 'measuring')
  f.show(matrix(6, -10, 3), rest)
  assert.equal(f.state(), 'following')
  for (const id of ['AngleX', 'AngleY', 'AngleZ', 'MouthForm', 'MouthOpenY']) assert.ok(Math.abs(f.value(id)) < 0.01, id + ' rests')
  assert.ok(f.value('EyeLOpen') > 0.99 && f.value('EyeROpen') > 0.99)

  // Toward the right of the camera picture is toward the left of a mirror.
  f.show(matrix(16, -5, 13), rest)
  assert.ok(f.value('AngleX') < -8 && f.value('AngleY') > 4 && f.value('AngleZ') > 8)
  assert.ok(f.value('BodyAngleX') < -0.8, 'The body goes along a little')
  f.show(matrix(80, -10, 3), rest)
  assert.equal(Math.round(f.value('AngleX')), -30, 'A control never leaves its range')
  f.show(matrix(6, -10, 3), { ...rest, lipGap: 0.12, mouthSmileLeft: 0.8, mouthSmileRight: 0.8, eyeLookOutLeft: 0.5, eyeLookInRight: 0.5 })
  assert.ok(f.value('MouthOpenY') > 0.8 && f.value('MouthForm') > 0.8 && f.value('EyeBallX') < -0.5)

  // The right eye of a person is on the right of a mirror, where the character has its left one.
  f.show(matrix(6, -10, 3), { ...rest, eyeBlinkRight: 0.9 })
  assert.ok(f.value('EyeLOpen') < 0.05 && f.value('EyeROpen') > 0.95, 'A wink closes the eye on the same side')
  f.show(matrix(6, -10, 3), { ...rest, eyeBlinkRight: 0.4, eyeBlinkLeft: 0.3 })
  assert.ok(Math.abs(f.value('EyeLOpen') - f.value('EyeROpen')) < 1e-6, 'A small difference is noise')

  // A real blink lasts a few pictures. These scores come from videos of people whose open eyes rate very differently.
  for (const [open, blink] of [[0.05, [0.2, 0.52, 0.3]], [0.13, [0.25, 0.54, 0.49, 0.3]], [0.42, [0.5, 0.7, 0.55]]]) {
    const eyes = (v) => ({ eyeBlinkLeft: v, eyeBlinkRight: v, lipGap: 0.005 }),
      person = follower()
    person.show(matrix(0, 0, 0), eyes(open))
    assert.ok(person.value('EyeLOpen') > 0.95, 'Open eyes stay open at ' + open)
    let lowest = 1
    for (const v of blink) {
      person.see(matrix(0, 0, 0), eyes(v))
      // The tracker manages about 20 pictures per second.
      for (let i = 0; i < 3; i++) {
        person.step(1000 / 60)
        lowest = Math.min(lowest, person.value('EyeLOpen'))
      }
    }
    assert.ok(lowest < 0.2, `The blink of eyes that rest at ${open} closes the lid: ${lowest}`)
    person.show(matrix(0, 0, 0), eyes(open), 0.3)
    assert.ok(person.value('EyeLOpen') > 0.9, 'And it opens again')
    // Closed lips close the mouth, also for somebody who talked while the rest was measured.
    assert.ok(person.value('MouthOpenY') < 0.01)
  }
  const talker = follower()
  talker.show(matrix(0, 0, 0), { lipGap: 0.08 })
  assert.ok(talker.value('MouthOpenY') > 0.4 && talker.value('MouthOpenY') < 0.6)
  talker.show(matrix(0, 0, 0), { lipGap: 0.006 })
  assert.ok(talker.value('MouthOpenY') < 0.01)
  f.show(matrix(36, -10, 3), { ...rest, eyeBlinkLeft: 0.9 })
  assert.ok(f.value('EyeLOpen') > 0.95 && f.value('EyeROpen') > 0.95, 'The hidden eye of a turned head copies the other')

  // Without a face the idle comes back smoothly. Broken numbers count as no face.
  f.show(matrix(26, -10, 3), rest)
  const held = f.value('AngleX', 5)
  f.see(null)
  f.step(1000 / 60)
  assert.ok(Math.abs(f.value('AngleX', 5) - held) < 1.5 && !f.done(), 'No jump when the face is lost')
  f.show(null, undefined, 1)
  assert.ok(f.done() && f.value('AngleX', 5) === 5)
  f.see(Array(16).fill(NaN), rest)
  assert.equal(f.state(), 'lost')
  assert.equal(f.apply('ParamHairSwayX', 7), 7, 'Springs keep their own controls')
  // Center takes the present pose as the new rest.
  f.show(matrix(26, -10, 3), rest)
  f.center()
  f.show(matrix(26, -10, 3), rest)
  assert.ok(Math.abs(f.value('AngleX')) < 0.05)
}

// One file per 512 byte header, as npm packs them.
function tar(files) {
  return gzipSync(
    Buffer.concat(
      Object.entries(files).flatMap(([name, body]) => {
        const head = Buffer.alloc(512),
          data = Buffer.alloc(Math.ceil(body.length / 512) * 512)
        head.write(name)
        head.write(body.length.toString(8).padStart(11, '0'), 124)
        data.write(body)
        return [head, data]
      })
    )
  )
}
// A plain character with a ribbon on a spring.
const boxes = {
  hair_back: [70, 60, 160, 170],
  body: [90, 215, 120, 160],
  face: [95, 80, 110, 130],
  nose: [148, 145, 4, 6],
  lip_upper: [136, 160, 28, 4],
  mouth_inner: [138, 163, 24, 12],
  lip_lower: [136, 174, 28, 4],
  eye_R: [105, 120, 28, 16],
  eye_L: [167, 120, 28, 16],
  swing_hair_back__10Ribbon: [205, 90, 30, 90],
}
// Stands in for the real tracker, which is too large for a test. It acts by counting pictures.
const actor = (spy) => `
const matrix = ${matrix.toString().replace('(a * rad)', '(a * Math.PI / 180)').replace('(a * rad)', '(a * Math.PI / 180)')}
let count = 0
export const FaceLandmarker = {
  async createFromOptions(files, options) {
    if (!options.outputFacialTransformationMatrixes || !options.outputFaceBlendshapes) throw Error('options')
    for (const file of [files.wasmLoaderPath, files.wasmBinaryPath, options.baseOptions.modelAssetPath]) if (!(await fetch(file)).ok) throw Error(file)
    // The real one reports usage from here.
    await fetch('${spy}', { method: 'POST', mode: 'no-cors', body: 'usage' }).catch(() => {})
    return {
      detectForVideo(frame) {
        if (!(frame.width > 0)) throw Error('No picture')
        const phase = ++count <= 25 ? 0 : count <= 85 ? 1 : 2
        if (phase === 2) return { faceLandmarks: [], facialTransformationMatrixes: [], faceBlendshapes: [] }
        // Forehead, chin and both lips, as shares of a picture that is wider than high.
        const points = [], gap = phase ? 0.06 : 0
        points[10] = { x: 0.5, y: 0.2, z: 0 }
        points[152] = { x: 0.5, y: 0.7, z: 0 }
        points[13] = { x: 0.5, y: 0.6 - gap, z: 0 }
        points[14] = { x: 0.5, y: 0.6, z: 0 }
        return {
          faceLandmarks: [points],
          facialTransformationMatrixes: [{ data: phase ? matrix(20, 10, 15) : matrix(0, 0, 0) }],
          // The mouth has to work without this score.
          faceBlendshapes: [{ categories: [{ categoryName: 'jawOpen', score: 0 }] }],
        }
      },
    }
  },
}
`

export async function checkFollow(offline, library, launch) {
  checkValues()
  const cwd = path.join(library, 'live kit')
  for (const [name, body] of Object.entries(offline)) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true })
    fs.writeFileSync(path.join(cwd, name), body)
  }
  fs.symlinkSync(path.resolve(import.meta.dirname, '../node_modules'), path.join(cwd, 'node_modules'), 'junction')
  const build = async (take, shapes) => {
    const layers = path.join(cwd, 'layers of ' + take)
    fs.mkdirSync(layers)
    for (const [i, [id, box]] of Object.entries(shapes).entries()) {
      const canvas = createCanvas(300, 380),
        g = canvas.getContext('2d')
      g.fillStyle = `hsl(${i * 40} 60% 50%)`
      g.fillRect(...box)
      fs.writeFileSync(path.join(layers, id + '.png'), canvas.toBuffer('image/png'))
    }
    await promisify(execFile)(process.execPath, ['tools/rig.mjs', layers, take], { cwd })
  }
  await build('take', boxes)
  const { lip_upper, mouth_inner, lip_lower, ...others } = boxes
  await build('take-simple', { ...others, mouth: [138, 165, 24, 5] })
  const { live, setup, sources } = await import(pathToFileURL(path.join(cwd, 'tools/live.mjs')).href),
    tracker = path.join(cwd, 'tracker'),
    folder = path.join(cwd, 'take')
  await assert.rejects(live(folder, { port: 0 }), /npm run live -- --setup/)
  await assert.rejects(live(path.join(cwd, 'nothing'), { port: 0 }), /take folder/)
  assert.equal(JSON.parse(offline['package.json']).scripts.live, 'node tools/live.mjs')
  for (const s of sources) assert.ok(s.url.startsWith('https://') && /^[0-9a-f]{64}$/.test(s.sum))

  let reports = 0
  const files = new Map(),
    other = http.createServer((req, res) => {
      if (req.url === '/usage') reports++
      const body = files.get(req.url)
      res.writeHead(body ? 200 : 404).end(body)
    })
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve))
  const from = 'http://127.0.0.1:' + other.address().port
  const packed = Object.fromEntries(Object.keys(sources[0].files).map((name) => [name, name]))
  packed['package/vision_bundle.mjs'] = actor(from + '/usage')
  files.set('/package', tar(packed))
  files.set('/model', Buffer.from('model'))
  const sum = (key) => createHash('sha256').update(files.get(key)).digest('hex')
  const list = [
    { ...sources[0], url: from + '/package', sum: sum('/package') },
    { ...sources[1], url: from + '/model', sum: sum('/model') },
  ]
  await assert.rejects(setup(tracker, [list[0], { ...list[1], sum: sum('/package') }]), /not the expected file/)
  await assert.rejects(setup(tracker, [{ ...list[0], url: from + '/gone' }]), /404/)
  assert.ok(!fs.existsSync(tracker), 'A wrong download must not leave files behind')
  await setup(tracker, list)

  const { server, url } = await live(folder, { port: 0 })
  const status = (options) =>
    new Promise((resolve, reject) =>
      http.request(url, options, (res) => resolve(res.resume().statusCode)).on('error', reject).end()
    )
  assert.equal(await status({ headers: { host: 'example.com' } }), 403, 'Another name must not reach the camera page')
  assert.equal(await status({ method: 'POST' }), 405)
  assert.equal(await status({ path: '/take/character.iki' }), 404)
  await assert.rejects(live(folder, { port: server.address().port }), /--port/)

  const browser = await chromium.launch({
    ...launch,
    args: [...launch.args, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  })
  try {
    // The page that a client receives offers no camera.
    const plain = await browser.newPage()
    await plain.goto(pathToFileURL(path.join(folder, 'index.html')).href)
    await plain.waitForSelector('#follow:enabled', { state: 'attached' })
    assert.ok(!(await plain.isVisible('#follow')))
    await plain.close()

    const p = await browser.newPage(),
      errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    await p.goto(url)
    await p.waitForSelector('#follow:enabled')
    assert.ok(!(await p.isVisible('#center')))
    const slider = (name) => `input[aria-label="${name}"]`
    const ribbon = await p.evaluate(() => [...document.querySelectorAll('#detailControls input')].map((i) => i.getAttribute('aria-label')))
    assert.equal(ribbon.length, 1)
    // Watch for the whole performance: the pose, and the hair that swings after it.
    await p.evaluate((ribbon) => {
      window.peak = { Turn: 0, Nod: 0, Tilt: 0, Mouth: 0, [ribbon]: 0 }
      const look = () => {
        for (const k of Object.keys(window.peak)) {
          const v = +document.querySelector(`input[aria-label="${k}"]`).value
          if (Math.abs(v) > Math.abs(window.peak[k])) window.peak[k] = v
        }
        requestAnimationFrame(look)
      }
      look()
    }, ribbon[0])
    await p.click('#follow')
    await p.waitForFunction(() => document.querySelector('#status').textContent === 'Following your face')
    assert.equal(await p.textContent('#follow'), 'Stop camera')
    assert.ok(await p.isVisible('#center'))
    await p.waitForFunction(() => document.querySelector('#status').textContent === 'No face in the picture')
    const peak = await p.evaluate(() => window.peak)
    assert.ok(peak.Turn < -12 && peak.Nod > 7 && peak.Tilt > 9 && peak.Mouth > 0.6, JSON.stringify(peak))
    // Idle alone moves the ribbon by a few hundredths.
    assert.ok(Math.abs(peak[ribbon[0]]) > 0.2, 'The springs have to react to the followed head: ' + peak[ribbon[0]])
    await p.waitForFunction((s) => Math.abs(document.querySelector(s).value) < 4, slider('Tilt'))
    // The camera sees nothing new. What the player says about a broken file has to stay readable.
    await p.setInputFiles('#model', { name: 'broken.iki', mimeType: 'application/json', buffer: Buffer.from('{}') })
    await p.waitForFunction(() => /version/.test(document.querySelector('#status').textContent))
    await p.waitForTimeout(500)
    assert.match(await p.textContent('#status'), /version/, 'The camera may not cover an error')
    assert.equal(await p.textContent('#follow'), 'Stop camera')
    await p.click('#home')
    assert.equal(await p.textContent('#status'), 'No face in the picture')
    await p.click('#follow')
    assert.equal(await p.textContent('#follow'), 'Follow my face')
    assert.ok(!(await p.isVisible('#center')))
    assert.deepEqual(errors, [])
    await p.close()

    // Until the camera answers, everything else keeps working and the wait can be cancelled.
    const waiting = await browser.newPage()
    await waiting.addInitScript(() => {
      const get = MediaDevices.prototype.getUserMedia
      MediaDevices.prototype.getUserMedia = async function (wish) {
        await new Promise((resolve) => { window.answer = resolve })
        const stream = await get.call(this, wish)
        window.track = stream.getTracks()[0]
        return stream
      }
    })
    await waiting.goto(url)
    await waiting.waitForSelector('#follow:enabled')
    await waiting.click('#follow')
    await waiting.waitForFunction(() => window.answer)
    assert.ok(await waiting.isEnabled('#act'), 'The player stays usable')
    const turn = await waiting.inputValue(slider('Turn'))
    await waiting.waitForFunction(([s, v]) => document.querySelector(s).value !== v, [slider('Turn'), turn])
    assert.equal(await waiting.textContent('#follow'), 'Stop camera')
    await waiting.click('#follow')
    assert.equal(await waiting.textContent('#status'), 'Camera off')
    await waiting.evaluate(() => window.answer())
    await waiting.waitForFunction(() => window.track?.readyState === 'ended')
    assert.equal(await waiting.textContent('#follow'), 'Follow my face')
    assert.equal(await waiting.textContent('#status'), 'Camera off')
    await waiting.close()

    // Without its tracker the player must not blame the camera, and the camera goes off again.
    const broken = await browser.newPage()
    await broken.addInitScript(() => {
      window.tracks = []
      const get = MediaDevices.prototype.getUserMedia
      MediaDevices.prototype.getUserMedia = async function (wish) {
        const stream = await get.call(this, wish)
        window.tracks.push(...stream.getTracks())
        return stream
      }
    })
    await broken.route('**/follow-worker.js', (route) => route.abort())
    await broken.goto(url)
    await broken.waitForSelector('#follow:enabled')
    await broken.click('#follow')
    await broken.waitForFunction(() => document.querySelector('#status').textContent === 'The face tracker could not start.')
    await broken.waitForSelector('#follow:enabled')
    assert.equal(await broken.textContent('#follow'), 'Follow my face')
    assert.deepEqual(await broken.evaluate(() => window.tracks.map((t) => t.readyState)), ['ended'])
    await broken.close()

    // One closed line cannot open. The player says so and leaves it alone.
    const simple = await live(path.join(cwd, 'take-simple'), { port: 0 })
    try {
      const s = await browser.newPage()
      await s.goto(simple.url)
      await s.waitForSelector('#follow:enabled')
      await s.click('#follow')
      await s.waitForFunction(() => /This mouth cannot open/.test(document.querySelector('#status').textContent))
      await s.waitForFunction((t) => document.querySelector(t).value < -12, slider('Turn'))
      assert.equal(await s.inputValue(slider('Mouth')), '0')
    } finally {
      simple.server.close()
    }
    assert.equal(reports, 0, 'The tracker must not reach another address')
  } finally {
    await browser.close()
    server.close()
    other.close()
  }
  console.log('PASS · the live player mirrors a face, returns to idle and keeps every connection local')
}
