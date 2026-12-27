// The saved file has to hold every frame of the scene and play elsewhere.
import assert from 'node:assert/strict'
import fs from 'node:fs'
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
export async function checkVideo(p, png) {
  await openReview(p, png)
  assert.equal(await p.getByText('Save scene as video (.mp4)').count(), 0)
  await importRig(p, slidingRig(png), 'shape.iki')
  // Software rendering paints a small window faster.
  await p.setViewportSize({ width: 640, height: 520 })
  await p.fill('#scrub', '3')
  const save = async () => {
    await p.click('#download')
    await p.getByText('Save scene as video (.mp4)').click()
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
  // Some browsers offer H.264 and then fail. The scene still has to save.
  // The fallback encodes slowly without graphics hardware, so use a small rig.
  const small = slidingRig(png, 20)
  small.canvas = { width: 128, height: 160 }
  Object.assign(small.parts[0], small.canvas)
  await importRig(p, small, 'small.iki')
  await p.fill('#scrub', '3')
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
