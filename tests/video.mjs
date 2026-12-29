// The saved file has to hold every frame of the scene and play elsewhere.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createCanvas } from '@napi-rs/canvas'
import { importRig, openReview, slidingRig } from './scene.mjs'

// Find a box by its path, for example moov/trak/mdia/mdhd.
function box(data, path) {
  const [name, ...rest] = path.split('/')
  for (let at = 0; at + 8 <= data.length; ) {
    const size = data.readUInt32BE(at)
    assert.ok(size >= 8 && at + size <= data.length, 'Broken box in ' + path)
    if (data.toString('latin1', at + 4, at + 8) === name) {
      const body = data.subarray(at + 8, at + size)
      return rest.length ? box(body, rest.join('/')) : body
    }
    at += size
  }
  assert.fail('Missing ' + path)
}
const idle = (p) => p.waitForSelector('main:not([inert])', { state: 'attached' })
async function check(p, save, codec, scale = 1) {
  const [file] = await Promise.all([p.waitForEvent('download', { timeout: 180000 }), save()])
  assert.equal(file.suggestedFilename(), 'Test shape.mp4')
  await idle(p)
  assert.equal(await p.isVisible('#modal'), false)
  assert.equal(await p.inputValue('#scrub'), '3')
  const data = fs.readFileSync(await file.path())
  const time = box(data, 'moov/trak/mdia/mdhd')
  assert.deepEqual([time.readUInt32BE(12), time.readUInt32BE(16)], [60, 600])
  assert.equal(box(data, 'moov/trak/mdia/minf/stbl/stsz').readUInt32BE(8), 600)
  assert.equal(box(data, 'moov/trak/mdia/minf/stbl/stsd').toString('latin1', 12, 16), codec)
  assert.ok(data.indexOf('moov') < data.indexOf('mdat'), 'The index comes first')

  // Decode it again and look for the shape halfway through the scene.
  const seen = await p.evaluate(async ({ base64, scale }) => {
    const video = document.createElement('video')
    video.muted = true
    video.src = 'data:video/mp4;base64,' + base64
    await new Promise((resolve, reject) => {
      video.onloadeddata = resolve
      video.onerror = () => reject(Error(video.error.message))
    })
    video.currentTime = 5
    await new Promise((resolve) => { video.onseeked = resolve })
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d')
    ctx.drawImage(video, 0, 0)
    const at = (x) => Array.from(ctx.getImageData(x * scale, 300 * scale, 1, 1).data.slice(0, 3))
    // At rest the shape covers 90 to 422. Here it has moved 80 to the right.
    return { size: [canvas.width, canvas.height], duration: video.duration, before: at(150), inside: at(190), after: at(490) }
  }, { base64: data.toString('base64'), scale })
  assert.deepEqual(seen.size, [512 * scale, 640 * scale])
  assert.ok(Math.abs(seen.duration - 10) < 0.02)
  const near = (actual, expected) =>
    assert.ok(actual.every((v, i) => Math.abs(v - expected[i]) < 12), actual + ' should be near ' + expected)
  near(seen.before, [237, 242, 236])
  near(seen.inside, [184, 103, 69])
  near(seen.after, [184, 103, 69])
}
// Thin lines show whether a frame was enlarged from a smaller picture.
function lines() {
  const c = createCanvas(512, 640), g = c.getContext('2d')
  g.fillStyle = '#b86745'
  for (let x = 0; x < 512; x += 4) g.fillRect(x, 0, 2, 640)
  return c.toBuffer('image/png')
}
const saveButton = 'Save scene as video (.mp4)'
// Returns part of the first frame that goes into the video, then cancels.
async function firstFrame(p, width, height) {
  await p.setViewportSize({ width, height })
  await p.evaluate(() => {
    const { encode } = VideoEncoder.prototype
    window.seen = null
    let calls = 0
    VideoEncoder.prototype.encode = function (frame, options) {
      // The first call only asks whether the browser can encode at all.
      if (++calls === 2) {
        VideoEncoder.prototype.encode = encode
        const ctx = new OffscreenCanvas(frame.displayWidth, frame.displayHeight).getContext('2d')
        ctx.drawImage(frame, 0, 0)
        window.seen = [frame.displayWidth, frame.displayHeight, ...ctx.getImageData(100, 300, 64, 1).data]
      }
      return encode.call(this, frame, options)
    }
  })
  await p.click('#download')
  await p.getByText(saveButton).click()
  await p.waitForFunction(() => window.seen)
  await p.getByText('Cancel', { exact: true }).click()
  await idle(p)
  return p.evaluate(() => window.seen)
}
// The artist's work preview may be open on the desk. The video still shows the chosen take.
export async function checkVideoTake(p) {
  const take = await p.innerText('#sceneTitle')
  const size = p.viewportSize()
  const chosen = await firstFrame(p, size.width, size.height)
  await p.locator('.sample').last().click()
  await p.waitForFunction((take) => document.querySelector('#sceneTitle').textContent !== take, take)
  assert.deepEqual(await firstFrame(p, size.width, size.height), chosen, 'The video belongs to the chosen take')
  assert.equal(await p.innerText('#sceneTitle'), take)
}
export async function checkVideo(p, png) {
  await openReview(p, png)
  assert.equal(await p.getByText(saveButton).count(), 0)
  await importRig(p, slidingRig(png), 'shape.iki')
  // Software rendering paints a small window faster.
  await p.setViewportSize({ width: 640, height: 520 })
  await p.fill('#scrub', '3')
  const save = async () => {
    await p.click('#download')
    await p.getByText(saveButton).click()
  }

  // Cancel leaves the review as it was and saves nothing.
  let downloads = 0
  p.on('download', () => downloads++)
  await save()
  await p.waitForFunction(() => document.querySelector('#content progress')?.value > 0)
  await p.getByText('Cancel', { exact: true }).click()
  await idle(p)
  assert.equal(await p.inputValue('#scrub'), '3')
  assert.equal(downloads, 0)

  await check(p, save, 'avc1')
  // The size of the window decides nothing about the picture in the file.
  await importRig(p, slidingRig(lines(), 0), 'lines.iki')
  await p.fill('#scrub', '3')
  const narrow = await firstFrame(p, 720, 600),
    wide = await firstFrame(p, 1920, 1200)
  assert.deepEqual(narrow, wide, 'Both windows save the same frame')
  const red = wide.slice(2).filter((_, i) => i % 4 === 2)
  assert.ok(Math.max(...red) - Math.min(...red) > 120, 'The thin lines stay apart')
  await p.setViewportSize({ width: 640, height: 520 })
  // Some browsers offer H.264 and then fail. The scene still has to save.
  // The fallback encodes slowly without graphics hardware, so use a small rig.
  const small = slidingRig(png, 20)
  small.canvas = { width: 128, height: 160 }
  Object.assign(small.parts[0], small.canvas)
  await importRig(p, small, 'small.iki')
  await p.fill('#scrub', '3')

  // The last step can take a while on a slow encoder. Cancel works there too.
  await p.evaluate(() => {
    const { flush } = VideoEncoder.prototype
    let calls = 0
    VideoEncoder.prototype.flush = async function () {
      if (++calls === 2) {
        VideoEncoder.prototype.flush = flush
        window.waiting = true
        await new Promise((resolve) => { window.release = resolve })
      }
      if (this.state === 'configured') return flush.call(this)
    }
  })
  downloads = 0
  await p.evaluate(() => { document.querySelector('#toast').textContent = '' })
  await save()
  await p.waitForFunction(() => window.waiting, null, { timeout: 60000 })
  await p.getByText('Cancel', { exact: true }).click()
  await idle(p)
  await p.evaluate(() => {
    window.release()
    return new Promise((resolve) => setTimeout(resolve, 300))
  })
  assert.equal(downloads, 0, 'Nothing is saved after Cancel')
  assert.doesNotMatch(await p.textContent('#toast'), /Video saved/)

  await p.evaluate(() => {
    const { encode, configure } = VideoEncoder.prototype
    VideoEncoder.prototype.configure = function (config) {
      this.refuse = config.codec.startsWith('avc')
      configure.call(this, config)
    }
    VideoEncoder.prototype.encode = function (...args) {
      if (this.refuse) throw new DOMException('The given encoding is not supported.', 'EncodingError')
      encode.apply(this, args)
    }
  })
  await check(p, save, 'vp09', 0.25)
  assert.match(await p.textContent('#toast'), /save it again in Chrome or Edge/)

  await p.evaluate(() => { delete window.VideoEncoder })
  await save()
  await p.waitForFunction(() => document.querySelector('#toast').textContent.includes('cannot save video'))
  assert.equal(await p.isVisible('#modal'), false)
  await p.close()
  console.log('PASS · the scene saves as a complete video and can be cancelled')
}
