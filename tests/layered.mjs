// Open layered files the way drawing programs write them. Paint, order and names must survive.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { createCanvas, loadImage } from '@napi-rs/canvas'

const W = 64,
  H = 48
const u16 = (v) => [(v >> 8) & 255, v & 255],
  u32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255],
  ascii = (s) => [...Buffer.from(s, 'latin1')]
// One plane of samples, compressed in one of the four ways the format knows.
function pack(method, plane, w, h) {
  const rows = Array.from({ length: h }, (_, y) => plane.slice(y * w, (y + 1) * w))
  if (method === 0) return [...u16(0), ...plane]
  if (method === 1) {
    const packed = rows.map((row) => {
      const out = []
      for (let x = 0; x < w; ) {
        let run = 1
        while (x + run < w && run < 128 && row[x + run] === row[x]) run++
        if (run > 1) out.push(257 - run, row[x])
        else out.push(0, row[x])
        x += run
      }
      return out
    })
    return [...u16(1), ...packed.flatMap((r) => u16(r.length)), ...packed.flat()]
  }
  const steps = method === 3 ? rows.flatMap((r) => r.map((v, x) => (x ? (v - r[x - 1]) & 255 : v))) : plane
  return [...u16(method), ...zlib.deflateSync(Buffer.from(steps))]
}
// paint(x, y) returns straight RGBA for a sample inside the layer.
function record({ name, box = [0, 0, 0, 0], paint, method = 1, blend = 'norm', opacity = 255, clip = 0, hidden, mask, section, tags = [] }) {
  const [x, y, w, h] = box,
    px = Array.from({ length: w * h }, (_, i) => (paint ? paint(x + (i % w), y + Math.floor(i / w)) : [0, 0, 0, 0]))
  const channels = [3, 0, 1, 2].map((k) => [k === 3 ? -1 : k, pack(method, px.map((p) => p[k]), w, h)])
  if (mask) {
    const [mx, my, mw, mh] = mask.box
    channels.push([-2, pack(1, Array.from({ length: mw * mh }, (_, i) => mask.at(mx + (i % mw), my + Math.floor(i / mw))), mw, mh)])
  }
  const tag = (key, data) => [...ascii('8BIM' + key), ...u32(data.length), ...data, ...(data.length % 2 ? [0] : [])]
  const short = ascii(name.replace(/[^ -~]/g, '?')),
    title = [short.length, ...short]
  while (title.length % 4) title.push(0)
  const extra = [
    ...(mask ? [...u32(20), ...u32(mask.box[1]), ...u32(mask.box[0]), ...u32(mask.box[1] + mask.box[3]), ...u32(mask.box[0] + mask.box[2]), mask.outside ?? 0, 0, 0, 0] : u32(0)),
    ...u32(0),
    ...title,
    ...tag('luni', [...u32(name.length), ...[...name].flatMap((c) => u16(c.charCodeAt(0)))]),
    ...(section ? tag('lsct', u32(section)) : []),
    ...tags.flatMap((key) => tag(key, [0, 0, 0, 0])),
  ]
  return {
    head: [
      ...u32(y), ...u32(x), ...u32(y + h), ...u32(x + w), ...u16(channels.length),
      ...channels.flatMap(([id, data]) => [...u16(id), ...u32(data.length)]),
      ...ascii('8BIM' + blend), opacity, clip, hidden ? 10 : 8, 0, ...u32(extra.length), ...extra,
    ],
    body: channels.flatMap(([, data]) => data),
  }
}
function psd(layers, flat, { real = 1, mode = 3, white = true } = {}) {
  const records = layers.map(record),
    list = [...u16(-records.length), ...records.flatMap((r) => r.head), ...records.flatMap((r) => r.body)]
  if (list.length % 2) list.push(0)
  const version = [...ascii('8BIM'), ...u16(1057), 0, 0, ...u32(6), ...u32(1), real, 0]
  const merged = [0, 1, 2, 3].flatMap((k) =>
    Array.from({ length: W * H }, (_, i) => {
      const p = flat(i % W, Math.floor(i / W))
      return k === 3 || !white ? p[k] : Math.round(255 + ((p[k] - 255) * p[3]) / 255)
    })
  )
  return Buffer.from([
    ...ascii('8BPS'), ...u16(1), 0, 0, 0, 0, 0, 0, ...u16(4), ...u32(H), ...u32(W), ...u16(8), ...u16(mode),
    ...u32(0), ...u32(version.length), ...version,
    ...u32(list.length + 8), ...u32(list.length), ...list, ...u32(0),
    ...u16(0), ...merged,
  ])
}
function zip(files) {
  const parts = [],
    directory = []
  let at = 0
  for (const [name, bytes, stored] of files) {
    const data = stored ? bytes : zlib.deflateRawSync(bytes),
      head = Buffer.alloc(26)
    head.writeUInt16LE(20, 0)
    head.writeUInt16LE(stored ? 0 : 8, 4)
    head.writeUInt32LE(zlib.crc32(bytes), 10)
    head.writeUInt32LE(data.length, 14)
    head.writeUInt32LE(bytes.length, 18)
    head.writeUInt16LE(name.length, 22)
    const offset = Buffer.alloc(4)
    offset.writeUInt32LE(at)
    parts.push(Buffer.from([80, 75, 3, 4]), head, Buffer.from(name), data)
    directory.push(Buffer.from([80, 75, 1, 2, 20, 0]), head, Buffer.alloc(10), offset, Buffer.from(name))
    at += 30 + name.length + data.length
  }
  const tail = Buffer.alloc(22)
  tail.writeUInt32LE(0x06054b50)
  tail.writeUInt16LE(files.length, 10)
  tail.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, ...directory, tail])
}

const solid = (...rgba) => () => rgba
const fade = (r, g, b) => (x) => [r, g, b, 100 + x]
const flat = (x, y) => (x < 32 ? [40, 60, 200, 255] : y < 24 ? [200, 40, 30, 128] : [0, 0, 0, 0])
// From the bottom up, as the format stores them. </> closes a folder.
const layers = [
  { name: 'Hair Back', box: [2, 2, 60, 40], method: 0, paint: fade(90, 40, 60) },
  { name: '</>', section: 3 },
  { name: 'body', box: [10, 30, 40, 16], paint: solid(60, 90, 160, 255) },
  { name: 'under_body__10Collar', box: [20, 28, 10, 4], paint: solid(120, 0, 20, 255) },
  { name: '首', box: [24, 24, 8, 8], paint: solid(240, 200, 180, 255) },
  { name: 'Body', section: 1, blend: 'pass' },
  { name: '</>', section: 3 },
  { name: 'skin', box: [16, 6, 30, 24], method: 2, paint: solid(250, 200, 180, 255) },
  { name: 'shade', box: [8, 4, 20, 10], method: 3, blend: 'mul ', clip: 1, paint: (x) => [200, 100, 50 + x, 255] },
  { name: 'Face', section: 2, blend: 'pass' },
  { name: 'eye_l', box: [30, 12, 10, 6], paint: solid(255, 255, 255, 255) },
  { name: 'Iris L', box: [32, 10, 6, 10], clip: 1, paint: solid(30, 140, 90, 255), mask: { box: [32, 10, 6, 10], at: (x, y) => (y < 14 ? 0 : 255) } },
  { name: 'blush_L', box: [36, 20, 8, 4], opacity: 128, paint: solid(250, 90, 110, 255) },
  { name: 'mouth', box: [26, 24, 8, 2], hidden: true, paint: solid(0, 0, 0, 255) },
  { name: 'mouth', box: [26, 25, 9, 2], paint: solid(180, 60, 80, 255) },
  { name: 'lash_closed_L', box: [30, 15, 10, 2], hidden: true, paint: solid(20, 10, 10, 255) },
  { name: 'sketch', box: [0, 0, 5, 5], hidden: true, paint: solid(0, 0, 0, 255) },
  { name: 'Hair Front', box: [14, 2, 34, 10], tags: ['lfx2'], paint: solid(130, 60, 80, 255), mask: { box: [14, 2, 20, 10], at: () => 255 } },
]
const file = psd(layers, flat)

async function pixels(bytes) {
  const image = await loadImage(bytes),
    g = createCanvas(image.width, image.height).getContext('2d')
  g.drawImage(image, 0, 0)
  const { data } = g.getImageData(0, 0, image.width, image.height)
  return { w: image.width, h: image.height, at: (x, y) => Array.from(data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)) }
}
const near = (got, want, message) =>
  assert.ok(got[3] === 0 ? want[3] === 0 : want.every((v, i) => Math.abs(v - got[i]) <= 3), message + ': ' + got + ' instead of ' + want)
// The same facts hold for the folder of the kit and for the take in the studio.
function inspect(at) {
  near(at('hair_back', 2, 2), [90, 40, 60, 102], 'Faint paint without compression')
  near(at('hair_back', 61, 41), [90, 40, 60, 161], 'The last sample of a layer')
  near(at('body', 12, 44), [60, 90, 160, 255], 'A part in a folder with its own name')
  near(at('body', 26, 26), [0, 0, 0, 0], 'Paint without a part name must not slip into the body')
  near(at('under_body__10Collar', 21, 29), [120, 0, 20, 255], 'A kit name in a folder')
  near(at('face', 40, 28), [250, 200, 180, 255], 'A folder becomes one part')
  near(at('face', 20, 8), [196, 78, 49, 255], 'Clipped shading multiplies the skin')
  near(at('face', 10, 8), [0, 0, 0, 0], 'Clipped shading ends with the skin')
  near(at('iris_L', 34, 11), [30, 140, 90, 255], 'The iris keeps the paint its mask hides')
  near(at('blush_L', 38, 21), [250, 90, 110, 128], 'Layer opacity')
  near(at('mouth', 34, 26), [180, 60, 80, 255], 'The visible mouth')
  near(at('mouth', 27, 24), [0, 0, 0, 0], 'The hidden mouth stays out')
  near(at('lash_closed_L', 31, 15), [20, 10, 10, 255], 'A closed lid is hidden on purpose')
  near(at('hair_front', 20, 5), [130, 60, 80, 255], 'Inside the layer mask')
  near(at('hair_front', 44, 5), [0, 0, 0, 0], 'Outside the layer mask')
}
const parts = ['blush_L', 'body', 'eye_L', 'face', 'hair_back', 'hair_front', 'iris_L', 'lash_closed_L', 'mouth', 'under_body__10Collar']

export async function checkLayered(kit, folder, open) {
  assert.ok(kit['src/layered.js'] && kit['tools/unpack.mjs'], 'The kit must contain the import')
  assert.equal(JSON.parse(kit['package.json']).scripts.unpack, 'node tools/unpack.mjs')
  const cwd = path.join(folder, 'layered')
  fs.mkdirSync(cwd)
  const save = (name, data) => fs.writeFileSync(path.join(cwd, name), data)
  const tool = path.resolve(import.meta.dirname, '../kit/tools/unpack.mjs')
  const run = (...args) => spawnSync(process.execPath, [tool, ...args], { cwd, encoding: 'utf8' })
  const read = async (dir) => {
    const names = fs.readdirSync(path.join(cwd, dir, 'layers')).map((n) => n.replace('.png', ''))
    const found = new Map()
    for (const name of names) found.set(name, await pixels(fs.readFileSync(path.join(cwd, dir, 'layers', name + '.png'))))
    for (const { w, h } of found.values()) assert.deepEqual([w, h], [W, H], 'Every layer keeps the full canvas')
    return { names: names.sort(), at: (name, x, y) => found.get(name).at(x, y) }
  }
  save('art.psd', file)
  const first = run('art.psd', 'one')
  assert.equal(first.status, 0, first.stderr)
  const one = await read('one')
  assert.deepEqual(one.names, parts)
  inspect(one.at)
  const picture = await pixels(fs.readFileSync(path.join(cwd, 'one/painting.png')))
  near(picture.at(40, 10), [200, 40, 30, 128], 'Soft edges of the finished picture lose their white')
  near(picture.at(5, 5), [40, 60, 200, 255], 'The finished picture')
  assert.ok(fs.existsSync(path.join(cwd, 'one/sheet-1.png')))
  assert.match(first.stdout, /Left out, marked -: 3 painted layers/)
  assert.match(first.stdout, /Used the visible mouth/)
  assert.match(first.stdout, /Not carried over: layer effects/)

  // Paint without a part name can be assigned by its number.
  const number = first.stdout.match(/^ *(\d+) - +首/m)?.[1]
  assert.ok(number, first.stdout)
  save('names.json', JSON.stringify({ face: [+number], body: +number + 2 }))
  const second = run('art.psd', 'two', 'names.json')
  assert.equal(second.status, 0, second.stderr)
  const two = await read('two')
  assert.deepEqual(two.names, ['body', 'face'])
  near(two.at('face', 26, 26), [240, 200, 180, 255], 'An assigned layer')

  // Krita stores the finished picture as it is, and Photoshop can leave it out.
  save('krita.psd', psd(layers, flat, { white: false }))
  assert.equal(run('krita.psd', 'krita').status, 0)
  near((await pixels(fs.readFileSync(path.join(cwd, 'krita/painting.png')))).at(40, 10), [200, 40, 30, 128], 'A picture without white')
  save('none.psd', psd(layers, solid(255, 255, 255, 255), { real: 0 }))
  assert.equal(run('none.psd', 'none').status, 0)
  const made = await pixels(fs.readFileSync(path.join(cwd, 'none/painting.png')))
  near(made.at(20, 13), [196, 78, 49, 255], 'The picture is put together from its layers')
  near(made.at(34, 11), [250, 200, 180, 255], 'In the picture the mask of the iris counts')
  near(made.at(1, 1), [0, 0, 0, 0], 'Hidden layers stay hidden')

  // OpenRaster lists its layers from the top down.
  const png = (color, w, h) => {
    const canvas = createCanvas(w, h),
      g = canvas.getContext('2d')
    g.fillStyle = color
    g.fillRect(0, 0, w, h)
    return canvas.toBuffer('image/png')
  }
  const xml = `<?xml version='1.0' encoding='UTF-8'?><image version="0.0.3" w="${W}" h="${H}"><stack>
    <stack name="Hair Front"><layer name="light &gt; soft &amp; warm" src="data/a.png" x="4" y="2" composite-op="svg:multiply"/>
    <layer name='base' src="data/b.png" x="2" y="2" opacity="1.0"/></stack>
    <layer name="face" src="data/c.png" x="10" y="8" visibility="visible" /></stack></image>`
  const ora = zip([
    ['mimetype', Buffer.from('image/openraster'), true],
    ['stack.xml', Buffer.from(xml)],
    ['data/a.png', png('#808080', 6, 6)],
    ['data/b.png', png('#c86432', 30, 12)],
    ['data/c.png', png('#fac8b4', 20, 30), true],
    ['mergedimage.png', png('#c86432', W, H)],
  ])
  save('art.ora', ora)
  const third = run('art.ora', 'three')
  assert.equal(third.status, 0, third.stderr)
  assert.match(third.stdout, /light > soft & warm/)
  const three = await read('three')
  assert.deepEqual(three.names, ['face', 'hair_front'])
  near(three.at('hair_front', 5, 4), [100, 50, 25, 255], 'A folder of an OpenRaster file')
  near(three.at('hair_front', 20, 4), [200, 100, 50, 255], 'Its lower layer')
  near(three.at('face', 29, 37), [250, 200, 180, 255], 'The offset of a layer')

  const krita = zip([['mimetype', Buffer.from('application/x-krita'), true], ['mergedimage.png', png('#c86432', W, H)]])
  save('art.kra', krita)
  save('cmyk.psd', psd([], flat, { mode: 4 }))
  save('cut.psd', file.subarray(0, 3000))
  save('twice.psd', psd([layers[2], layers[2]], flat))
  save('wrong.json', '{"hat": [1]}')
  save('far.json', '{"face": [99]}')
  for (const [args, message] of [
    [['art.kra', 'no'], /Save it as PSD or OpenRaster/],
    [['cmyk.psd', 'no'], /RGB with 8 bits/],
    [['cut.psd', 'no'], /damaged or incomplete/],
    [['twice.psd', 'no'], /Two visible layers are called body/],
    [['names.json', 'no'], /Choose a PSD/],
    [['art.psd', 'one'], /already exists/],
    [['art.psd', 'no', 'wrong.json'], /Unknown part hat/],
    [['art.psd', 'no', 'far.json'], /no layer 99/],
  ]) {
    const refused = run(...args)
    assert.notEqual(refused.status, 0, args + ' must be refused')
    assert.match(refused.stderr, message)
  }
  assert.ok(!fs.existsSync(path.join(cwd, 'no')), 'A refused file must leave nothing behind')

  // In the studio the finished picture starts a commission.
  const p = await open()
  const project = async () => {
    const [saved] = await Promise.all([p.waitForEvent('download'), p.click('#save')])
    return JSON.parse(fs.readFileSync(await saved.path(), 'utf8')).project
  }
  const png64 = (data) => pixels(Buffer.from(data.split(',')[1], 'base64'))
  await p.setInputFiles('#inputArt', { name: 'Kanade.psd', mimeType: '', buffer: file })
  await p.waitForSelector('#loaded')
  await p.locator('#toast', { hasText: 'copy Kanade.psd into the work folder' }).waitFor()
  const { source } = await project()
  assert.equal(source.name, 'Kanade.png')
  near((await png64(source.data)).at(5, 5), [40, 60, 200, 255], 'The picture in the studio')

  // In the review the file brings its layers along.
  await p.click('#prepare')
  await p.waitForSelector('#modal[open]')
  await p.keyboard.press('Escape')
  await p.setInputFiles('#inputProof', { name: 'Retouched.psd', mimeType: '', buffer: file })
  await p.waitForFunction(() => document.querySelector('#type').textContent === 'Drawing')
  assert.match(await p.innerText('#inventoryInfo'), /11 painted layers/)
  assert.match(await p.innerText('#toast'), /Not carried over: layer effects/)
  const take = (await project()).takes.at(-1),
    found = new Map()
  assert.equal(take.name, 'Retouched.layers.json')
  for (const layer of take.layers) {
    const image = await png64(layer.png)
    assert.deepEqual([image.w, image.h], [layer.w, layer.h])
    found.set(layer.name, { ...layer, image })
  }
  const names = [...found.keys()].map((n) => n.replace('.png', '')).sort()
  assert.deepEqual(names, [...parts, 'layer_' + number].sort())
  inspect((name, x, y) => {
    const { x: left, y: top, w, h, image } = found.get(name + '.png')
    return x < left || y < top || x >= left + w || y >= top + h ? [0, 0, 0, 0] : image.at(x - left, y - top)
  })
  await p.setInputFiles('#inputProof', { name: 'Stack.ora', mimeType: '', buffer: ora })
  await p.waitForFunction(() => document.querySelector('#sceneTitle').textContent === 'Stack.layers.json')
  assert.match(await p.innerText('#inventoryInfo'), /2 painted layers/)
  await p.setInputFiles('#inputProof', { name: 'Flat.kra', mimeType: '', buffer: krita })
  await p.waitForFunction(() => document.querySelector('#sceneTitle').textContent === 'Flat.png')
  await p.setInputFiles('#inputProof', { name: 'Cut.psd', mimeType: '', buffer: file.subarray(0, 3000) })
  await p.locator('#toast', { hasText: 'damaged or incomplete' }).waitFor()
  assert.equal(await p.innerText('#sceneTitle'), 'Flat.png')
  await p.close()
  console.log('PASS · PSD and OpenRaster files give the kit and the studio the same named parts, with masks, folders and shading')
}
