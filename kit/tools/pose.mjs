// npm run pose -- take-01 look-01.png [--pose ArmR=40,ElbowR=-100]... [--crop x,y,w,h]... [--size 900] [--grid 50] [--background "#4aa59a"] [--compare take-00]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { createCanvas, loadImage } from '@napi-rs/canvas'

const usage =
  'Usage: npm run pose -- take-01 look-01.png [--pose ArmR=40,ElbowR=-100]... [--crop x,y,w,h]... [--size 900] [--grid 50] [--background "#4aa59a"] [--compare take-00]'
let parsed
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      pose: { type: 'string', multiple: true },
      crop: { type: 'string', multiple: true },
      size: { type: 'string' },
      grid: { type: 'string' },
      background: { type: 'string' },
      compare: { type: 'string' },
    },
  })
} catch (e) {
  throw Error(e.message + '\n' + usage)
}
const { positionals: args, values: opts } = parsed
const [take, out] = args
if (!take || !out || args.length !== 2) throw Error(usage)
if (!out.toLowerCase().endsWith('.png')) throw Error('Name the output file with .png.')
if (fs.existsSync(out)) throw Error('Choose a new output file. ' + out + ' exists and is kept intact.')
const here = path.dirname(fileURLToPath(import.meta.url))

function readTake(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw Error('Take folder ' + dir + ' does not exist.')
  const files = fs.readdirSync(dir).filter((s) => s.endsWith('.iki'))
  if (files.length !== 1) throw Error('Supply a take folder with exactly one .iki model. ' + dir + ' has ' + files.length + '.')
  const source = fs.readFileSync(path.join(dir, files[0]), 'utf8')
  return { dir, source, model: JSON.parse(source) }
}
const takes = [readTake(take)]
if (opts.compare) takes.push(readTake(opts.compare))
const [main, other] = takes
// Two takes often have the same folder name. Add parent folders until the labels differ.
const paths = takes.map(({ dir }) => path.resolve(dir).split(path.sep).filter(Boolean)),
  names = (depth) => paths.map((parts) => parts.slice(-depth).join('/'))
let depth = 1
if (other && paths[0].join('/') !== paths[1].join('/')) while (names(depth)[0] === names(depth)[1]) depth++
names(depth).forEach((name, i) => (takes[i].name = name))

const size = opts.size === undefined ? 900 : Number(opts.size)
if (!Number.isInteger(size) || size < 64 || size > 4096) throw Error('--size is the longer side of a cell in pixels, a whole number from 64 to 4096.')
const step = opts.grid === undefined ? 0 : Number(opts.grid)
if (opts.grid !== undefined && !(step > 0)) throw Error('--grid is the distance between lines in canvas pixels, above 0.')
const background = opts.background ?? '#4aa59a'
{
  const g = createCanvas(1, 1).getContext('2d')
  g.fillStyle = '#010203'
  g.fillStyle = background
  const keep = g.fillStyle
  g.fillStyle = '#030201'
  g.fillStyle = background
  // An unreadable color leaves the earlier fill in place, so the two probes differ.
  if (keep !== g.fillStyle) throw Error('--background ' + background + ' is not a color. Use a name or a hex value such as "#4aa59a".')
}

// The nearest existing names help most when a letter is wrong or a side is swapped.
function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const up = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1))
      diagonal = up
    }
  }
  return row[b.length]
}
const controls = new Map(main.model.parameters.map((p) => [p.id.replace(/^Param/, ''), p]))
function pose(text) {
  const values = {},
    label = []
  if (!text.trim()) throw Error('--pose needs Name=value pairs such as ArmR=40,ElbowR=-100.')
  for (const pair of text.split(',')) {
    const [name, raw, ...more] = pair.split('=').map((s) => s.trim())
    if (!name || raw === undefined || raw === '' || more.length) throw Error('Write each control as Name=value, got "' + pair + '".')
    const control = controls.get(name)
    if (!control) {
      const near = [...controls.keys()]
        .map((id) => [id, distance(name.toLowerCase(), id.toLowerCase())])
        .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
        .slice(0, 3)
        .map(([id]) => id)
      throw Error('Unknown control ' + name + '. Closest: ' + near.join(', ') + '.')
    }
    const value = Number(raw)
    if (!Number.isFinite(value)) throw Error(name + '=' + raw + ' is not a number.')
    if (value < control.min || value > control.max)
      throw Error(name + '=' + raw + ' is outside the range of ' + name + ', ' + control.min + ' to ' + control.max + '.')
    if (Object.hasOwn(values, control.id)) throw Error(name + ' is named twice in one --pose.')
    values[control.id] = value
    label.push(name + '=' + raw)
  }
  return { values, label: label.join(' ') }
}
const poses = opts.pose?.length ? opts.pose.map(pose) : [{ values: {}, label: 'rest' }]

const { width: W, height: H } = main.model.canvas
function box(text) {
  const b = text.split(',').map((s) => (s.trim() === '' ? NaN : Number(s)))
  if (b.length !== 4 || !b.every(Number.isFinite)) throw Error('Use --crop x,y,width,height in canvas pixels, got "' + text + '".')
  if (!(b[2] > 0) || !(b[3] > 0)) throw Error('The crop ' + text + ' has no area. Width and height must be above 0.')
  if (b[0] < 0 || b[1] < 0 || b[0] + b[2] > W + 0.1 || b[1] + b[3] > H + 0.1)
    throw Error('The crop ' + text + ' extends beyond the canvas, which is ' + W + 'x' + H + ' pixels.')
  return b
}
const crops = opts.crop?.length ? opts.crop.map(box) : [[0, 0, W, H]]
const cells = Math.max(poses.length, crops.length)
if (poses.length > 1 && crops.length > 1 && poses.length !== crops.length)
  throw Error('Give --crop once for all poses or once per --pose (' + poses.length + '), not ' + crops.length + '.')
let scaleTo = 1
if (other) {
  const o = other.model.canvas
  scaleTo = o.width / W
  if (Math.abs(o.height / H - scaleTo) > 0.01)
    throw Error('The canvas of ' + opts.compare + ' (' + o.width + 'x' + o.height + ') has a different shape than ' + take + ' (' + W + 'x' + H + ').')
}

const { outputFiles } = await build({
  entryPoints: [path.join(here, '../src/pose-player.js')],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
})
let browser
for (const option of process.env.KANADEUS_BROWSER
  ? [{ executablePath: process.env.KANADEUS_BROWSER }]
  : [{ channel: 'chrome' }, { channel: 'msedge' }, {}]) {
  try {
    browser = await chromium.launch({
      ...option,
      headless: true,
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    })
    break
  } catch (e) {
    if (option.executablePath || !option.channel)
      throw Error('Set KANADEUS_BROWSER to your local Chrome, Edge or Chromium executable. ' + e.message)
  }
}

// One cell is the crop at size/longer side, so that the aspect ratio of the crop is kept.
const shots = [],
  notes = new Set()
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setContent(
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; img-src blob: data:; connect-src data:"><body style="margin:0"></body>'
  )
  await page.addScriptTag({ content: outputFiles[0].text })
  for (const [key, t] of takes.entries()) await page.evaluate(([k, s]) => window.openPose(k, s), [key, t.source])
  for (let i = 0; i < cells; i++) {
    const p = poses[poses.length > 1 ? i : 0],
      c = crops[crops.length > 1 ? i : 0]
    const k = size / Math.max(c[2], c[3])
    const w = Math.max(1, Math.round(c[2] * k)),
      h = Math.max(1, Math.round(c[3] * k))
    const row = []
    for (const [key, t] of takes.entries()) {
      const s = key ? scaleTo : 1
      const own = c.map((v) => v * s)
      // The player pins a value to the range of the take it draws, so say what is really shown.
      const { name } = t,
        missing = []
      for (const [id, value] of Object.entries(p.values)) {
        const short = id.replace(/^Param/, ''),
          q = t.model.parameters.find((q) => q.id === id)
        if (!q) {
          missing.push('no ' + short)
          notes.add('Note: ' + name + ' has no ' + short + '.')
        } else if (value < q.min || value > q.max) {
          const shown = Math.min(Math.max(value, q.min), q.max)
          missing.push(short + ' shows ' + +shown.toFixed(2))
          notes.add('Note: ' + name + ' cannot reach ' + short + '=' + +value.toFixed(2) + ' and shows ' + +shown.toFixed(2) + '.')
        }
      }
      const png = await page.evaluate(([a, b, d, e, f]) => window.shotPose(a, b, d, e, f), [key, p.values, own, w, h])
      row.push({ image: await loadImage(Buffer.from(png, 'base64')), take: name, missing })
    }
    shots.push({ label: p.label, crop: c, k, w, h, row })
  }
  if (errors.length) throw Error(errors.join('\n'))
} finally {
  await browser.close()
}

const margin = 12,
  band = 48,
  columns = Math.min(cells, 3)
const cellW = Math.max(...shots.map((s) => s.w))
const cellH = Math.max(...shots.map((s) => s.h))
const lines = Math.ceil(cells / columns)
const rows = takes.length
const sheet = createCanvas(margin + columns * (cellW + margin), margin + lines * rows * (band + cellH + margin))
const g = sheet.getContext('2d')
g.fillStyle = '#26262b'
g.fillRect(0, 0, sheet.width, sheet.height)
const number = (n) => String(+n.toFixed(2))
// A dark outline under light letters keeps text and numbers readable on any artwork.
function halo(text, x, y, max) {
  g.lineJoin = 'round'
  g.lineWidth = 4
  g.strokeStyle = 'rgba(0,0,0,0.85)'
  g.strokeText(text, x, y, max)
  g.fillStyle = '#fff'
  g.fillText(text, x, y, max)
}
for (const [i, s] of shots.entries()) {
  for (const [r, { image, take: name, missing }] of s.row.entries()) {
    const x = margin + (i % columns) * (cellW + margin)
    const y = margin + (Math.floor(i / columns) * rows + r) * (band + cellH + margin)
    // The label sits in its own strip above the picture, so it never covers the artwork.
    g.fillStyle = '#1b1b20'
    g.fillRect(x, y, s.w, band)
    g.textBaseline = 'alphabetic'
    g.fillStyle = '#f4f1ea'
    g.font = 'bold 18px sans-serif'
    g.fillText(s.label + (missing.length ? ' (' + missing.join(', ') + ' in this take)' : ''), x + 8, y + 21, s.w - 16)
    g.fillStyle = '#c9c3b8'
    g.font = '15px sans-serif'
    g.fillText(name + ' · crop ' + s.crop.map(number).join(',') + ' · ' + number(s.k) + '×', x + 8, y + 40, s.w - 16)
    const top = y + band
    g.fillStyle = background
    g.fillRect(x, top, s.w, s.h)
    g.drawImage(image, x, top)
    if (step) drawGrid(x, top, s)
  }
}
function drawGrid(x, y, { crop: [cx, cy, cw, ch], k, w, h }) {
  if (step * k < 4) throw Error('--grid ' + step + ' puts lines less than 4 pixels apart at this size. Use a larger step.')
  // The crop centre sits at the middle of the cell, which is how the view was placed.
  const at = (u, o, n, length) => (u - o - n / 2) * k + length / 2
  const every = Math.ceil(46 / (step * k))
  g.save()
  g.beginPath()
  g.rect(x, y, w, h)
  g.clip()
  g.font = 'bold 14px sans-serif'
  g.textBaseline = 'alphabetic'
  const first = (o) => Math.ceil(o / step - 1e-9)
  for (let n = first(cx); n * step <= cx + cw + 1e-9; n++) {
    const px = Math.round(at(n * step, cx, cw, w) - 0.5) + 0.5
    line(x + px, y, x + px, y + h)
    if (n % every === 0 && px > 24) halo(number(n * step), x + px + 3, y + 14)
  }
  for (let n = first(cy); n * step <= cy + ch + 1e-9; n++) {
    const py = Math.round(at(n * step, cy, ch, h) - 0.5) + 0.5
    line(x, y + py, x + w, y + py)
    if (n % every === 0 && py > 24) halo(number(n * step), x + 4, y + py - 4)
  }
  g.restore()
}
// A dark edge under a light core shows on pale and on dark paint alike.
function line(x1, y1, x2, y2) {
  for (const [width, color] of [[3, 'rgba(0,0,0,0.35)'], [1, 'rgba(255,255,255,0.85)']]) {
    g.lineWidth = width
    g.strokeStyle = color
    g.beginPath()
    g.moveTo(x1, y1)
    g.lineTo(x2, y2)
    g.stroke()
  }
}
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
fs.writeFileSync(out, sheet.toBuffer('image/png'), { flag: 'wx' })
for (const note of notes) console.log(note)
console.log(out, cells + (cells === 1 ? ' cell' : ' cells') + (other ? ' with ' + opts.compare : '') + ', ' + sheet.width + 'x' + sheet.height + ' px.')
