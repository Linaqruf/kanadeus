// Read the layers of a PSD or OpenRaster file. The studio and the kit share this code,
// so it works on plain bytes. The caller supplies readPng(bytes) => { width, height, data }.
import { ROLE_TABLE } from '@ikijs/editor'

const text = new TextDecoder('latin1'),
  wide = new TextDecoder('utf-16be'),
  utf8 = new TextDecoder()
const check = (ok, message) => {
  if (!ok) throw Error(message)
}
const damaged = 'This file is damaged or incomplete. Save it again and retry.'
async function inflate(bytes, format, size) {
  const out = new Uint8Array(size)
  let at = 0
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format))
    for await (const part of stream) {
      if (at + part.length > size) throw Error(damaged)
      out.set(part, at)
      at += part.length
    }
  } catch {
    // Some programs leave padding behind the data.
  }
  check(at === size, damaged)
  return out
}

// ---- Part names ----
const roles = new Map(
  [
    ...ROLE_TABLE.map((r) => r.role),
    ...['leg', 'shoe', 'lash_closed', 'lash_smile'].flatMap((name) => [name + '_L', name + '_R']),
  ].map((role) => [role.toLowerCase(), role])
)
for (const side of ['L', 'R']) {
  roles.set('eyebrow_' + side.toLowerCase(), 'brow_' + side)
  roles.set('eye_white_' + side.toLowerCase(), 'eye_' + side)
}
// The kit's own name for a layer called "Hair Front", "eye_l" or "piece_face__Mole".
export function partName(name) {
  const plain = name.trim().replace(/\.png$/i, '')
  const extra = /^(detail|swing|piece|under)_(face|body|hair_front|hair_back|hair_side_[LR])__[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/
  return extra.test(plain) ? plain : (roles.get(plain.toLowerCase().replace(/[\s-]+/g, '_')) ?? null)
}
// The rig clips these itself. Keep the paint a mask hides, a glance uncovers it.
const clipped = /^(iris|pupil|highlight)_[LR]$|^mouth_(teeth|tongue)$/

// ---- Photoshop ----
const psdBlend = {
  'norm': 'normal', 'pass': 'pass', 'mul ': 'multiply', 'scrn': 'screen', 'over': 'overlay', 'dark': 'darken',
  'lite': 'lighten', 'div ': 'color-dodge', 'idiv': 'color-burn', 'hLit': 'hard-light', 'sLit': 'soft-light',
  'diff': 'difference', 'lddg': 'plus', 'lbrn': 'linear-burn',
}
const adjustments = /^(brit|levl|curv|expA|vibA|hue |hue2|blnc|blwh|phfl|mixr|clrL|nvrt|post|thrs|grdm|selc)$/
const effects = /^(lfx2|lrFX|lmfx)$/
function openPsd(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const u16 = (at) => view.getUint16(at),
    u32 = (at) => view.getUint32(at),
    key = (at) => text.decode(bytes.subarray(at, at + 4))
  check(u16(4) === 1, 'Large document files (PSB) are not supported. Save the picture as PSD.')
  const count = u16(12),
    height = u32(14),
    width = u32(18)
  check(u16(22) === 8 && u16(24) === 3, 'Save the file as RGB with 8 bits per channel. This one uses another color mode.')
  const notes = []
  let at = 26
  at += 4 + u32(at)
  const resources = at + 4 + u32(at)
  // Photoshop can leave the finished picture out and store white instead.
  let merged = true
  for (at += 4; at + 12 <= resources; ) {
    const id = u16(at + 4),
      data = at + 6 + ((bytes[at + 6] + 2) & ~1),
      size = u32(data)
    if (id === 1057) merged = bytes[data + 8] === 1
    if (id === 1039) {
      const profile = text.decode(bytes.subarray(data + 4, data + 4 + size)).replaceAll('\0', '')
      if (!profile.includes('sRGB'))
        notes.push('The file has its own color profile. Convert it to sRGB in your drawing program, or colors can shift.')
    }
    at = data + 4 + ((size + 1) & ~1)
  }
  at = resources
  const end = at + 4 + u32(at)
  check(end <= bytes.length, damaged)
  const picture = end
  let transparent = false
  const root = []
  if (end > at + 4 && u32(at + 4)) {
    const signed = view.getInt16(at + 8)
    transparent = signed < 0
    at += 10
    const records = []
    for (let i = 0; i < Math.abs(signed); i++) {
      const [y, x, bottom, right] = [0, 4, 8, 12].map((o) => view.getInt32(at + o))
      const channels = Array.from({ length: u16(at + 16) }, (_, c) => ({
        id: view.getInt16(at + 18 + c * 6),
        size: u32(at + 20 + c * 6),
      }))
      at += 18 + channels.length * 6
      check(key(at) === '8BIM', damaged)
      const flags = bytes[at + 10],
        blend = key(at + 4)
      const node = {
        x, y, w: right - x, h: bottom - y,
        opacity: bytes[at + 8] / 255,
        clip: bytes[at + 9] === 1,
        hidden: !!(flags & 2),
        blend: psdBlend[blend] ?? 'normal',
        ignored: psdBlend[blend] ? [] : ['blend mode'],
      }
      const next = at + 16 + u32(at + 12)
      at += 16
      const maskSize = u32(at)
      if (maskSize && !(bytes[at + 21] & 2)) {
        const [top, left, low, far] = [4, 8, 12, 16].map((o) => view.getInt32(at + o))
        node.mask = { x: left, y: top, w: far - left, h: low - top, outside: bytes[at + 20] }
      }
      at += 4 + maskSize
      at += 4 + u32(at)
      const short = bytes[at]
      node.name = text.decode(bytes.subarray(at + 1, at + 1 + short))
      at += (short + 4) & ~3
      let section = 0,
        group = ''
      while (at + 12 <= next) {
        const tag = key(at + 4),
          size = u32(at + 8)
        if (tag === 'luni') node.name = wide.decode(bytes.subarray(at + 16, at + 16 + u32(at + 12) * 2)).replace(/\0+$/, '')
        else if (tag === 'lsct' || tag === 'lsdk') {
          section = u32(at + 12)
          // Only a block of 12 bytes or more carries the folder's own blend mode.
          group = size >= 12 ? key(at + 20) : ''
        } else if (tag === 'iOpa' && size >= 1) node.opacity *= bytes[at + 12] / 255
        else if (adjustments.test(tag)) node.ignored.push('adjustment')
        else if (effects.test(tag)) node.ignored.push('layer effects')
        else if (/^(SoCo|GdFl|PtFl)$/.test(tag) && !(node.w && node.h)) node.ignored.push('fill layer')
        at += 12 + ((size + 1) & ~1)
      }
      at = next
      records.push({ node, channels, section, group })
    }
    // Channel data follows in the same order.
    for (const { node, channels } of records) {
      const data = new Map()
      for (const { id, size } of channels) {
        check(at + size <= end, damaged)
        data.set(id, bytes.subarray(at, at + size))
        at += size
      }
      const { w, h, mask } = node
      if (mask && data.has(-2)) mask.data = () => channel(data.get(-2), mask.w, mask.h)
      else delete node.mask
      if (w > 0 && h > 0 && data.has(0))
        node.pixels = async () => {
          const out = new Uint8ClampedArray(w * h * 4).fill(255)
          for (const [k, id] of [0, 1, 2, -1].entries())
            if (data.has(id)) (await channel(data.get(id), w, h)).forEach((v, i) => (out[i * 4 + k] = v))
          return out
        }
    }
    // Layers are stored from the bottom up. A folder ends below its content.
    const open = [root]
    for (const { node, section, group } of records) {
      if (section === 3) open.push([])
      else if (section === 1 || section === 2) {
        check(open.length > 1, damaged)
        // The folder's mode is the one stored with its section, whatever the layer record says.
        if (psdBlend[group]) Object.assign(node, { blend: psdBlend[group], ignored: node.ignored.filter((n) => n !== 'blend mode') })
        node.children = open.pop()
        delete node.pixels
        open.at(-1).push(node)
      } else open.at(-1).push(node)
    }
    check(open.length === 1, damaged)
  }
  const flat = async () => {
    if (!merged || picture + 2 > bytes.length) return null
    const method = u16(picture),
      out = new Uint8ClampedArray(width * height * 4).fill(255),
      planes = Math.min(count, transparent && count > 3 ? 4 : 3)
    check(method < 2, damaged)
    let start = picture + 2 + (method ? count * height * 2 : 0)
    for (let k = 0; k < planes; k++) {
      const plane = method
        ? unpackRows(bytes, start, picture + 2 + k * height * 2, width, height)
        : { data: bytes.subarray(start, start + width * height), end: start + width * height }
      check(plane.data.length === width * height, damaged)
      plane.data.forEach((v, i) => (out[i * 4 + k] = v))
      start = plane.end
    }
    // Photoshop stores the flat picture over white, so take that out of soft edges again.
    // Krita doesn't. There, some samples are darker than any color over white can be.
    let white = planes === 4
    for (let i = 0; white && i < out.length; i += 4)
      white = Math.min(out[i], out[i + 1], out[i + 2]) >= 253 - out[i + 3]
    if (white)
      for (let i = 0; i < out.length; i += 4) {
        const a = out[i + 3]
        if (a && a < 255) for (let k = 0; k < 3; k++) out[i + k] = ((out[i + k] - 255 + a) * 255) / a
      }
    return out
  }
  return { width, height, tree: root, flat, notes }
}
function unpackRows(bytes, start, counts, w, h) {
  const out = new Uint8Array(w * h)
  let at = start
  for (let y = 0, o = 0; y < h; y++) {
    const end = at + bytes[counts + y * 2] * 256 + bytes[counts + y * 2 + 1],
      stop = o + w
    check(end <= bytes.length, damaged)
    while (at < end && o < stop) {
      const n = bytes[at++]
      if (n < 128) {
        check(o + n + 1 <= stop, damaged)
        out.set(bytes.subarray(at, at + n + 1), o)
        at += n + 1
        o += n + 1
      } else if (n > 128) {
        check(o + 257 - n <= stop, damaged)
        out.fill(bytes[at++], o, (o += 257 - n))
      }
    }
    check(o === stop, damaged)
    at = end
  }
  return { data: out, end: at }
}
async function channel(bytes, w, h) {
  const method = bytes[0] * 256 + bytes[1]
  if (method === 0) {
    check(bytes.length >= 2 + w * h, damaged)
    return bytes.subarray(2, 2 + w * h)
  }
  if (method === 1) return unpackRows(bytes, 2 + h * 2, 2, w, h).data
  check(method < 4, damaged)
  const out = await inflate(bytes.subarray(2), 'deflate', w * h)
  // Each sample can be stored as the step from its left neighbor.
  if (method === 3) for (let i = 0; i < out.length; i++) if (i % w) out[i] += out[i - 1]
  return out
}

// ---- OpenRaster, and the finished picture of a Krita file ----
function unzip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  let tail = bytes.length - 22
  while (tail >= 0 && view.getUint32(tail, true) !== 0x06054b50) tail--
  check(tail >= 0, damaged)
  const files = new Map()
  let at = view.getUint32(tail + 16, true)
  for (let i = view.getUint16(tail + 10, true); i > 0; i--) {
    check(at + 46 <= bytes.length && view.getUint32(at, true) === 0x02014b50, damaged)
    const [name, extra, comment] = [28, 30, 32].map((o) => view.getUint16(at + o, true)),
      method = view.getUint16(at + 10, true),
      packed = view.getUint32(at + 20, true),
      size = view.getUint32(at + 24, true),
      local = view.getUint32(at + 42, true)
    files.set(utf8.decode(bytes.subarray(at + 46, at + 46 + name)), async () => {
      check(size <= 256 * 1024 * 1024 && local + 30 <= bytes.length, damaged)
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
      const data = bytes.subarray(start, start + packed)
      check(method === 0 || method === 8, damaged)
      return method ? inflate(data, 'deflate-raw', size) : data
    })
    at += 46 + name + extra + comment
  }
  return files
}
// A layer may reach past the canvas, but not without limit: its samples are held in memory.
const layerSide = 8192,
  layerPixels = 40e6
export function pngDims(bytes) {
  const head = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  check(bytes.length >= 24 && head.getUint32(0) === 0x89504e47 && head.getUint32(12) === 0x49484452, damaged)
  const w = head.getUint32(16),
    h = head.getUint32(20)
  check(
    w > 0 && h > 0 && Math.max(w, h) <= layerSide && w * h <= layerPixels,
    'A layer is larger than ' + layerSide + ' pixels per side or ' + layerPixels / 1e6 + ' million pixels. Crop or shrink it and save the file again.'
  )
  return [w, h]
}
const oraBlend = { 'src-over': 'normal', 'src-atop': 'normal', 'plus': 'plus' }
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
async function openZip(bytes, readPng) {
  const files = unzip(bytes)
  const picture = async (name) => {
    check(files.has(name), damaged)
    const bytes = await files.get(name)()
    // Read the size first. A decoder would otherwise allocate whatever the header claims.
    pngDims(bytes)
    return readPng(bytes)
  }
  const flat = files.has('mergedimage.png') ? await picture('mergedimage.png') : null
  if (!files.has('stack.xml')) {
    check(flat, 'Choose a PSD, OpenRaster or Krita file.')
    const { width, height, data } = flat
    return { width, height, tree: null, flat: async () => new Uint8ClampedArray(data), notes: [] }
  }
  const xml = utf8.decode(await files.get('stack.xml')())
  const read = (list) =>
    Object.fromEntries(
      Array.from(list.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g), ([, name, a, b]) => [
        name,
        (a ?? b).replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, dec, hex, word) =>
          word ? (entities[word] ?? all) : String.fromCodePoint(dec ? +dec : parseInt(hex, 16))
        ),
      ])
    )
  const image = read(xml.match(/<image\b([^>]*)>/)?.[1] ?? '')
  const width = +image.w,
    height = +image.h
  check(width > 0 && height > 0, damaged)
  const open = []
  let tree
  for (const [, close, tag, list, single] of xml.matchAll(
    /<(\/?)(stack|layer)\b((?:\s+[\w:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g
  )) {
    if (close) {
      if (tag === 'stack') open.pop()
      continue
    }
    const a = read(list),
      mode = (a['composite-op'] ?? 'svg:src-over').replace(/^svg:/, '')
    const known = oraBlend[mode] ?? (Object.values(psdBlend).includes(mode) ? mode : null)
    const node = {
      name: a.name ?? '',
      x: +(a.x ?? 0), y: +(a.y ?? 0), w: 0, h: 0,
      opacity: +(a.opacity ?? 1),
      hidden: a.visibility === 'hidden',
      blend: known ?? 'normal',
      // Painted only where the layers below it already are.
      atop: mode === 'src-atop',
      ignored: known ? [] : ['blend mode'],
    }
    if (tag === 'stack') {
      node.children = []
      // A stack is isolated unless it says "auto". Then its layers blend with what lies below it,
      // its own blend mode does not count, and every layer in it takes over its opacity.
      if (a.isolation === 'auto') Object.assign(node, { blend: 'pass', atop: false, ignored: [], spread: true })
      // The outermost stack is the picture itself.
      if (tree) open.at(-1)?.unshift(node)
      else tree = node.children
      if (!single) open.push(node.children)
    } else if (a.src) {
      const { width: w, height: h, data } = await picture(a.src)
      Object.assign(node, { w, h, pixels: async () => new Uint8ClampedArray(data) })
      open.at(-1)?.unshift(node)
    }
  }
  check(tree, damaged)
  const spread = (nodes, share) => {
    for (const node of nodes) {
      node.opacity *= share
      if (!node.children) continue
      spread(node.children, node.spread ? node.opacity : 1)
      if (node.spread) node.opacity = 1
    }
  }
  spread(tree, 1)
  return {
    width, height, tree, notes: [],
    flat: async () => (flat?.width === width && flat.height === height ? new Uint8ClampedArray(flat.data) : null),
  }
}

export async function openLayered(bytes, readPng) {
  try {
    if (text.decode(bytes.subarray(0, 4)) === '8BPS') return openPsd(bytes)
    if (bytes[0] === 80 && bytes[1] === 75) return await openZip(bytes, readPng)
  } catch (error) {
    // Reading past the end of a cut-off file.
    throw error instanceof RangeError ? Error(damaged) : error
  }
  throw Error('Choose a PSD, OpenRaster or Krita file.')
}

// ---- Putting layers together ----
// Straight RGBA, values from 0 to 1. b lies below s.
const screen = (b, s) => b + s - b * s,
  hard = (b, s) => (s <= 0.5 ? 2 * b * s : screen(b, 2 * s - 1))
const mix = {
  'multiply': (b, s) => b * s,
  'screen': screen,
  'overlay': (b, s) => hard(s, b),
  'darken': Math.min,
  'lighten': Math.max,
  'color-dodge': (b, s) => (b === 0 ? 0 : s === 1 ? 1 : Math.min(1, b / (1 - s))),
  'color-burn': (b, s) => (b === 1 ? 1 : s === 0 ? 0 : 1 - Math.min(1, (1 - b) / s)),
  'hard-light': hard,
  'soft-light': (b, s) =>
    s <= 0.5
      ? b - (1 - 2 * s) * b * (1 - b)
      : b + (2 * s - 1) * ((b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b)) - b),
  'difference': (b, s) => Math.abs(b - s),
  'plus': (b, s) => Math.min(1, b + s),
  'linear-burn': (b, s) => Math.max(0, b + s - 1),
}
const blank = (x, y, w, h) => ({ x, y, w, h, data: new Uint8ClampedArray(w * h * 4) })
// lock keeps the outline below, for clipped shading.
function draw(to, from, { blend = 'normal', opacity = 1, lock = false }) {
  const f = mix[blend],
    left = Math.max(to.x, from.x),
    right = Math.min(to.x + to.w, from.x + from.w)
  for (let y = Math.max(to.y, from.y); y < Math.min(to.y + to.h, from.y + from.h); y++)
    for (let x = left; x < right; x++) {
      const i = ((y - to.y) * to.w + x - to.x) * 4,
        j = ((y - from.y) * from.w + x - from.x) * 4,
        s = (from.data[j + 3] / 255) * opacity,
        b = to.data[i + 3] / 255
      if (!s || (lock && !b)) continue
      const a = lock ? b : s + b * (1 - s),
        below = lock ? 1 : b
      for (let k = 0; k < 3; k++) {
        const over = from.data[j + k],
          under = to.data[i + k],
          color = f && below ? (1 - below) * over + below * 255 * f(under / 255, over / 255) : over
        to.data[i + k] = lock ? under + (color - under) * s : (under * b * (1 - s) + color * s) / a
      }
      to.data[i + 3] = a * 255
    }
}
async function cut(image, mask) {
  const hides = await mask.data()
  for (let y = 0; y < image.h; y++)
    for (let x = 0; x < image.w; x++) {
      const u = x + image.x - mask.x,
        v = y + image.y - mask.y
      const inside = u >= 0 && v >= 0 && u < mask.w && v < mask.h
      image.data[(y * image.w + x) * 4 + 3] *= (inside ? hides[v * mask.w + u] : mask.outside) / 255
    }
}
// Paint the folder's content on a copy and take over as much of it as opacity and mask allow.
async function passThrough(to, node, page, inner, options) {
  if (node.opacity === 1 && !node.mask) return stack(to, node.children, page, inner)
  const painted = { ...to, data: to.data.slice() },
    share = blank(to.x, to.y, to.w, to.h)
  await stack(painted, node.children, page, inner)
  for (let i = 3; i < share.data.length; i += 4) share.data[i] = 255
  if (node.mask && !options.whole) await cut(share, node.mask)
  for (let i = 0; i < to.data.length; i += 4) {
    const k = (share.data[i + 3] / 255) * node.opacity,
      b = to.data[i + 3] / 255,
      a = b + (painted.data[i + 3] / 255 - b) * k
    if (!k || !a) continue
    // Mix in premultiplied form, or the color of empty samples would leak in.
    for (let c = 0; c < 3; c++) {
      const under = (to.data[i + c] * b),
        over = painted.data[i + c] * (painted.data[i + 3] / 255)
      to.data[i + c] = (under + (over - under) * k) / a
    }
    to.data[i + 3] = a * 255
  }
}
async function render(node, page, options) {
  let image
  if (node.children) {
    image = blank(0, 0, page.width, page.height)
    await stack(image, node.children, page, options)
  } else image = { x: node.x, y: node.y, w: node.w, h: node.h, data: await node.pixels() }
  if (node.mask && !options.whole) await cut(image, node.mask)
  return image
}
// Draw a list of siblings from the bottom up.
async function stack(to, nodes, page, options = {}) {
  for (let i = 0; i < nodes.length; ) {
    const node = nodes[i++],
      above = []
    while (i < nodes.length && nodes[i].clip) above.push(nodes[i++])
    const skip = (n) => (n.hidden && !options.show?.has(n)) || options.skip?.(n) || !(n.children || n.pixels)
    if (skip(node)) continue
    const inner = { skip: options.skip }
    // A pass-through folder paints on what lies below it, so a multiply layer inside still finds it.
    // Shading clipped to a folder needs the folder as one picture, so that case is isolated.
    if (node.children && node.blend === 'pass' && !above.length && !node.atop) {
      await passThrough(to, node, page, inner, options)
      continue
    }
    const image = await render(node, page, { ...inner, whole: options.whole })
    for (const n of above) if (!skip(n)) draw(image, await render(n, page, inner), { ...n, lock: true })
    draw(to, image, { ...node, lock: node.atop && !options.show?.has(node) })
  }
}
function crop({ x, y, w, h, data }, page) {
  let left = w,
    top = h,
    right = -1,
    bottom = -1
  for (let v = Math.max(0, -y); v < Math.min(h, page.height - y); v++)
    for (let u = Math.max(0, -x); u < Math.min(w, page.width - x); u++)
      if (data[(v * w + u) * 4 + 3]) {
        left = Math.min(left, u)
        right = Math.max(right, u)
        top = Math.min(top, v)
        bottom = Math.max(bottom, v)
      }
  if (right < 0) return null
  const out = blank(x + left, y + top, right - left + 1, bottom - top + 1)
  for (let v = 0; v < out.h; v++) {
    const from = ((v + top) * w + left) * 4
    out.data.set(data.subarray(from, from + out.w * 4), v * out.w * 4)
  }
  return out
}

// The finished picture, as the drawing program saved it or put together again.
export async function flatten(page) {
  const saved = await page.flat()
  if (saved) return saved
  const out = blank(0, 0, page.width, page.height)
  await stack(out, page.tree, page)
  return out.data
}
// Every layer and folder from the top down, numbered as in the layer panel.
export function outline(page) {
  const rows = []
  const visit = (nodes, path, parents) => {
    for (const node of nodes.toReversed()) {
      const row = { number: rows.length + 1, node, path: [...path, node.name].join(' / '), parents }
      rows.push(row)
      if (node.children) visit(node.children, [...path, node.name], [...parents, node])
    }
  }
  visit(page.tree, [], [])
  return rows
}
// A layer or folder as the picture shows it, before the opacity of the folders around it.
async function paint(page, group, parents, skip, whole, area = [0, 0, page.width, page.height]) {
  const own = blank(...area)
  await stack(own, group, page, { show: new Set([group[0]]), skip, whole })
  for (const parent of whole ? [] : parents) if (parent.mask) await cut(own, parent.mask)
  return own
}
// The shading clipped to a layer belongs to it.
const clipsOf = (siblings, node) => {
  const found = []
  if (!node.clip) for (let i = siblings.indexOf(node) + 1; siblings[i]?.clip; i++) found.push(siblings[i])
  return found
}
// Collect the parts of the rig. A layer or folder counts when it has the name of a part.
// names can assign numbers from the outline instead: { hair_front: [3, 4] }.
export async function collect(page, names) {
  const rows = outline(page),
    notes = [...page.notes],
    found = new Map()
  if (names) {
    const taken = new Set()
    for (const [name, list] of Object.entries(names)) {
      const role = partName(name)
      check(role, 'Unknown part ' + name + '. Use the names of the layer contract in README.md.')
      check(!found.has(role), 'The part ' + role + ' is listed twice.')
      found.set(role, [list].flat().map((number) => {
        const row = rows[number - 1]
        check(row, 'There is no layer ' + number + '. The file has ' + rows.length + '.')
        check(!taken.has(number), 'Layer ' + number + ' belongs to two parts.')
        taken.add(number)
        return row
      }))
    }
  } else {
    // "Body" can be a part or just the folder around body, neck and collar. It is the
    // part unless body lies in it next to others. Then it gets what no part inside has.
    const within = (node) => rows.filter((r) => r.parents.includes(node)).map((r) => partName(r.node.name)).filter(Boolean)
    const around = (node, role) => {
      const names = node.children ? within(node) : []
      return names.includes(role) && names.some((name) => name !== role)
    }
    for (const row of rows) {
      const role = partName(row.node.name)
      if (!role || around(row.node, role)) continue
      if (row.parents.some((n) => partName(n.name) === role && !around(n, role))) continue
      const before = found.get(role)?.[0],
        off = (r) => r.node.hidden || r.parents.some((n) => n.hidden)
      if (before) {
        check(off(before) || off(row), 'Two visible layers are called ' + role + '. Put them in one folder with that name.')
        notes.push('Used the visible ' + role + ' and left the hidden one out.')
        if (!off(before)) continue
      }
      found.set(role, [row])
    }
  }
  const used = new Set(Array.from(found.values()).flat().map((r) => r.node))
  const parts = []
  for (const [name, list] of found) {
    const image = blank(0, 0, page.width, page.height),
      whole = clipped.test(name)
    // Rows run from the top down, painting goes from the bottom up.
    for (const { node, parents } of list.toSorted((a, b) => b.number - a.number)) {
      const group = [{ ...node, clip: false, blend: node.blend === 'pass' ? 'normal' : node.blend }]
      // Shading clipped to this layer belongs to it, unless it is a part itself.
      for (const n of clipsOf(parents.at(-1)?.children ?? page.tree, node)) if (!used.has(n)) {
        group.push(n)
        used.add(n)
      }
      if (node.blend !== 'normal' && node.blend !== 'pass')
        notes.push(name + ' is set to ' + node.blend + '. The rig paints it normally, so compare its color.')
      const own = await paint(page, group, parents, (n) => used.has(n) && !group.includes(n), whole)
      draw(image, own, { opacity: parents.reduce((o, n) => o * n.opacity, 1) })
    }
    const box = crop(image, page)
    if (box) parts.push({ name, ...box })
    else if (!list.some((r) => r.node.children)) notes.push(name + ' is empty and was left out.')
  }
  const inside = (row) => used.has(row.node) || row.parents.some((n) => used.has(n))
  const lost = new Set(rows.filter(inside).flatMap((r) => (r.node.hidden ? [] : r.node.ignored)))
  if (lost.size)
    notes.push('Not carried over: ' + Array.from(lost).join(', ') + '. Merge them into their layer in your drawing program.')
  return { parts, notes, rest: rows.filter((r) => !r.node.children && r.node.pixels && !inside(r)), used }
}
// One layer as the picture shows it: with its mask and opacity, the folders around it and,
// unless alone is set, the shading clipped to it. Used for the overview and for paint that is no part.
export async function shown(page, { node, parents }, { used = new Set(), alone = false } = {}) {
  const group = [{ ...node, clip: false, blend: node.blend === 'pass' ? 'normal' : node.blend }]
  if (!alone) for (const n of clipsOf(parents.at(-1)?.children ?? page.tree, node)) if (!used.has(n)) group.push(n)
  const share = parents.reduce((o, n) => o * n.opacity, 1)
  // Most layers have neither a mask nor shading. Mixing several hundred of them would take minutes.
  if (group.length === 1 && ![node, ...parents].some((n) => n.mask)) {
    const data = await node.pixels()
    if (share * node.opacity < 1) for (let i = 3; i < data.length; i += 4) data[i] *= share * node.opacity
    return crop({ ...node, data }, page)
  }
  // Shading stays inside the layer it is clipped to, so the rectangle of that layer is enough.
  const x = Math.max(0, node.x),
    y = Math.max(0, node.y),
    area = [x, y, Math.min(page.width, node.x + node.w) - x, Math.min(page.height, node.y + node.h) - y]
  if (area[2] <= 0 || area[3] <= 0) return null
  const image = blank(...area)
  draw(image, await paint(page, group, parents, (n) => used.has(n) && !group.includes(n), false, area), { opacity: share })
  return crop(image, page)
}
// The layer a clipped layer is clipped to, null for a layer that is not clipped.
export function baseOf(page, { node, parents }) {
  if (!node.clip) return null
  const siblings = parents.at(-1)?.children ?? page.tree
  for (let i = siblings.indexOf(node) - 1; i >= 0; i--) if (!siblings[i].clip) return siblings[i]
  return null
}
