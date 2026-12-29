// Enlarge a drawing with fine marks. All of them must survive, without halos or invented lines.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import z from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { createCanvas, loadImage } from '@napi-rs/canvas'

const size = 96
const skin = [255, 222, 196]
const freckles = Array.from({ length: 12 }, (_, i) => [20 + (i % 6) * 9, 60 + (i > 5 ? 8 : 0) + (i % 2) * 3])
function draw(scale, plain) {
  const canvas = createCanvas(size * scale, size * scale),
    g = canvas.getContext('2d')
  g.scale(scale, scale)
  // A round face with transparent surroundings, a frame, thin strands and pale freckles.
  g.fillStyle = `rgb(${skin})`
  g.beginPath()
  g.arc(48, 48, 44, 0, 7)
  g.fill()
  if (plain) return canvas
  g.strokeStyle = '#201818'
  g.lineWidth = 1.4
  g.beginPath()
  g.arc(36, 36, 13, 0, 7)
  g.stroke()
  g.lineWidth = 0.8
  for (let i = 0; i < 4; i++) {
    g.beginPath()
    g.moveTo(58 + i * 5, 20)
    g.lineTo(64 + i * 5, 50)
    g.stroke()
  }
  g.fillStyle = '#e9b594'
  for (const [x, y] of freckles) g.fillRect(x, y, 1, 1)
  return canvas
}
const pixels = (image) => {
  const g = createCanvas(image.width, image.height).getContext('2d')
  g.drawImage(image, 0, 0)
  return g.getImageData(0, 0, image.width, image.height).data
}
// A small matrix profile with the primaries of Adobe RGB, so the picture changes when the profile is applied.
function profile() {
  const xyz = (x, y, zz) => {
      const b = Buffer.alloc(20)
      b.write('XYZ ')
      ;[x, y, zz].forEach((v, i) => b.writeInt32BE(Math.round(v * 65536), 8 + i * 4))
      return b
    },
    curve = Buffer.alloc(16)
  curve.write('curv')
  curve.writeUInt32BE(1, 8)
  curve.writeUInt16BE(Math.round(2.19921875 * 256), 12)
  const tags = [
    ['rXYZ', xyz(0.6097, 0.3111, 0.0195)],
    ['gXYZ', xyz(0.2053, 0.6257, 0.0609)],
    ['bXYZ', xyz(0.1492, 0.0632, 0.7446)],
    ['wtpt', xyz(0.9642, 1, 0.8249)],
    ['rTRC', curve],
    ['gTRC', curve],
    ['bTRC', curve],
  ]
  let at = 132 + tags.length * 12
  const table = Buffer.alloc(4 + tags.length * 12),
    body = []
  table.writeUInt32BE(tags.length)
  tags.forEach(([name, data], i) => {
    table.write(name, 4 + i * 12)
    table.writeUInt32BE(at, 8 + i * 12)
    table.writeUInt32BE(data.length, 12 + i * 12)
    body.push(data)
    at += data.length
  })
  const head = Buffer.alloc(128)
  head.writeUInt32BE(at)
  head.writeUInt32BE(0x02100000, 8)
  head.write('mntrRGB XYZ ', 12, 'ascii')
  head.write('acsp', 36)
  head.writeInt32BE(Math.round(0.9642 * 65536), 68)
  head.writeInt32BE(65536, 72)
  head.writeInt32BE(Math.round(0.8249 * 65536), 76)
  return Buffer.concat([head, table, ...body])
}
// Put a chunk behind the header, where the specification wants the color chunks. The canvas writes its own sRGB
// marks, which a picture with a profile does not have.
function withChunk(png, type, data) {
  const kept = []
  for (let i = 33; i < png.length; i += 12 + png.readUInt32BE(i))
    if (!['sRGB', 'sBIT'].includes(png.toString('ascii', i + 4, i + 8))) kept.push(png.subarray(i, i + 12 + png.readUInt32BE(i)))
  png = Buffer.concat([png.subarray(0, 33), ...kept])
  const chunk = Buffer.alloc(data.length + 12)
  chunk.writeUInt32BE(data.length)
  chunk.write(type, 4)
  data.copy(chunk, 8)
  chunk.writeUInt32BE(z.crc32(chunk.subarray(4, -4)), chunk.length - 4)
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)])
}
const chunks = (b) => {
  const list = []
  for (let i = 8; i < b.length; i += 12 + b.readUInt32BE(i)) list.push(b.toString('ascii', i + 4, i + 8))
  return list
}
export async function checkEnlarge(kit, folder) {
  assert.ok(kit['tools/enlarge.mjs'], 'The kit must contain the enlarge tool')
  assert.equal(JSON.parse(kit['package.json']).scripts.enlarge, 'node tools/enlarge.mjs')
  const cwd = path.join(folder, 'enlarge')
  fs.mkdirSync(cwd)
  const save = (name, canvas) => fs.writeFileSync(path.join(cwd, name), canvas.toBuffer('image/png'))
  save('small.png', draw(1))
  // Another program that keeps the frame and erases everything pale.
  const smooth = draw(4)
  smooth.getContext('2d').fillStyle = `rgb(${skin})`
  smooth.getContext('2d').fillRect(16, 57, 60, 18)
  save('smooth.png', smooth)
  save('tiny.png', draw(1))
  const other = createCanvas(size * 2, size * 2)
  other.getContext('2d').fillRect(0, 0, size * 2, size * 2)
  save('other.png', other)
  const tool = path.resolve(import.meta.dirname, '../kit/tools/enlarge.mjs')
  const run = (...args) => spawnSync(process.execPath, [tool, ...args], { cwd, encoding: 'utf8' })
  const load = async (name) => pixels(await loadImage(fs.readFileSync(path.join(cwd, name))))

  const source = await load('small.png'),
    S = size * 2
  const inspect = async (name, room) => {
    const big = await load(name)
    assert.equal(big.length, source.length * 4)
    const at = (x, y, c) => big[(y * S + x) * 4 + c]
    let worst = 0
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++)
        for (let c = 0; c < 4; c++) {
          // Compare premultiplied, color below alpha 0 is not visible.
          const value = (X, Y) => (c < 3 ? (at(X, Y, c) * at(X, Y, 3)) / 255 : at(X, Y, 3)),
            i = (y * size + x) * 4,
            want = c < 3 ? (source[i + c] * source[i + 3]) / 255 : source[i + 3]
          const half = (value(2 * x, 2 * y) + value(2 * x + 1, 2 * y) + value(2 * x, 2 * y + 1) + value(2 * x + 1, 2 * y + 1)) / 4
          worst = Math.max(worst, Math.abs(half - want))
          let low = 255,
            high = 0
          for (let v = Math.max(0, y - 1); v <= Math.min(size - 1, y + 1); v++)
            for (let u = Math.max(0, x - 1); u <= Math.min(size - 1, x + 1); u++) {
              const j = (v * size + u) * 4,
                near = c < 3 ? (source[j + c] * source[j + 3]) / 255 : source[j + 3]
              low = Math.min(low, near)
              high = Math.max(high, near)
            }
          const slack = (high - low) * room + 2
          for (const [X, Y] of [[2 * x, 2 * y], [2 * x + 1, 2 * y], [2 * x, 2 * y + 1], [2 * x + 1, 2 * y + 1]])
            assert.ok(value(X, Y) >= low - slack && value(X, Y) <= high + slack, `A halo appeared at ${X},${Y}`)
        }
    assert.ok(worst <= 6, 'Reduced to half, the picture must show the source again. Largest difference ' + worst)
    for (const [x, y] of freckles) {
      const depth = skin[2] - (at(2 * x, 2 * y, 2) + at(2 * x + 1, 2 * y, 2) + at(2 * x, 2 * y + 1, 2) + at(2 * x + 1, 2 * y + 1, 2)) / 4
      assert.ok(depth > 0.85 * (skin[2] - 148), `The freckle at ${x},${y} faded to ${depth}`)
    }
    // The soft rim keeps the color of the skin instead of mixing in the empty surroundings.
    for (let i = 0; i < big.length; i += 4)
      if (big[i + 3] > 40 && big[i + 3] < 200) assert.ok(big[i] > 245, 'A dark fringe appeared on the rim')
  }
  const plain = run('small.png', 'plain.png')
  assert.equal(plain.status, 0, plain.stderr)
  assert.match(plain.stdout, /192 × 192\. Reduced to half it differs from the source by 0\.\d\d of 255/)
  await inspect('plain.png', 0)

  const helped = run('small.png', 'helped.png', 'smooth.png')
  assert.equal(helped.status, 0, helped.stderr)
  assert.match(helped.stdout, /smooth\.png changed \d+\.\d % of the source samples, most by \d+ of 255 near \d+,\d+\. Corrected\./)
  await inspect('helped.png', 0.15)

  // A soft rim between two colors: opaque output samples keep a straight color between the visible source samples
  // around them. Bounding premultiplied color and alpha apart let it fall to 150 beside sources of 192 and more.
  const rim = createCanvas(64, 64),
    rg = rim.getContext('2d')
  rg.fillStyle = '#fff0e8'
  rg.beginPath()
  rg.arc(32, 32, 24, 0, 7)
  rg.fill()
  rg.strokeStyle = '#c0c8ff'
  rg.lineWidth = 1.5
  rg.beginPath()
  rg.arc(32, 32, 23.5, 0, 7)
  rg.stroke()
  save('rim.png', rim)
  const edge = run('rim.png', 'rim-out.png')
  assert.equal(edge.status, 0, edge.stderr)
  const rimSource = await load('rim.png'),
    rimBig = await load('rim-out.png')
  let soft = 0
  for (let y = 0; y < 128; y++)
    for (let x = 0; x < 128; x++) {
      const i = (y * 128 + x) * 4
      if (rimBig[i + 3] < 250) continue
      for (let c = 0; c < 3; c++) {
        let low = 255,
          high = 0
        for (let v = Math.max(0, (y >> 1) - 1); v <= Math.min(63, (y >> 1) + 1); v++)
          for (let u = Math.max(0, (x >> 1) - 1); u <= Math.min(63, (x >> 1) + 1); u++) {
            const j = (v * 64 + u) * 4
            if (rimSource[j + 3] < 8) continue
            low = Math.min(low, rimSource[j + c])
            high = Math.max(high, rimSource[j + c])
          }
        if (rimBig[i + c] < low - 2 || rimBig[i + c] > high + 2) soft++
      }
    }
  assert.equal(soft, 0, `${soft} opaque samples at a soft edge are darker or brighter than the source around them`)

  // A picture with a color profile: the enlargement must look like the source, and it carries no profile because the
  // cutout tools read raw samples and write none.
  const gamma = Buffer.alloc(4)
  gamma.writeUInt32BE(100000)
  const saturated = [228, 90, 56],
    solid = (scale) => {
      const canvas = createCanvas(size * scale, size * scale),
        g = canvas.getContext('2d')
      g.fillStyle = `rgb(${saturated})`
      g.beginPath()
      g.arc(48 * scale, 48 * scale, 40 * scale, 0, 7)
      g.fill()
      return canvas
    }
  const iccp = Buffer.concat([Buffer.from('test\0\0'), z.deflateSync(profile())])
    save('solid.png', solid(1))
  save('solid-big.png', solid(4))
  const untagged = run('solid.png', 'solid-out.png', 'solid-big.png')
  assert.equal(untagged.status, 0, untagged.stderr)
  for (const [kind, type, data] of [['iCCP', 'iCCP', iccp], ['gAMA', 'gAMA', gamma]]) {
    const tag = (name, canvas) => fs.writeFileSync(path.join(cwd, name), withChunk(canvas.toBuffer('image/png'), type, data))
    tag(`${kind}.png`, solid(1))
    tag(`${kind}-big.png`, solid(4))
    const seen = await load(`${kind}.png`),
      i = (48 * size + 48) * 4
    assert.ok(Math.abs(seen[i] - saturated[0]) + Math.abs(seen[i + 2] - saturated[2]) > 20, `The ${kind} must change the colors, or the check proves nothing`)
    const tagged = run(`${kind}.png`, `${kind}-out.png`)
    assert.equal(tagged.status, 0, tagged.stderr)
    assert.match(tagged.stdout, /color profile\. Converted to sRGB/)
    assert.deepEqual(chunks(fs.readFileSync(path.join(cwd, `${kind}-out.png`))), ['IHDR', 'IDAT', 'IEND'])
    const big = await load(`${kind}-out.png`),
      j = (96 * S + 96) * 4
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(big[j + c] - seen[i + c]) <= 2, `${kind}: channel ${c} is ${big[j + c]}, the source shows ${seen[i + c]}`)
    // The other enlargement is read in the same space, so a profile on both is not a mismatch.
    const both = run(`${kind}.png`, `${kind}-both.png`, `${kind}-big.png`)
    assert.equal(both.status, 0, both.stderr)
    // Only the antialiased rim differs between the two sizes, as it does without a profile.
    const share = (r) => Number(r.stdout.match(/changed (\d+\.\d) %/)?.[1])
    assert.ok(share(both) <= share(untagged), `${kind}: the other enlargement changed ${share(both)} % of the samples, ${share(untagged)} % without a profile`)
  }
  // Without a profile nothing is converted and no message appears.
  assert.doesNotMatch(plain.stdout, /profile/)

  for (const [args, message] of [
    [['small.png', 'plain.png'], /already exists/],
    [['small.png', 'no.png', 'tiny.png'], /at least 192 × 192/],
    [['small.png', 'no.png', 'other.png'], /does not match the source/],
    [['small.png'], /npm run enlarge/],
  ]) {
    const refused = run(...args)
    assert.notEqual(refused.status, 0)
    assert.match(refused.stderr, message)
  }
  assert.ok(!fs.existsSync(path.join(cwd, 'no.png')))
  console.log('PASS · an enlarged picture keeps every fine mark and gets no halo, also after another program erased some')
}
