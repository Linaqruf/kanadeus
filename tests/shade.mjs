// The shadow of the fringe: invisible at rest, a clean tone in a turn, and off when the client says so.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createCanvas, loadImage } from '@napi-rs/canvas'

// Skin with a dark line, a fringe of three strands and a painted shadow beside the
// middle one, where the new shadow falls in a turn.
const art = (options, extra = '') => `
export const rigOptions = ${JSON.stringify(options)}
${extra}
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
  'body.png': layer(createCanvas, (g) => { g.fillStyle = '#3c5a78'; g.fillRect(150, 560, 300, 190) }),
  'face.png': layer(createCanvas, (g) => {
    oval(g, 300, 350, 150, 200, '#fcd4bc')
    g.fillStyle = '#d49c8c'
    g.fillRect(290, 275, 40, 60)
    g.fillStyle = '#201018'
    g.fillRect(330, 296, 40, 5)
  }),
  'eye_L.png': layer(createCanvas, (g) => oval(g, 360, 390, 28, 18, '#224466')),
  'eye_R.png': layer(createCanvas, (g) => oval(g, 240, 390, 28, 18, '#224466')),
  'mouth.png': layer(createCanvas, (g) => { g.fillStyle = '#a04848'; g.fillRect(275, 470, 50, 8) }),
  'hair_front.png': layer(createCanvas, (g) => {
    g.fillStyle = '#f0f0e8'
    g.beginPath()
    for (const [x, y] of [[130, 120], [470, 120], [470, 300], [420, 330], [385, 250], [330, 330], [290, 240], [235, 335], [200, 260], [130, 310]]) g.lineTo(x, y)
    g.fill()
  }),
})
`
// `studio` is a page with an empty studio.
export async function checkHairShade(studio, kit, folder) {
  // Build with the packaged kit, as a commission does.
  const cwd = path.join(folder, 'hair shade')
  for (const [name, body] of Object.entries(kit)) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true })
    fs.writeFileSync(path.join(cwd, name), body)
  }
  fs.symlinkSync(path.resolve(import.meta.dirname, '../node_modules'), path.join(cwd, 'node_modules'), 'junction')
  const build = (name, options, extra) => {
    fs.writeFileSync(path.join(cwd, name + '.mjs'), art(options, extra))
    return spawnSync(process.execPath, ['tools/rig.mjs', '--draw', name + '.mjs', name], { cwd, encoding: 'utf8' })
  }
  // A client scene may key the shade like any other control, and a fitting module may move the face.
  const keyed = `export const scene = (t) => ({ AngleX: 30 * Math.sin((Math.PI * t) / 5), HairShade: 1 })
export const calibrate = (model) => {
  const face = model.parts.find((p) => p.id === 'face')
  face.bindings = [...(face.bindings ?? []), { parameter: 'ParamAngleX', channel: 'translateX', from: 6, to: -6 }]
}`
  for (const [name, options, extra] of [['plain', {}], ['shaded', { hairShade: '#d49c8c' }], ['keyed', { hairShade: '#d49c8c' }, keyed]]) {
    const run = build(name, options, extra)
    assert.equal(run.status, 0, run.stderr)
  }
  const rig = (name) => JSON.parse(fs.readFileSync(path.join(cwd, name, 'character.iki'), 'utf8'))
  assert.ok(!rig('plain').parameters.some((p) => p.id === 'ParamHairShade'), 'The shade must be off by default')
  assert.ok(rig('shaded').parameters.some((p) => p.id === 'ParamHairShade'))
  const [face, skin, shade] = ['face', 'hair_shade_skin', 'hair_shade'].map((id) => rig('keyed').parts.find((p) => p.id === id).bindings)
  assert.deepEqual([skin, shade.slice(0, -3)], [face, face], 'The shade has to stay on a face that was moved later')
  assert.match(build('light', { hairShade: '#ffffff' }).stderr, /darker than the skin/)
  assert.match(build('word', { hairShade: 'brown' }).stderr, /true or to a #rrggbb color/)

  const p = await studio.context().browser().newPage({ viewport: { width: 1200, height: 900 }, acceptDownloads: true })
  const show = async (name) => {
    await p.goto(pathToFileURL(path.join(cwd, name, 'index.html')).href)
    await p.waitForFunction(() => !document.querySelector('#act').disabled)
    // The switch adds a row to the panel, which can stretch the stage and the saved picture. Keep their size.
    await p.addStyleTag({ content: '#stage { align-self: start }' })
    await p.waitForFunction(() => {
      const view = document.querySelector('#view')
      return view.height === Math.round(view.getBoundingClientRect().height)
    })
  }
  // Compare what Save pose writes, on paper.
  const pose = async (label, value) => {
    await p.getByRole('slider', { name: label, exact: true }).fill(String(value))
    return look()
  }
  const look = async () => {
    const [d] = await Promise.all([p.waitForEvent('download'), p.click('#still')])
    const image = await loadImage(fs.readFileSync(await d.path())),
      g = createCanvas(image.width, image.height).getContext('2d')
    g.fillStyle = '#eee'
    g.fillRect(0, 0, image.width, image.height)
    g.drawImage(image, 0, 0)
    return g.getImageData(0, 0, image.width, image.height).data
  }
  const compare = (a, b) => {
    assert.equal(a.length, b.length, 'Both pictures need the same size')
    const changed = []
    for (let i = 0; i < a.length; i += 4)
      if (Math.max(...[0, 1, 2].map((c) => Math.abs(a[i + c] - b[i + c]))) > 8) changed.push(i)
    return changed
  }
  await show('plain')
  const toggle = p.getByRole('checkbox', { name: 'Hair shade' })
  assert.ok(await toggle.isHidden(), 'A rig without a shade needs no switch')
  const rest = await pose('Turn', 0),
    turned = await pose('Turn', 30)
  await show('shaded')
  const shadedRest = await pose('Turn', 0),
    shadedTurn = await pose('Turn', 30)
  assert.equal(compare(rest, shadedRest).length, 0, 'The resting picture must stay the same')
  const shadow = compare(turned, shadedTurn)
  assert.ok(shadow.length > 300, 'The turn must show the shadow, got ' + shadow.length + ' samples')
  // Every changed sample was lit skin and gets at most the painted shadow color.
  const wrong = shadow.filter(
    (i) => turned[i] < 235 || turned[i + 1] < 190 || shadedTurn[i] < 205 || shadedTurn[i + 1] < 148
  )
  assert.ok(wrong.length < shadow.length * 0.02, wrong.length + ' of ' + shadow.length + ' samples are no plain shadow on skin')

  // Off means off, also after a reset and while the scene plays.
  await toggle.uncheck()
  assert.equal(compare(turned, await look()).length, 0, 'The switch must remove the shadow from the held pose')
  await p.getByRole('button', { name: 'Play scene' }).click()
  await p.getByRole('button', { name: 'Reset' }).click()
  assert.equal(compare(turned, await pose('Turn', 30)).length, 0, 'The shadow must stay off after the scene and a reset')
  await toggle.check()
  assert.equal(compare(shadedTurn, await look()).length, 0, 'The switch must bring the same shadow back')

  // The scene keeps setting its control. The choice of the client wins.
  const scene = async () => {
    await p.getByRole('button', { name: 'Play scene' }).click()
    await p.waitForFunction(() => /Scene · [23]\./.test(document.querySelector('#status').textContent))
    await p.click('#freeze')
    return look()
  }
  await show('keyed')
  await toggle.uncheck()
  const dark = await scene()
  await toggle.check()
  const back = compare(dark, await look()).length
  assert.ok(back > 300, 'A scene that sets the shade may not bring it back, got ' + back + ' samples')
  await toggle.uncheck()
  assert.equal(compare(dark, await look()).length, 0)
  await p.close()

  // In the studio the choice holds for every moment and for the next take.
  const file = (name) => ({
    name: name + '.iki',
    mimeType: 'application/json',
    buffer: fs.readFileSync(path.join(cwd, name, 'character.iki')),
  })
  const add = async (name) => {
    await studio.setInputFiles('#inputProof', file(name))
    await studio.waitForFunction((title) => document.querySelector('#sceneTitle').textContent === title, name + '.iki')
  }
  const picture = createCanvas(600, 760)
  picture.getContext('2d').fillRect(150, 150, 300, 400)
  await studio.setInputFiles('#inputArt', { name: 'Shape.png', mimeType: 'image/png', buffer: picture.toBuffer('image/png') })
  await studio.waitForSelector('#loaded')
  await studio.fill('#direction', 'Turn to the left.')
  await studio.click('#prepare')
  await studio.waitForSelector('#modal[open]')
  await studio.keyboard.press('Escape')
  await add('shaded')
  const button = studio.getByRole('button', { name: 'Hair shade' })
  const at = async (seconds, side = '#live') => {
    await studio.fill('#scrub', String(seconds))
    const image = await loadImage(await studio.locator(side).screenshot()),
      g = createCanvas(image.width, image.height).getContext('2d')
    g.drawImage(image, 0, 0)
    return g.getImageData(0, 0, image.width, image.height).data
  }
  let moment = 0,
    most = 0
  const on = new Map()
  for (const s of [1, 2, 3, 4, 5, 6, 7, 8]) on.set(s, await at(s))
  await button.click()
  assert.equal(await button.getAttribute('aria-pressed'), 'false')
  for (const [s, view] of on) {
    const count = compare(view, await at(s)).length
    if (count > most) [moment, most] = [s, count]
  }
  assert.ok(most > 60, 'The studio must show the shadow in a turn, got ' + most + ' samples')
  const off = await at(moment)
  await add('plain')
  assert.ok(await button.isHidden(), 'A take without a shade needs no switch')
  await studio.selectOption('#take', { label: 'Rig 1 · shaded.iki' })
  await button.waitFor()
  assert.equal(await button.getAttribute('aria-pressed'), 'false')
  assert.equal(compare(off, await at(moment)).length, 0, 'The shadow must stay off when the take returns')
  await add('keyed')
  const without = await at(2.5)
  await button.click()
  assert.ok(compare(without, await at(2.5)).length > 60, 'The choice also holds in a scene that sets the shade')
  await studio.selectOption('#take', { label: 'Rig 1 · shaded.iki' })
  await studio.waitForFunction(() => document.querySelector('#sceneTitle').textContent === 'shaded.iki')
  assert.equal(compare(on.get(moment), await at(moment)).length, 0, 'The studio must bring the shadow back')

  // Side by side, the switch holds for both rigs, also when only the left one has a shade.
  await studio.selectOption('#take', { label: 'Rig 2 · plain.iki' })
  await studio.waitForFunction(() => document.querySelector('#sceneTitle').textContent === 'plain.iki')
  assert.ok(await button.isHidden())
  const beside = async (label) => {
    await studio.selectOption('#peerTake', { label })
    if (label !== 'Original')
      await studio.waitForFunction(() => !document.querySelector('#peerLive').hidden && !document.querySelector('#peerLive').style.visibility)
  }
  await studio.click('#pair')
  await beside('Rig 1 · shaded.iki')
  assert.ok(await button.isVisible(), 'The rig on the left has a shade')
  const left = await at(moment, '#peerLive')
  await button.click()
  const bare = await at(moment, '#peerLive')
  assert.ok(compare(left, bare).length > 20, 'The switch has to reach the rig on the left')
  await beside('Original')
  assert.ok(await button.isHidden(), 'Neither side has a shade now')
  await beside('Rig 1 · shaded.iki')
  assert.equal(compare(bare, await at(moment, '#peerLive')).length, 0, 'The choice holds for a rig that opens on the left')
  await button.click()
  assert.equal(compare(left, await at(moment, '#peerLive')).length, 0)
  await studio.click('#pair')
  console.log('PASS · the fringe casts a shadow in a turn, never at rest, and the client can turn it off')
}
