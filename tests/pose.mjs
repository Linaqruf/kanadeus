// npm run pose: any pose and crop drawn straight into the crop, on a colored ground, with a grid and a second take.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { createCanvas, loadImage } from '@napi-rs/canvas'

const run = promisify(execFile)
// Fine black and white stripes that a reduced picture cannot hold, a blue eye (red in the other take) and distinct shapes.
const art = (eye) => `
const layer = (createCanvas, draw) => {
  const canvas = createCanvas(600, 760)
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
  'hair_back.png': layer(createCanvas, (g) => oval(g, 300, 340, 236, 260, '#5a3f78')),
  'body.png': layer(createCanvas, (g) => {
    g.fillStyle = '#fff'
    g.fillRect(150, 560, 300, 200)
    g.fillStyle = '#000'
    for (let x = 150; x < 450; x += 4) g.fillRect(x, 560, 2, 200)
  }),
  'face.png': layer(createCanvas, (g) => oval(g, 300, 360, 144, 196, '#fcd4bc')),
  'eye_L.png': layer(createCanvas, (g) => oval(g, 360, 380, 28, 18, '${eye}')),
  'eye_R.png': layer(createCanvas, (g) => oval(g, 240, 380, 28, 18, '${eye}')),
  'mouth.png': layer(createCanvas, (g) => { g.fillStyle = '#a04848'; g.fillRect(276, 470, 48, 8) }),
  'hair_front.png': layer(createCanvas, (g) => { g.fillStyle = '#8f6fb0'; g.fillRect(140, 140, 320, 120); oval(g, 300, 96, 68, 68, '#8f6fb0') }),
})
`

// Layout of one sheet: 12 px margin, a 48 px label strip above each cell.
const MARGIN = 12,
  BAND = 48
const decode = async (file) => {
  const image = await loadImage(fs.readFileSync(file)),
    g = createCanvas(image.width, image.height).getContext('2d')
  g.drawImage(image, 0, 0)
  const { data } = g.getImageData(0, 0, image.width, image.height)
  const at = (x, y) => [...data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)]
  return { width: image.width, height: image.height, at, data }
}
// The labels differ with the words of the command, so compare the cell itself.
function same(a, b, [x0, y0], w, h) {
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) if (a.at(x0 + x, y0 + y).join() !== b.at(x0 + x, y0 + y).join()) return false
  return true
}
// Pixels near a color inside the cell whose top left corner is (x0, y0): count and centre.
function find(sheet, [x0, y0], w, h, [r, g, b]) {
  let n = 0,
    sx = 0,
    sy = 0
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [pr, pg, pb] = sheet.at(x0 + x, y0 + y)
      if (Math.abs(pr - r) + Math.abs(pg - g) + Math.abs(pb - b) < 60) (n++, (sx += x), (sy += y))
    }
  return { n, x: sx / n, y: sy / n }
}
// How far a row of the stripes is from the drawing: black 2 px, white 2 px from canvas x = 150, seen from x0 at k per pixel.
function stripeError({ at }, [x0, y0], w, h, from, k) {
  let sum = 0
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const ideal = (Math.floor(from + (x + 0.5) / k) - 150) % 4 < 2 ? 0 : 255
      sum += Math.abs((at(x0 + x, y0 + y).reduce((a, v) => a + v, 0) / 3) - ideal)
    }
  return sum / (w * h)
}

export async function checkPose(kit, folder) {
  const cwd = path.join(folder, 'pose')
  for (const [name, body] of Object.entries(kit)) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true })
    fs.writeFileSync(path.join(cwd, name), body)
  }
  fs.symlinkSync(path.resolve(import.meta.dirname, '../node_modules'), path.join(cwd, 'node_modules'), 'junction')
  assert.equal(JSON.parse(kit['package.json']).scripts.pose, 'node tools/pose.mjs', 'The command must reach the client')
  assert.ok(kit['tools/pose.mjs'] && kit['src/pose-player.js'], 'The command and its player must reach the client')
  for (const [name, eye] of [['take-a', '#224466'], ['take-b', '#cc2222']]) {
    fs.writeFileSync(path.join(cwd, name + '.mjs'), art(eye))
    await run(process.execPath, ['tools/rig.mjs', '--draw', name + '.mjs', name], { cwd })
  }
  const blue = [34, 68, 102],
    red = [204, 34, 34]
  const pose = (...args) => run(process.execPath, ['tools/pose.mjs', ...args], { cwd })
  const picture = async (name, ...args) => {
    await pose('take-a', name + '.png', ...args)
    return decode(path.join(cwd, name + '.png'))
  }
  const refuses = async (pattern, ...args) =>
    assert.rejects(pose(...args), (e) => {
      assert.match(e.stderr, pattern)
      return true
    })

  // The crop lands on the left eye: 100x80 canvas pixels at 6x, the eye centre at (360, 380).
  const eye = ['--crop', '310,340,100,80', '--size', '600']
  const rest = await picture('rest', ...eye)
  assert.deepEqual([rest.width, rest.height], [600 + 2 * MARGIN, 480 + BAND + 2 * MARGIN], 'A crop that is not square keeps its shape')
  const home = [MARGIN, MARGIN + BAND]
  const open = find(rest, home, 600, 480, blue)
  assert.ok(Math.abs(open.x - 300) < 4 && Math.abs(open.y - 240) < 4, 'The crop must land on the eye, got ' + open.x + ',' + open.y)
  assert.ok(open.n > 0.85 * Math.PI * 28 * 18 * 36 && open.n < 1.15 * Math.PI * 28 * 18 * 36, 'The eye is drawn at 6x, got ' + open.n)
  // The ground is the default color where nothing is painted, and the label strip stays outside the picture.
  assert.deepEqual(rest.at(MARGIN + 1, MARGIN + BAND - 1).slice(0, 3), [0x1b, 0x1b, 0x20], 'The label strip lies above the cell')
  const closing = await picture('closed', '--pose', 'EyeLOpen=0', ...eye)
  assert.ok(find(closing, home, 600, 480, blue).n < 0.25 * open.n, 'The named pose must close the left eye')
  // Both eyes are in this view at 1x. The left eye is on the right half and swings about the neck.
  const wide = ['--size', '400', '--crop', '100,200,400,360']
  const turned = await Promise.all(['AngleZ=25', 'AngleZ=-25'].map((v, i) => picture('turn' + i, '--pose', v, ...wide)))
  const heights = turned.map((sheet) => find(sheet, [MARGIN + 200, MARGIN + BAND], 200, 360, blue))
  assert.ok(Math.abs(heights[0].y - heights[1].y) > 8, 'Opposite values must tilt the head opposite ways, got ' + heights.map((h) => h.y))

  // Controls that are not named stay at their default, also after a cell that moved them.
  const two = await picture('two', '--pose', 'EyeLOpen=0,EyeROpen=0', '--pose', 'AngleZ=0', '--crop', '310,340,100,80', '--size', '300')
  assert.ok(find(two, [MARGIN + 300 + MARGIN, MARGIN + BAND], 300, 240, blue).n > 0.85 * open.n / 4, 'The second cell must not inherit closed eyes')
  const plain = await picture('plain', '--pose', 'AngleZ=20', ...wide)
  const spelled = await picture('spelled', '--pose', 'AngleZ=20,EyeLOpen=1,EyeROpen=1,MouthOpenY=0,AngleX=0', ...wide)
  assert.ok(same(plain, spelled, home, 400, 360), 'Naming a default value must change nothing')
  const none = await picture('none', ...wide)
  const spelledRest = await picture('spelled-rest', '--pose', 'EyeLOpen=1', ...wide)
  assert.ok(same(none, spelledRest, home, 400, 360), 'No --pose is the resting pose')
  assert.ok(!same(none, plain, home, 400, 360), 'A named pose must differ from rest')

  // A crop is drawn from the artwork at the output size, not enlarged from a small picture.
  const stripes = await picture('stripes', '--crop', '200,600,200,100', '--size', '600')
  const full = await picture('full', '--size', '190')
  const small = createCanvas(600, 300),
    g = small.getContext('2d')
  const reduced = await loadImage(path.join(cwd, 'full.png'))
  // The stripes at 190 px high are 1 px wide, then blown up to the size of the crop.
  g.drawImage(reduced, MARGIN + (200 * 190) / 760, MARGIN + BAND + (600 * 190) / 760, 50, 25, 0, 0, 600, 300)
  const blown = await (async () => {
    const file = path.join(cwd, 'blown.png')
    fs.writeFileSync(file, small.toBuffer('image/png'))
    return decode(file)
  })()
  const sharp = stripeError(stripes, home, 600, 300, 200, 3),
    soft = stripeError(blown, [0, 0], 600, 300, 200, 3)
  assert.ok(full.width > 0 && sharp < 50 && soft > 1.8 * sharp, 'Stripes must follow the drawing in a crop (' + sharp + ') and not in an enlarged picture (' + soft + ')')

  // The grid lines sit on multiples of the step in canvas pixels. This corner holds only ground.
  const gridded = await picture('grid', '--crop', '0,0,200,200', '--size', '600', '--grid', '50', '--background', '#c04070')
  assert.deepEqual(gridded.at(home[0] + 20, home[1] + 20).slice(0, 3), [0xc0, 0x40, 0x70], 'The background color is used')
  const bright = (x, y) => gridded.at(home[0] + x, home[1] + y).every((v) => v > 200)
  const columns = [...Array(600).keys()].filter((x) => bright(x, 75 + 20))
  const rows = [...Array(600).keys()].filter((y) => bright(75 + 20, y))
  // x = 0, 50, 100, 150 at 3 px per canvas pixel; the line at 200 would lie on the edge of the cell.
  assert.deepEqual(columns, [0, 150, 300, 450], 'Vertical lines at 0, 50, 100 and 150')
  assert.deepEqual(rows, [0, 150, 300, 450], 'Horizontal lines at 0, 50, 100 and 150')
  let ink = 0,
    halo = 0
  for (let y = 0; y < 16; y++)
    for (let x = 154; x < 200; x++) {
      const [r, gr, b] = gridded.at(home[0] + x, home[1] + y)
      if (r > 240 && gr > 240 && b > 240) ink++
      if (r < 70 && gr < 40 && b < 60) halo++
    }
  assert.ok(ink > 8 && halo > 8, 'The numbers are white with a dark outline, got ' + ink + ' and ' + halo)
  // A grid is anchored in canvas pixels, whatever the crop: x = 350 in a crop that starts at 300.
  const shifted = await picture('shift', '--crop', '300,0,200,200', '--size', '600', '--grid', '50')
  assert.equal(shifted.at(home[0] + 150, home[1] + 95).every((v) => v > 200), true, 'x = 350 lies at 150 px of a crop from 300')
  assert.equal(shifted.at(home[0] + 148, home[1] + 95).every((v) => v > 200), false)

  // The second row shows the same poses of the other take with the same framing.
  const both = await picture('both', '--compare', 'take-b', '--pose', 'EyeLOpen=0.5', ...eye)
  assert.equal(both.height, MARGIN + 2 * (BAND + 480 + MARGIN))
  const second = [MARGIN, MARGIN + BAND + 480 + MARGIN + BAND]
  assert.ok(find(both, home, 600, 480, blue).n > 100 && !find(both, home, 600, 480, red).n, 'The first row is the take')
  assert.ok(find(both, second, 600, 480, red).n > 100 && !find(both, second, 600, 480, blue).n, 'The second row is the other take')
  assert.ok(Math.abs(find(both, second, 600, 480, red).x - 300) < 4, 'Both rows use the same crop')

  // Two runs give the same picture.
  const again = await picture('again', '--compare', 'take-b', '--pose', 'EyeLOpen=0.5', ...eye)
  assert.ok(Buffer.from(again.data).equals(Buffer.from(both.data)))

  // An older take may not reach what the newer one does, or lack the control. Say so, in the note and on the sheet.
  const reach = (name, max) => {
    const model = JSON.parse(fs.readFileSync(path.join(cwd, 'take-b', 'character.iki'), 'utf8'))
    model.parameters.push({ id: 'ParamReach', name: 'Reach', min: 0, max, default: 0 })
    fs.mkdirSync(path.join(cwd, name))
    fs.writeFileSync(path.join(cwd, name, 'character.iki'), JSON.stringify(model))
  }
  reach('take-wide', 30)
  reach('take-short', 5)
  const asked = (old, value) => pose('take-wide', old + value + '.png', '--compare', old, '--pose', 'Reach=' + value, '--size', '300')
  const far = await asked('take-short', 30)
  assert.match(far.stdout, /Note: take-short cannot reach Reach=30 and shows 5\.\r?\n/, 'Say what the older take shows: ' + far.stdout)
  const edge = await asked('take-short', 5)
  assert.doesNotMatch(edge.stdout, /Note:/, 'A value the older take reaches needs no note')
  const lacking = await asked('take-b', 30)
  assert.match(lacking.stdout, /Note: take-b has no Reach\.\r?\n/)
  // The label strip of the older take holds more writing than the first one when it carries a note.
  const writing = async (name, row) => {
    const sheet = await decode(path.join(cwd, name + '.png')),
      top = MARGIN + row * (BAND + 300 + MARGIN)
    let n = 0
    for (let y = top; y < top + BAND; y++) for (let x = MARGIN; x < sheet.width - MARGIN; x++) if (sheet.at(x, y).every((v) => v > 200)) n++
    return n
  }
  assert.ok((await writing('take-short30', 1)) > 1.3 * (await writing('take-short30', 0)), 'The sheet says what the older take shows')
  assert.ok(Math.abs((await writing('take-short5', 1)) - (await writing('take-short5', 0))) < 0.15 * (await writing('take-short5', 0)), 'No note when the value is reached')
  assert.ok((await writing('take-b30', 1)) > 1.3 * (await writing('take-b30', 0)), 'The sheet says what the older take lacks')

  // Takes with the same folder name are told apart by their parent folders, as far up as needed.
  for (const dir of ['after/take-02', 'before/take-02', 'x/same/take-02', 'y/same/take-02']) fs.cpSync(path.join(cwd, 'take-b'), path.join(cwd, dir), { recursive: true })
  const strips = async (name, take, old) => {
    await pose(take, name + '.png', '--compare', old, '--size', '300')
    const sheet = await decode(path.join(cwd, name + '.png')),
      row = (top) => sheet.data.slice(4 * sheet.width * top, 4 * sheet.width * (top + BAND))
    return [row(MARGIN), row(MARGIN + BAND + 300 + MARGIN)].map((strip) => Buffer.from(strip))
  }
  const [after, before] = await strips('apart', 'after/take-02', 'before/take-02')
  assert.ok(!after.equals(before), 'Both rows have the same label')
  const [first, again2] = await strips('itself', 'take-b', 'take-b')
  assert.ok(first.equals(again2), 'The labels differ only by the name of the take')
  const wide30 = (dir, folder) => {
    fs.cpSync(path.join(cwd, 'take-wide'), path.join(cwd, dir), { recursive: true })
    return pose(dir, dir.replaceAll('/', '-') + '.png', '--compare', folder, '--pose', 'Reach=30', '--size', '100')
  }
  assert.match((await wide30('new/take-02', 'before/take-02')).stdout, /Note: before\/take-02 has no Reach\.\r?\n/)
  assert.match((await wide30('z/same/take-02', 'y/same/take-02')).stdout, /Note: y\/same\/take-02 has no Reach\.\r?\n/)

  // Errors name what to change.
  await refuses(/Unknown control AngleXX\. Closest: AngleX, /, 'take-a', 'bad.png', '--pose', 'AngleXX=3')
  await refuses(/AngleZ=31 is outside the range of AngleZ, -30 to 30/, 'take-a', 'bad.png', '--pose', 'AngleZ=31')
  await refuses(/has no area/, 'take-a', 'bad.png', '--crop', '10,10,0,50')
  await refuses(/extends beyond the canvas, which is 600x760/, 'take-a', 'bad.png', '--crop', '500,0,200,50')
  await refuses(/once for all poses or once per --pose \(2\), not 3/, 'take-a', 'bad.png', '--pose', 'AngleX=1', '--pose', 'AngleX=2', '--crop', '0,0,9,9', '--crop', '0,0,9,9', '--crop', '0,0,9,9')
  fs.mkdirSync(path.join(cwd, 'empty'))
  await refuses(/exactly one \.iki model/, 'empty', 'bad.png')
  fs.mkdirSync(path.join(cwd, 'twice'))
  for (const name of ['take-a', 'take-b']) {
    const iki = fs.readdirSync(path.join(cwd, name)).find((s) => s.endsWith('.iki'))
    fs.copyFileSync(path.join(cwd, name, iki), path.join(cwd, 'twice', name + '.iki'))
  }
  await refuses(/exactly one \.iki model/, 'twice', 'bad.png')
  await refuses(/exactly one \.iki model/, 'take-a', 'bad.png', '--compare', 'twice')
  fs.writeFileSync(path.join(cwd, 'kept.png'), 'keep')
  await refuses(/Choose a new output file/, 'take-a', 'kept.png')
  assert.equal(fs.readFileSync(path.join(cwd, 'kept.png'), 'utf8'), 'keep')
  await assert.rejects(
    run(process.execPath, ['tools/pose.mjs', 'take-a', 'nobrowser.png'], { cwd, env: { ...process.env, KANADEUS_BROWSER: path.join(cwd, 'no-such-browser') } }),
    (e) => {
      assert.match(e.stderr, /Set KANADEUS_BROWSER to your local Chrome, Edge or Chromium executable\./)
      return true
    }
  )
  await refuses(/is not a color/, 'take-a', 'bad.png', '--background', 'notacolor')
  assert.ok(!fs.existsSync(path.join(cwd, 'bad.png')) && !fs.existsSync(path.join(cwd, 'nobrowser.png')), 'A refused command writes nothing')
  const { stdout } = await pose('take-a', 'said.png', '--size', '100')
  assert.match(stdout, /said\.png 1 cell, 103x172 px\.\r?\n$/)
  console.log('PASS · pose renders the named controls straight into a crop with a grid, ground color and second take, and refuses bad input')
}
