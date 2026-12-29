// Opens a take in a local player that can follow a face in front of the camera.
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { page } from './bundle.mjs'
import { started } from './entry.mjs'

const repo = fileURLToPath(new URL('../', import.meta.url))
const host = '127.0.0.1'
// Exact versions with checksums. Nothing else is accepted.
export const sources = [
  {
    url: 'https://registry.npmjs.org/@mediapipe/tasks-vision/-/tasks-vision-1.5.0.tgz',
    sum: 'a7c5ae711487d0d68b30d8d725d8fd468f89b3573a80d37d22879cab57db1350',
    files: {
      'package/vision_bundle.mjs': 'vision_bundle.mjs',
      'package/wasm/vision_wasm_module_internal.js': 'vision_wasm_module_internal.js',
      'package/wasm/vision_wasm_module_internal.wasm': 'vision_wasm_module_internal.wasm',
      'package/LICENSE': 'LICENSE',
    },
  },
  {
    url: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
    sum: '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff',
    file: 'face_landmarker.task',
  },
]
const names = (list) => list.flatMap((s) => s.file ?? Object.values(s.files))

function untar(tar) {
  const files = new Map()
  for (let at = 0; at + 512 <= tar.length;) {
    const text = (from, size) => tar.toString('utf8', at + from, at + from + size).split('\0')[0],
      size = parseInt(text(124, 12), 8) || 0
    files.set(text(0, 100), tar.subarray(at + 512, at + 512 + size))
    at += 512 + Math.ceil(size / 512) * 512
  }
  return files
}
export async function setup(folder, list = sources) {
  const ready = new Map()
  for (const { url, sum, file, files } of list) {
    const answer = await fetch(url)
    if (!answer.ok) throw Error('Could not download ' + url + ' (' + answer.status + '). Try again later.')
    const body = Buffer.from(await answer.arrayBuffer())
    if (createHash('sha256').update(body).digest('hex') !== sum)
      throw Error('The download from ' + url + ' is not the expected file. Nothing was saved.')
    if (file) ready.set(file, body)
    else {
      const inside = untar(gunzipSync(body))
      for (const [from, to] of Object.entries(files)) {
        if (!inside.has(from)) throw Error(from + ' is missing in ' + url + '.')
        ready.set(to, inside.get(from))
      }
    }
  }
  fs.mkdirSync(folder, { recursive: true })
  for (const [name, body] of ready) fs.writeFileSync(path.join(folder, name), body)
}

// The tracker reports usage to its maker. This policy keeps every connection on this computer, in the worker as well.
const policy =
  "default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self' data:; " +
  "style-src 'unsafe-inline'; img-src blob: data:; media-src blob:; object-src 'none'; base-uri 'none'; form-action 'none'"
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' }

export async function live(take, { port = 4318, tracker = path.join(repo, 'tracker') } = {}) {
  const models = fs.existsSync(take) ? fs.readdirSync(take).filter((s) => s.endsWith('.iki')) : []
  if (models.length !== 1) throw Error('Choose a take folder with one .iki file. Run the rig command first.')
  const missing = names(sources).filter((name) => !fs.existsSync(path.join(tracker, name)))
  if (missing.length)
    throw Error(
      'Following a face needs the MediaPipe face tracker by Google (Apache 2.0, about 18 MB). ' +
        'Download it once with: npm run live -- --setup'
    )
  const title = models[0].slice(0, -4),
    html = await page(take, fs.readFileSync(path.join(take, models[0]), 'utf8'), title, policy),
    files = new Map([['/follow-worker.js', path.join(repo, 'src/follow-worker.js')]])
  for (const name of names(sources)) files.set('/tracker/' + name, path.join(tracker, name))
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Security-Policy', policy)
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=()')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    const file = files.get(req.url)
    // Another website must not reach this page under its own name.
    if (req.headers.host !== host + ':' + server.address().port) res.writeHead(403).end()
    else if (req.method !== 'GET') res.writeHead(405).end()
    else if (req.url === '/') res.setHeader('Content-Type', 'text/html; charset=utf-8').end(html)
    else if (!file) res.writeHead(404).end()
    else res.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream').end(fs.readFileSync(file))
  })
  await new Promise((resolve, reject) => {
    server.once('error', (error) =>
      reject(error.code === 'EADDRINUSE' ? Error('Port ' + port + ' is in use. Choose another one with --port.') : error)
    )
    server.listen(port, host, resolve)
  })
  return { server, url: 'http://' + host + ':' + server.address().port + '/' }
}

if (started(import.meta.url)) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { setup: { type: 'boolean' }, port: { type: 'string' } },
  })
  const port = Number(values.port ?? 4318)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Use a port from 1 to 65535.')
  if (values.setup) {
    await setup(path.join(repo, 'tracker'))
    console.log('Saved the face tracker in tracker.')
  }
  if (positionals.length || !values.setup) {
    const { url } = await live(positionals[0] ?? 'out', { port })
    console.log('Open ' + url + ' and choose Follow my face.\nThe camera picture stays on this computer. Press Ctrl+C to stop.')
  }
}
