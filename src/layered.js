// Open Photoshop, OpenRaster and Krita files as a picture or as a layered painting.
import { openLayered, collect, flatten, shown, baseOf } from '../kit/src/layered.js'

export const isLayered = (name) => /\.(psd|ora|kra)$/i.test(name)
const canvasOf = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h })
async function readPng(bytes) {
  const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' })),
    { width, height } = image,
    ctx = canvasOf(width, height).getContext('2d')
  ctx.drawImage(image, 0, 0)
  return { width, height, data: ctx.getImageData(0, 0, width, height).data }
}
function toPng({ w, h, data }) {
  const canvas = canvasOf(w, h)
  canvas.getContext('2d').putImageData(new ImageData(data, w, h), 0, 0)
  return canvas.toDataURL('image/png')
}
export async function openFile(file) {
  const page = await openLayered(new Uint8Array(await file.arrayBuffer()), readPng)
  if (page.width > 4096 || page.height > 4096) throw Error('Use a picture up to 4096 pixels per side.')
  return page
}
export const picture = async (page) => toPng({ w: page.width, h: page.height, data: await flatten(page) })
// Parts keep the names the kit uses. Everything else stays visible under its own name.
export async function painting(page) {
  const { parts, rest, notes, used } = await collect(page),
    layers = parts.map((part) => ({ ...part }))
  for (const row of rest) {
    const { number, node, parents } = row
    if (node.hidden || parents.some((n) => n.hidden)) continue
    // Shading clipped to a layer is drawn with that layer.
    const base = baseOf(page, row)
    if (base && rest.some((r) => r.node === base)) continue
    const image = await shown(page, row, { used })
    const plain = node.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60)
    if (image) layers.push({ name: ['layer', number, plain].filter(Boolean).join('_'), ...image })
  }
  // The same order as the kit's folder of layers, so a later take of the same file lines up.
  layers.sort((a, b) => (a.name + '.png' < b.name + '.png' ? -1 : 1))
  return { notes, layers: layers.map(({ name, x, y, w, h, data }) => ({ name: name + '.png', x, y, w, h, png: toPng({ w, h, data }) })) }
}
