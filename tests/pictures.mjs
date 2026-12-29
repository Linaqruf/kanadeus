// Start from other picture formats. The kit always receives a PNG with the same picture.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createCanvas, loadImage } from '@napi-rs/canvas'

const width = 96,
  height = 64
const corners = [[12, 12, [220, 40, 40]], [84, 12, [40, 170, 60]], [12, 52, [40, 70, 220]], [84, 52, [240, 200, 40]]]
function draw(clear) {
  const canvas = createCanvas(width, height),
    g = canvas.getContext('2d')
  if (!clear) {
    g.fillStyle = '#ffffff'
    g.fillRect(0, 0, width, height)
  }
  for (const [x, y, rgb] of corners) {
    g.fillStyle = `rgb(${rgb})`
    g.fillRect(x < 48 ? 0 : 60, y < 32 ? 0 : 40, 36, 24)
  }
  return canvas
}
// A camera stores a turned photo as it is and notes the rotation beside it.
function turned(jpeg) {
  const tiff = Buffer.from('49492a00080000000100120103000100000006000000' + '00000000', 'hex')
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff])
  const size = Buffer.alloc(2)
  size.writeUInt16BE(body.length + 2)
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([255, 225]), size, body, jpeg.subarray(2)])
}
const png = (data) => Buffer.from(data.split(',')[1], 'base64')
async function samples(bytes) {
  assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a', 'The kit reads PNG only')
  const image = await loadImage(bytes),
    g = createCanvas(image.width, image.height).getContext('2d')
  g.drawImage(image, 0, 0)
  return { size: [image.width, image.height], at: (x, y) => Array.from(g.getImageData(x, y, 1, 1).data) }
}
const near = (a, b, message) => assert.ok(b.every((v, i) => Math.abs(v - a[i]) < 12), message + ' ' + a)

export async function checkPictures(open) {
  const flat = draw(false),
    clear = draw(true),
    jpeg = await flat.encode('jpeg', 95)
  // The project file shows what the studio keeps and passes on.
  const start = async (name, buffer) => {
    const p = await open()
    await p.setInputFiles('#inputArt', { name, mimeType: '', buffer })
    await p.locator('#loaded:visible, #toast:visible').first().waitFor()
    if (!(await p.isVisible('#loaded'))) {
      const said = await p.innerText('#toast')
      await p.close()
      return { said }
    }
    const [file] = await Promise.all([p.waitForEvent('download'), p.click('#save')])
    const { source } = JSON.parse(fs.readFileSync(await file.path(), 'utf8')).project
    return { p, source, art: await samples(png(source.data)) }
  }
  for (const [name, buffer, transparent] of [
    ['Kanade.jpg', jpeg],
    ['Kanade.jfif', jpeg],
    ['Kanade.webp', await clear.encode('webp', 100), true],
    ['Kanade.avif', await flat.encode('avif', { quality: 95 })],
    // A picture saved from a page often has the wrong extension.
    ['Kanade.png', await clear.encode('webp', 100), true],
  ]) {
    const { p, source, art, said } = await start(name, buffer)
    assert.ok(source, name + ' was refused: ' + said)
    assert.equal(source.name, 'Kanade.png')
    assert.deepEqual([source.width, source.height, ...art.size], [width, height, width, height])
    for (const [x, y, rgb] of corners) near(art.at(x, y), [...rgb, 255], name + ' changed a color')
    assert.equal(art.at(48, 32)[3], transparent ? 0 : 255, name + ' changed its transparency')
    await p.close()
  }
  const photo = await start('Sketch.JPG', turned(jpeg))
  assert.deepEqual(photo.art.size, [height, width], 'A turned photo must stand upright')
  near(photo.art.at(52, 12), [...corners[0][2], 255], 'The first corner belongs at the top right')

  // A finished PNG is never rewritten.
  const original = clear.toBuffer('image/png')
  const kept = await start('Kanade.webp', original)
  assert.ok(png(kept.source.data).equals(original), 'A PNG must reach the kit unchanged')
  assert.equal(kept.source.name, 'Kanade.png')

  // The review takes the same formats for a flat painting.
  const { p } = kept
  await p.click('#prepare')
  await p.waitForSelector('#modal[open]')
  await p.keyboard.press('Escape')
  await p.setInputFiles('#inputProof', { name: 'Painting.jpeg', mimeType: 'image/jpeg', buffer: jpeg })
  await p.waitForFunction(() => document.querySelector('#type').textContent === 'Drawing')
  assert.equal(await p.innerText('#sceneTitle'), 'Painting.png')
  // .jfif is JPEG under another name, and the picker has to offer it.
  assert.match(await p.getAttribute('#inputProof', 'accept'), /\.jfif\b/)
  await p.setInputFiles('#inputProof', { name: 'Again.jfif', mimeType: '', buffer: jpeg })
  await p.waitForFunction(() => document.querySelector('#sceneTitle').textContent === 'Again.png')
  await p.close()

  assert.match((await start('Kanade.tiff', Buffer.from('49492a0008000000', 'hex'))).said, /Cannot open Kanade\.tiff.*PNG, JPEG or WebP/)
  assert.match((await start('Wide.jpg', await createCanvas(4097, 8).encode('jpeg'))).said, /up to 4096 pixels/)
  console.log('PASS · JPEG, WebP and AVIF open as the same picture in PNG, and a PNG stays untouched')
}
