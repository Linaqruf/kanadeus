// Soft areas lag behind the body and change their size, while everything else keeps its place.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { ParameterStore, PhysicsMotion } from '@ikijs/engine'

const belly = { name: 'Belly', areas: [{ at: [150, 300], size: [55, 50] }], weight: 0.5, resize: true }
const art = (soft) => `
const layer = (createCanvas, boxes) => {
  const canvas = createCanvas(300, 380), g = canvas.getContext('2d')
  for (const [color, ...box] of boxes) { g.fillStyle = color; g.fillRect(...box) }
  return canvas
}
export const paint = (createCanvas) => ({
  'body.png': layer(createCanvas, [['#3c5a78', 90, 215, 120, 160], ['#4f8a4a', 135, 290, 30, 20]]),
  'face.png': layer(createCanvas, [['#fcd4bc', 80, 50, 140, 160]]),
  'eye_R.png': layer(createCanvas, [['#224466', 105, 120, 28, 16]]),
  'eye_L.png': layer(createCanvas, [['#224466', 167, 120, 28, 16]]),
  'mouth.png': layer(createCanvas, [['#a04848', 138, 165, 24, 5]]),
})
${soft ? 'export const soft = ' + JSON.stringify(soft) : ''}
`
export async function checkSoftAreas(browser, kit, folder) {
  const cwd = path.join(folder, 'soft areas')
  for (const [name, body] of Object.entries(kit)) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true })
    fs.writeFileSync(path.join(cwd, name), body)
  }
  fs.symlinkSync(path.resolve(import.meta.dirname, '../node_modules'), path.join(cwd, 'node_modules'), 'junction')
  const build = (name, soft) => {
    fs.writeFileSync(path.join(cwd, name + '.mjs'), art(soft))
    return spawnSync(process.execPath, ['tools/rig.mjs', '--draw', name + '.mjs', name], { cwd, encoding: 'utf8' })
  }
  const heavy = { ...belly, weight: 1 },
    light = { ...belly, weight: 0 }
  for (const [name, soft] of Object.entries({ plain: null, soft: [belly, { ...belly, name: 'Hem', areas: [{ at: [150, 352], size: [60, 30] }], amount: 0.3 }], heavy: [heavy], light: [light] })) {
    const built = build(name, soft)
    assert.equal(built.status, 0, built.stderr)
  }
  const refused = {
    twice: [[belly, belly], /Duplicate soft area/],
    beside: [[{ ...belly, areas: [{ at: [20, 20], size: [10, 10] }] }], /does not touch body/],
    missing: [[{ ...belly, layer: 'arm_L' }], /needs the layer arm_L/],
    together: [[belly, { ...belly, name: 'Waist' }], /Belly and Waist would fold/],
    shape: [[{ ...belly, areas: [{ at: [150, 300] }] }], /canvas pixels/],
    huge: [[{ ...belly, areas: [{ at: [150, 300], size: [151, 50] }] }], /larger than the canvas/],
    pattern: [[{ ...belly, layer: '.*' }], /name of a part/],
    bracket: [[{ ...belly, layer: '(' }], /name of a part/],
    word: [[{ ...belly, resize: 'no' }], /true or false/],
  }
  for (const [name, [soft, message]] of Object.entries(refused)) {
    assert.match(build(name, soft).stderr, message)
    assert.ok(!fs.existsSync(path.join(cwd, name)), 'A refused take must not be saved')
  }

  // One short turn of the body. The area swings past its rest and settles there.
  const swing = (name) => {
    const model = JSON.parse(fs.readFileSync(path.join(cwd, name, 'character.iki'), 'utf8')),
      store = new ParameterStore(model.parameters),
      springs = new PhysicsMotion(
        model.physics.filter((p) => p.id.startsWith('soft_')),
        model.parameters,
        store.get.bind(store),
        store.set.bind(store)
      ),
      values = []
    for (let i = 0; i <= 300; i++) {
      store.set('ParamBodyAngleX', i < 30 ? 0 : 8)
      springs.update((i * 1000) / 60)
      values.push(store.get('ParamDetail_BellySide'))
    }
    const peak = Math.max(...values.map(Math.abs))
    const first = values.findIndex((v) => Math.abs(v) > 0.05),
      back = values.findIndex((v, i) => i > first && v * values[first] < 0)
    return { values, peak, back, rest: values.findLastIndex((v) => Math.abs(v) > 0.05 * peak) }
  }
  const [a, b, c] = ['light', 'soft', 'heavy'].map(swing)
  assert.ok(b.values.slice(0, 30).every((v) => v === 0), 'Nothing moves before the body does')
  assert.ok(Math.min(...b.values) < -0.1 && Math.max(...b.values) > 0.05, 'The area must swing to both sides')
  assert.ok(Math.abs(b.values.at(-1)) < 0.01, 'The area must come to rest while the body holds')
  assert.ok(a.rest < b.rest && b.rest < c.rest, 'More weight swings longer')
  assert.ok(a.back > 0 && a.back < b.back && b.back < c.back, 'More weight swings slower')

  // Two overlapping areas move the skin between them as one, without adding up.
  const pair = { ...belly, areas: [{ at: [135, 300], size: [45, 45] }, { at: [165, 300], size: [45, 45] }], amount: 0.5, resize: false }
  const paired = build('pair', [pair])
  assert.equal(paired.status, 0, paired.stderr)
  const { parts } = JSON.parse(fs.readFileSync(path.join(cwd, 'pair/character.iki'), 'utf8')),
    skin = parts.find((q) => q.id === 'body'),
    { offsets } = skin.warps.find((w) => w.parameter === 'ParamDetail_Belly').keyforms.at(-1),
    limit = 45 * 0.5 * (0.1 + 0.12 * belly.weight)
  let most = 0,
    between = 0
  for (let i = 0; i < offsets.length; i += 2) {
    const x = 150 + skin.transform.x + skin.mesh.vertices[i] * skin.width,
      y = 190 - skin.transform.y - skin.mesh.vertices[i + 1] * skin.height,
      up = offsets[i + 1] * skin.height
    most = Math.max(most, up)
    if (Math.abs(x - 150) < 6 && Math.abs(y - 300) < 6) between = Math.max(between, up)
  }
  assert.ok(most <= limit * 1.001, `Overlapping areas move ${most.toFixed(2)} px instead of at most ${limit.toFixed(2)} px`)
  assert.ok(between > limit * 0.9, `The middle moves only ${between.toFixed(2)} of ${limit.toFixed(2)} px`)

  const p = await browser.newPage({ viewport: { width: 1200, height: 900 }, acceptDownloads: true })
  const show = async (name) => {
    await p.goto(pathToFileURL(path.join(cwd, name, 'index.html')).href)
    await p.waitForFunction(() => !document.querySelector('#act').disabled)
    await p.addStyleTag({ content: '#sliders, #details { height: 200px }' })
    await p.getByRole('slider', { name: 'Turn', exact: true }).fill('0')
  }
  const look = async () => {
    const [d] = await Promise.all([p.waitForEvent('download'), p.click('#still')])
    const image = await loadImage(fs.readFileSync(await d.path())),
      g = createCanvas(image.width, image.height).getContext('2d')
    g.drawImage(image, 0, 0)
    return { width: image.width, height: image.height, data: g.getImageData(0, 0, image.width, image.height).data }
  }
  // The painted patch in the middle of the area, and the eyes far away from it.
  const box = ({ data, width }, [r, g, b]) => {
    let left = Infinity, top = Infinity, right = -1, bottom = -1
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 200 || Math.abs(data[i] - r) + Math.abs(data[i + 1] - g) + Math.abs(data[i + 2] - b) > 30) continue
      const x = (i / 4) % width, y = Math.floor(i / 4 / width)
      left = Math.min(left, x); right = Math.max(right, x)
      top = Math.min(top, y); bottom = Math.max(bottom, y)
    }
    assert.ok(right >= 0, 'The color must be visible')
    return { width: right - left + 1, middle: (top + bottom) / 2, left, top }
  }
  const patch = [79, 138, 74], eyes = [34, 68, 102]
  await show('soft')
  await p.locator('#details').evaluate((el) => (el.open = true))
  const size = p.getByRole('slider', { name: 'Belly size' }),
    bounce = p.getByRole('slider', { name: 'Belly up and down' }),
    rest = await look()
  await size.fill('1')
  const large = await look()
  assert.ok(box(large, patch).width > box(rest, patch).width * 1.15, 'Size 1 must be wider')
  assert.deepEqual(box(large, eyes), box(rest, eyes), 'Everything outside the area stays')
  await bounce.fill('-1')
  const low = box(await look(), patch).middle - box(large, patch).middle
  await size.fill('0')
  await bounce.fill('0')
  const neutral = await look()
  assert.ok(Buffer.from(neutral.data).equals(Buffer.from(rest.data)), 'The neutral drawing must come back')
  const hem = p.getByRole('slider', { name: 'Hem size' })
  await hem.fill('1')
  assert.ok(!Buffer.from((await look()).data).equals(Buffer.from(rest.data)), 'A second area on the layer must change its size too')
  await hem.fill('0')
  await bounce.fill('-1')
  const usual = box(await look(), patch).middle - box(rest, patch).middle
  assert.ok(usual > 0 && low > usual, 'A larger area must swing further')

  // The chosen size stays on in the scene and after a reset.
  await size.fill('1')
  await p.getByRole('button', { name: 'Play scene' }).click()
  await p.getByRole('button', { name: 'Reset' }).click()
  assert.equal(await size.inputValue(), '1')
  await p.close()
  console.log('PASS · soft areas follow late, settle, change their size and leave the rest alone')
}
