import http from 'node:http'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { library, check } from './store.mjs'

// The build embeds the same allowlisted tools as the offline ZIP.
const base = path.dirname(fileURLToPath(import.meta.url))
const host = '127.0.0.1'
const limit = 220 * 1024 * 1024
async function body(req) {
  check(req.headers['content-type'] === 'application/json', 'JSON required.', 415)
  check(
    Number(req.headers['content-length'] || 0) <= limit,
    'Project too large for a single transfer.',
    413
  )
  let count = 0
  const parts = []
  for await (const chunk of req) {
    count += chunk.length
    check(count <= limit, 'Project too large for a single transfer.', 413)
    parts.push(chunk)
  }
  const data = JSON.parse(Buffer.concat(parts).toString('utf8'))
  check(data && typeof data === 'object', 'Invalid request.')
  return data
}
export async function serve(agentTools, { root = path.join(base, 'library'), port = 4317 } = {}) {
  await fs.mkdir(root, { recursive: true })
  const dispatch = library(root, agentTools)
  const key = randomBytes(32).toString('hex')
  const template = await fs.readFile(path.join(base, 'Studio.html'), 'utf8')
  if (!template.includes('<head>') || !template.includes('connect-src data:'))
    throw Error('Extract Studio.html and start.mjs from the same release.')
  const html = template
    .replace('<head>', '<head><meta name="kanadeus-local" content="' + key + '">')
    .replace('connect-src data:', "connect-src 'self' data:")
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    try {
      const addr = host + ':' + server.address().port
      check(
        req.headers.host === addr && (!req.headers.origin || req.headers.origin === 'http://' + addr),
        'Local requests only.',
        403
      )
      if (req.method === 'GET' && req.url === '/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(html)
        return
      }
      if (req.url === '/favicon.ico') {
        res.writeHead(204).end()
        return
      }
      check(req.method === 'POST' && /^\/api\/[a-z]+$/.test(req.url), 'Not found.', 404)
      check(
        req.headers.origin === 'http://' + addr && req.headers['x-kanadeus'] === key,
        'Refresh the studio after restarting the server.',
        403
      )
      const result = await dispatch(req.url.slice(5), await body(req))
      res.end(JSON.stringify(result))
    } catch (e) {
      res.statusCode = e.status || 400
      const error = e.status
        ? e.message
        : e.code === 'ENOENT'
          ? 'Missing project file. Check the evidence paths.'
          : e instanceof SyntaxError
            ? 'Unreadable JSON. Check the submitted files.'
            : 'Could not access this project. Check the local studio window.'
      if (!e.status) console.warn(e.message)
      res.end(JSON.stringify({ error }))
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, resolve)
  })
  return { server, url: 'http://' + host + ':' + server.address().port + '/' }
}
export async function start(serve) {
  if (!process.argv[1] || pathToFileURL(process.argv[1]).href !== import.meta.url) return
  const { url } = await serve({
    port: Number(process.env.KANADEUS_PORT || 4317),
    root: process.env.KANADEUS_HOME ? path.resolve(process.env.KANADEUS_HOME) : undefined,
  })
  console.log(
    'Kanadeus is ready at ' + url + '\nKeep this window open while you work. Press Ctrl+C to stop.'
  )
  if (
    process.platform === 'win32' &&
    process.argv.includes('--open') &&
    process.env.KANADEUS_NO_OPEN !== '1'
  ) {
    spawn('explorer.exe', [url], { stdio: 'ignore', windowsHide: true }).on('error', () =>
      console.log('Open the address above in your browser.')
    )
  }
}
