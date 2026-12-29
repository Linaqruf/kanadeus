// Turn a layered PSD or OpenRaster file into registered layer PNGs.
import fs from 'node:fs'
import path from 'node:path'
import { createCanvas, ImageData, loadImage } from '@napi-rs/canvas'
import { checkSize, pngSize } from '../src/rig.js'
import { openLayered, outline, collect, flatten, single } from '../src/layered.js'
import { decode, encode } from './pixels.mjs'
import { started } from './entry.mjs'

async function readPng(bytes) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length),
    [width, height] = pngSize(new DataView(b.buffer, b.byteOffset, b.length), 1)
  try {
    const px = decode(b, width, height)
    return { width, height, data: new Uint8ClampedArray(px.buffer, px.byteOffset, px.byteLength) }
  } catch {
    // Palettes and 16-bit samples need the full decoder.
    const g = createCanvas(width, height).getContext('2d')
    g.drawImage(await loadImage(b), 0, 0)
    return { width, height, data: g.getImageData(0, 0, width, height).data }
  }
}
const words = (data) => new Uint32Array(data.buffer, data.byteOffset, data.length / 4)
// Every layer with its number, to tell what an unnamed one shows.
async function sheets(page, painting, rows, owner) {
  const shown = rows.filter((r) => r.node.pixels),
    size = 200,
    out = [],
    whole = createCanvas(page.width, page.height)
  whole.getContext('2d').putImageData(new ImageData(painting, page.width, page.height), 0, 0)
  for (let first = 0; first < shown.length; first += 40) {
    const some = shown.slice(first, first + 40),
      canvas = createCanvas(8 * size, Math.ceil(some.length / 8) * (size + 24)),
      g = canvas.getContext('2d')
    g.fillStyle = '#7b8794'
    g.fillRect(0, 0, canvas.width, canvas.height)
    g.font = '14px sans-serif'
    for (const [i, { number, node }] of some.entries()) {
      const x = (i % 8) * size,
        y = Math.floor(i / 8) * (size + 24),
        image = await single(page, node)
      g.fillStyle = owner.has(number) ? '#a8f0c0' : '#ffffff'
      g.fillText((number + ' ' + node.name).slice(0, 25), x + 4, y + 16)
      if (!image) continue
      // Go close to small layers, with the finished picture faint behind them.
      const crop = createCanvas(image.w, image.h),
        view = Math.max(image.w, image.h, Math.max(page.width, page.height) / 8) * 1.3,
        scale = (size - 8) / view,
        left = image.x + image.w / 2 - view / 2,
        top = image.y + image.h / 2 - view / 2
      crop.getContext('2d').putImageData(new ImageData(image.data, image.w, image.h), 0, 0)
      g.save()
      g.beginPath()
      g.rect(x + 4, y + 22, size - 8, size - 8)
      g.clip()
      g.translate(x + 4 - left * scale, y + 22 - top * scale)
      g.scale(scale, scale)
      g.globalAlpha = 0.25
      g.drawImage(whole, 0, 0)
      g.globalAlpha = 1
      g.drawImage(crop, image.x, image.y)
      g.restore()
    }
    out.push(canvas.toBuffer('image/png'))
  }
  return out
}
export async function unpack(file, out, names) {
  const page = await openLayered(new Uint8Array(fs.readFileSync(file)), readPng)
  if (!page.tree) throw Error('A Krita file keeps its layers in a private format. Save it as PSD or OpenRaster (.ora).')
  const { width, height } = page
  checkSize(width, height)
  const rows = outline(page)
  if (!rows.length) throw Error('This file has no layers. Save it again with its layers.')
  const { parts, notes, rest } = await collect(page, names)
  const full = ({ x, y, w, h, data }) => {
    const px = new Uint32Array(width * height),
      from = words(data)
    for (let v = 0; v < h; v++) px.set(from.subarray(v * w, (v + 1) * w), (y + v) * width + x)
    return encode(width, height, px)
  }
  fs.mkdirSync(path.join(out, 'layers'), { recursive: true })
  for (const part of parts) fs.writeFileSync(path.join(out, 'layers', part.name + '.png'), full(part))
  const painting = await flatten(page)
  fs.writeFileSync(path.join(out, 'painting.png'), encode(width, height, words(painting)))
  const left = new Set(rest.map((r) => r.number)),
    owner = new Set(rows.filter((r) => r.node.pixels && !left.has(r.number)).map((r) => r.number))
  for (const [i, sheet] of (await sheets(page, painting, rows, owner)).entries())
    fs.writeFileSync(path.join(out, 'sheet-' + (i + 1) + '.png'), sheet)
  return { width, height, rows, owner, parts, notes, rest }
}

if (started(import.meta.url)) {
  const [file, out, list, more] = process.argv.slice(2)
  if (!out || more) throw Error('Use npm run unpack -- art.psd unpacked-01 [names.json]')
  if (fs.existsSync(out)) throw Error('Choose a new folder. ' + out + ' already exists.')
  const names = list && JSON.parse(fs.readFileSync(list, 'utf8'))
  const { width, height, rows, owner, parts, notes, rest } = await unpack(file, out, names)
  for (const { number, node, parents } of rows)
    console.log(
      String(number).padStart(4),
      node.pixels ? (owner.has(number) ? '+' : '-') : ' ',
      '  '.repeat(parents.length) + node.name + (node.children ? '/' : ''),
      node.hidden ? '(hidden)' : ''
    )
  console.log(`Saved ${parts.length} parts in ${path.join(out, 'layers')} · ${width} × ${height}: ${parts.map((p) => p.name).join(' ')}`)
  for (const note of new Set(notes)) console.log('Check: ' + note)
  if (rest.length)
    console.log(
      `Left out, marked -: ${rest.length} painted ${rest.length === 1 ? 'layer that belongs' : 'layers that belong'} to no part. Look at ${path.join(out, 'sheet-1.png')}. ` +
        'Assign them by number in a names.json such as {"hair_front": [3, 4]} and unpack into a new folder.'
    )
}
