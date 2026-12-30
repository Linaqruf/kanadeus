// A client in another window has to learn that the agent delivered or stopped.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

export async function checkNotice(p, png) {
  // The test browser always has focus and shows no real notifications.
  await p.addInitScript(() => {
    window.sent = []
    window.away = false
    window.answer = 'granted'
    document.hasFocus = () => !window.away
    window.Notification = class {
      static permission = localStorage.getItem('test-permission') || 'default'
      static async requestPermission() {
        this.permission = window.answer
        localStorage.setItem('test-permission', this.permission)
        return this.permission
      }
      constructor(title, { body }) {
        if (window.refuse) throw new TypeError('Illegal constructor.')
        window.sent.push(title + ' · ' + body)
      }
      close() {}
    }
  })
  await p.reload()
  await p.locator('.shelfActions').getByText('New commission').click()
  await p.setInputFiles('#inputArt', { name: 'Notice.png', mimeType: 'image/png', buffer: png })
  await p.waitForSelector('#loaded')
  await p.click('#prepare')
  const folder = await p.innerText('code.workFolder')
  await p.click('#close')
  const { ticket } = JSON.parse(fs.readFileSync(path.join(folder, 'session.json')))
  const worker = (op, ...args) => {
    const r = spawnSync(process.execPath, ['studio.mjs', op, ticket, ...args], { cwd: folder, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  }
  const state = (name) => p.waitForFunction((name) => document.querySelector('#progress').dataset.state === name, name)
  const title = await p.title()
  worker('begin')
  await state('working')

  // No message while the client is looking at the studio.
  worker('pause', 'Which scarf color?')
  await state('paused')
  assert.equal(await p.title(), title)
  worker('status', 'Painting')
  await state('working')

  await p.evaluate(() => { window.away = true })
  worker('pause', 'Which scarf color?')
  await state('paused')
  assert.equal(await p.title(), '● Your agent needs attention · ' + title)
  assert.deepEqual(await p.evaluate(() => window.sent), [], 'Ask before showing a notification')
  worker('status', 'Painting again')
  await state('working')
  assert.equal(await p.title(), title)

  await p.click('#notify')
  assert.equal(await p.innerText('#notify'), 'Notifications on')

  // A browser that fails to show the notification keeps the question and the title.
  await p.evaluate(() => { window.refuse = true })
  worker('pause', 'Which trim?')
  await state('paused')
  assert.equal(await p.innerText('#detail'), 'Which trim?')
  assert.equal(await p.title(), '● Your agent needs attention · ' + title)
  assert.equal(await p.isVisible('#retry'), false)
  await p.evaluate(() => { window.refuse = false })
  worker('status', 'Painting the trim')
  await state('working')

  // Storage can fail for writing or altogether. The choice then lasts as long as the tab.
  const block = (...names) => p.evaluate((names) => {
    for (const name of names) {
      const original = Storage.prototype[name]
      Storage.prototype[name] = function (key, ...rest) {
        if (key === 'kanadeus-notify') throw new DOMException('Blocked', 'SecurityError')
        return original.call(this, key, ...rest)
      }
    }
  }, names)
  await block('setItem')
  await p.click('#notify')
  assert.equal(await p.innerText('#notify'), 'Notify me')
  await block('getItem')
  await p.click('#notify')
  assert.equal(await p.innerText('#notify'), 'Notifications on')
  const painting = 'data:image/png;base64,' + png.toString('base64')
  fs.writeFileSync(path.join(folder, 'a.layers.json'), JSON.stringify({
    format: 'kanadeus-layers-1', painting, layers: [{ name: 'base.png', x: 0, y: 0, w: 512, h: 640, png: painting }],
  }))
  fs.writeFileSync(path.join(folder, 'a.iki'), JSON.stringify({
    version: 1, name: 'Shape', canvas: { width: 512, height: 640 },
    parameters: [{ id: 'ParamAngleX', name: 'Turn', min: -30, max: 30, default: 0 }],
    textures: [{ source: painting }],
    parts: [{ id: 'base', width: 512, height: 640, order: 0, color: [1, 1, 1, 1],
      transform: { x: 0, y: 0 }, texture: { index: 0, uv: { x: 0, y: 0, width: 1, height: 1 } } }],
  }))
  worker('finish', 'a.layers.json', 'a.iki')
  await p.waitForSelector('#acceptRig')
  // The studio collects the delivery by itself. The message stays until someone looks.
  assert.equal(await p.title(), '● Delivery ready · ' + title)
  assert.deepEqual(await p.evaluate(() => window.sent), ['Delivery ready · Notice'])
  await p.evaluate(() => window.dispatchEvent(new Event('focus')))
  assert.equal(await p.title(), title)
  // The library opens as usual when the saved choice cannot be read.
  await p.addInitScript(() => {
    const { getItem } = Storage.prototype
    Storage.prototype.getItem = function (key) {
      if (key === 'kanadeus-notify') throw new DOMException('Blocked', 'SecurityError')
      return getItem.call(this, key)
    }
  })
  await p.reload()
  await p.waitForSelector('#acceptRig')
  await p.close()
  console.log('PASS · a client in another window learns about deliveries and pauses')
}
