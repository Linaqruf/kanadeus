// One character, two outfits: the clothes change, the pose and the controls stay.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createCanvas, loadImage } from '@napi-rs/canvas'

// Neither color can appear where the soft edges of eyes and skin blend.
const violet = [130, 40, 170],
  green = [79, 138, 74]
const color = (c) => `'rgb(${c})'`
// The dress is wider than the body below it. Its wide sleeves bend at their own elbows and end above the hands.
const clothes = {
  shirt: { body: [[violet, 90, 215, 120, 160]], sleeve: [], leg: 350 },
  // It also hides most of the legs, so on its own it would shift the weight less.
  dress: { body: [[green, 90, 215, 120, 60], [green, 70, 275, 160, 180]], sleeve: [[green, -6, 220, 36, 100]], leg: 440 },
}
const art = ({ body, sleeve, leg }) => `
const layer = (createCanvas, boxes) => {
  const canvas = createCanvas(300, 560), g = canvas.getContext('2d')
  for (const [color, ...box] of boxes) { g.fillStyle = color; g.fillRect(...box) }
  return canvas
}
const skin = '#fcd4bc'
const arm = (x) => [[skin, x, 220, 24, 140], ${sleeve.map(([c, shift, ...box]) => `[${color(c)}, x + ${shift}, ${box}]`)}]
export const paint = (createCanvas) => ({
  'body.png': layer(createCanvas, [${body.map(([c, ...box]) => `[${color(c)}, ${box}]`)}]),
  'leg_R.png': layer(createCanvas, [[skin, 105, ${leg}, 36, ${550 - leg}]]),
  'leg_L.png': layer(createCanvas, [[skin, 159, ${leg}, 36, ${550 - leg}]]),
  'arm_R.png': layer(createCanvas, arm(60)),
  'arm_L.png': layer(createCanvas, arm(216)),
  'face.png': layer(createCanvas, [[skin, 80, 50, 140, 160]]),
  'eye_R.png': layer(createCanvas, [['#224466', 105, 120, 28, 16]]),
  'eye_L.png': layer(createCanvas, [['#224466', 167, 120, 28, 16]]),
  'mouth.png': layer(createCanvas, [['#a04848', 138, 165, 24, 5]]),
})
`
export async function checkOutfits(browser, kit, folder) {
  const cwd = path.join(folder, 'outfits')
  for (const [name, body] of Object.entries(kit)) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true })
    fs.writeFileSync(path.join(cwd, name), body)
  }
  fs.symlinkSync(path.resolve(import.meta.dirname, '../node_modules'), path.join(cwd, 'node_modules'), 'junction')
  const run = (...args) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8' })
  for (const [name, outfit] of Object.entries(clothes)) {
    fs.writeFileSync(path.join(cwd, name + '.mjs'), art(outfit))
    const built = run('tools/rig.mjs', '--draw', name + '.mjs', name)
    assert.equal(built.status, 0, built.stderr)
  }
  const joined = run('tools/wardrobe.mjs', 'shirt', 'dress', 'both', 'Dress')
  assert.equal(joined.status, 0, joined.stderr)
  const info = JSON.parse(fs.readFileSync(path.join(cwd, 'both/inspection.json'), 'utf8'))
  assert.ok(info.layers.some((l) => l.role === 'face') && info.parameters.includes('ParamSwap_Outfit_Dress'), 'Keep the crops for the review')
  assert.match(run('tools/wardrobe.mjs', 'both', 'dress', 'again', 'dress').stderr, /already has/)
  // The clothes of the first take are hidden, so the second one may not lack a limb or a control.
  const { dress: join } = await import(pathToFileURL(path.join(cwd, 'tools/wardrobe.mjs')).href),
    take = (name) => JSON.parse(fs.readFileSync(path.join(cwd, name, 'character.iki'), 'utf8')),
    lacking = (parts, controls) => {
      const rig = take('dress')
      rig.parts = rig.parts.filter((p) => !parts.test(p.id))
      rig.parameters = rig.parameters.filter((p) => !controls.test(p.id))
      return rig
    }
  assert.throws(() => join(take('shirt'), lacking(/^(arm|forearm|elbow)_R$/, /^$/), 'Dress'), /second take has no arm_R/)
  assert.throws(() => join(take('shirt'), lacking(/^$/, /^ParamStance$/), 'Dress'), /same controls\. Check ParamStance/)
  const trimmed = take('shirt')
  trimmed.parameters.push({ id: 'ParamDetail_Ribbon', name: 'Ribbon', min: -1, max: 1, default: 0 })
  assert.ok(join(trimmed, take('dress'), 'Dress'), 'The second outfit may go without a ribbon')
  assert.ok(join(take('both'), take('shirt'), 'Again'), 'A third outfit may follow')
  // One torso carries the head and both outfits, and every leg starts at the same hips. The order must not matter.
  assert.equal(run('tools/wardrobe.mjs', 'dress', 'shirt', 'reverse', 'Shirt').status, 0)
  for (const [take, label] of [['both', '__dress'], ['reverse', '__shirt']]) {
    const rig = JSON.parse(fs.readFileSync(path.join(cwd, take, 'character.iki'), 'utf8')),
      part = (id) => rig.parts.find((p) => p.id === id),
      hips = rig.deformers.flatMap((d) => d.bindings ?? []).filter((b) => b.parameter === 'ParamStance')
    assert.equal(part('body' + label).deformer, part('body').deformer, 'Both outfits must turn with the same torso')
    assert.equal(hips.length, 1)
    for (const id of ['leg_R', 'leg_L', 'leg_R' + label, 'leg_L' + label]) {
      const top = Math.max(...part(id).warps[0].keyforms.at(-1).offsets) * part(id).width
      assert.ok(Math.abs(top - hips[0].to) < 0.01, `${id} moves ${top.toFixed(1)} px and the hips ${hips[0].to.toFixed(1)} px`)
    }
  }

  const p = await browser.newPage({ viewport: { width: 1200, height: 900 }, acceptDownloads: true })
  const show = async (name) => {
    await p.goto(pathToFileURL(path.join(cwd, name, 'index.html')).href)
    await p.waitForFunction(() => !document.querySelector('#act').disabled)
    // The panel sets the size of the stage and of the saved picture. Keep it equal for every take.
    await p.addStyleTag({ content: '#sliders { height: 420px }' })
    await p.waitForFunction(() => {
      const view = document.querySelector('#view')
      return view.height === Math.round(view.getBoundingClientRect().height)
    })
  }
  const pose = async (turn, elbow) => {
    await p.getByRole('slider', { name: 'Turn', exact: true }).fill(String(turn))
    await p.getByRole('slider', { name: 'Right elbow' }).fill(String(elbow))
    return look()
  }
  // Compare what Save pose writes.
  const look = async () => {
    const [d] = await Promise.all([p.waitForEvent('download'), p.click('#still')])
    const image = await loadImage(fs.readFileSync(await d.path())),
      g = createCanvas(image.width, image.height).getContext('2d')
    g.drawImage(image, 0, 0)
    return g.getImageData(0, 0, image.width, image.height).data
  }
  // Where a color sits from left to right. The picture is as wide as the stage.
  const middle = (a, c, width) => {
    let n = 0,
      sum = 0
    for (let i = 0; i < a.length; i += 4) if (near(a, i, c)) n++, (sum += (i / 4) % width)
    assert.ok(n, 'The color must be visible')
    return sum / n
  }
  const near = (a, i, c) => a[i + 3] > 200 && c.every((v, k) => Math.abs(a[i + k] - v) < 12)
  const count = (a, c) => {
    let n = 0
    for (let i = 0; i < a.length; i += 4) if (near(a, i, c)) n++
    return n
  }
  const changed = (a, b) => {
    let n = 0
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 8) n++
    return n
  }
  await show('shirt')
  assert.ok(await p.getByLabel('Outfit').isHidden(), 'A single outfit needs no choice')
  const shirt = await pose(20, 60)
  await show('dress')
  const dress = await pose(0, 60)
  await show('both')
  assert.equal(changed(shirt, await pose(20, 60)), 0, 'The first outfit must look the same as before')
  const choice = p.getByLabel('Outfit')
  await pose(0, 60)
  await choice.selectOption({ label: 'Dress' })
  assert.equal(await p.getByRole('slider', { name: 'Right elbow' }).inputValue(), '60', 'The pose must stay')
  const worn = await look()
  assert.equal(changed(dress, worn), 0, 'The second outfit must keep its own silhouette in the same pose')
  assert.ok(count(worn, green) > 1000 && !count(worn, violet), 'Nothing of the first outfit may show')

  // Head and clothes shift the weight together.
  const width = await p.evaluate(() => document.querySelector('#view').width),
    stance = p.getByRole('slider', { name: 'Stance' }),
    eyes = [34, 68, 102]
  await stance.fill('1')
  const shifted = await look(),
    head = middle(shifted, eyes, width) - middle(worn, eyes, width),
    dressed = middle(shifted, green, width) - middle(worn, green, width)
  assert.ok(head > 1, 'The weight must shift')
  // The edges are straight and land on whole pixels, so each of the two can be off by half a pixel.
  assert.ok(Math.abs(head - dressed) < 1, `The head moves ${head.toFixed(1)} px and the clothes ${dressed.toFixed(1)} px`)
  await stance.fill('0')

  // The clothes stay on in the scene and after a reset.
  await p.getByRole('button', { name: 'Play scene' }).click()
  await p.getByRole('button', { name: 'Reset' }).click()
  const later = await pose(0, 60)
  assert.equal(changed(worn, later), 0, 'The outfit must survive the scene and a reset')
  await choice.selectOption({ label: 'Original' })
  assert.ok(!count(await look(), green), 'The first outfit must come back')
  await p.close()
  console.log('PASS · one character changes between two outfits while pose, controls and silhouettes stay')
}
