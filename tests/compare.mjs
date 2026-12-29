// An earlier take on the left has to show the same moment as the take on the right.
import assert from 'node:assert/strict'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { importRig, openReview, slidingRig } from './scene.mjs'

// Sideways shift of the test shape, in pixels of its 512 px canvas.
async function shift(p, selector) {
  const box = await p.locator(selector).boundingBox()
  const image = await loadImage(await p.screenshot({ clip: box }))
  const ctx = createCanvas(image.width, image.height).getContext('2d')
  ctx.drawImage(image, 0, 0)
  const { data } = ctx.getImageData(0, 0, image.width, image.height)
  let sum = 0, count = 0
  for (let i = 0; i < data.length; i += 4)
    if (Math.abs(data[i] - 184) + Math.abs(data[i + 1] - 103) + Math.abs(data[i + 2] - 69) < 24) {
      sum += (i / 4) % image.width
      count++
    }
  assert.ok(count > 2000, selector + ' should show the test shape')
  return ((sum / count + 0.5) / image.width - 0.5) * 512
}
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 5, actual + ' should be near ' + expected)

export async function checkCompare(p, png) {
  await openReview(p, png)
  await importRig(p, slidingRig(png, 80), 'first.iki')
  await p.click('#pair')
  assert.equal(await p.isVisible('#peerTake'), false, 'One take leaves nothing to choose')
  assert.equal(await p.innerText('#peerLabel'), 'Original')
  await importRig(p, slidingRig(png, -80), 'second.iki')
  assert.deepEqual(await p.locator('#peerTake option').allTextContents(), ['Original', 'Rig 1 · first.iki'])
  assert.ok(await p.isVisible('#peer'), 'The original stays the default')

  const ready = () => p.waitForFunction(() => {
    const { hidden, style } = document.querySelector('#peerLive')
    return !hidden && !style.visibility
  })
  await p.selectOption('#peerTake', { label: 'Rig 1 · first.iki' })
  await ready()
  assert.equal(await p.innerText('#takeLabel'), 'Rig 2 · second.iki')
  near(await shift(p, '#peerLive'), 0)
  await p.fill('#scrub', '5')
  near(await shift(p, '#peerLive'), 80)
  near(await shift(p, '#live'), -80)
  await p.clock.install()
  await p.clock.pauseAt(Date.now() + 60000)
  await p.fill('#scrub', '0')
  await p.click('#play')
  await p.clock.runFor(2500)
  await p.click('#play')
  const played = await shift(p, '#peerLive')
  assert.ok(played > 30, 'Both takes should play')
  near(await shift(p, '#live'), -played)
  await p.click('#rest')
  near(await shift(p, '#peerLive'), 0)

  // Idle motion would move only one of the two rigs.
  assert.ok(await p.isDisabled('#idle'))
  assert.match(await p.getAttribute('#idle', 'title'), /off while you compare two rigs/)
  await p.click('#inspectRig')
  assert.ok(await p.isDisabled('#holdPose'))
  assert.match(await p.innerText('#labHint'), /The sliders move both rigs/)
  await p.fill('[data-control="ParamAngleX"]', '15')
  near(await shift(p, '#peerLive'), 40)
  near(await shift(p, '#live'), -40)
  await p.click('#resetPose')
  near(await shift(p, '#peerLive'), 0)
  await p.click('#leaveLab')
  // Another take on the right does not start it either.
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await importRig(p, slidingRig(png, 40), 'third.iki')
  assert.equal(await p.inputValue('#peerTake'), await p.locator('#take option').nth(1).getAttribute('value'))
  assert.equal(await p.getAttribute('#idle', 'aria-pressed'), 'false')
  assert.ok(await p.isDisabled('#idle'))
  await p.selectOption('#peerTake', { label: 'Original' })
  await p.click('#idle')
  assert.equal(await p.getAttribute('#idle', 'aria-pressed'), 'true', 'It works again beside the original')
  await p.selectOption('#peerTake', { label: 'Rig 1 · first.iki' })
  assert.equal(await p.getAttribute('#idle', 'aria-pressed'), 'false')
  await p.emulateMedia({ reducedMotion: 'reduce' })
  await p.selectOption('#take', { label: 'Rig 2 · second.iki' })
  await p.waitForFunction(() => document.querySelector('#sceneTitle').textContent === 'second.iki')

  // The left view cannot repeat the take on the right.
  await p.fill('#scrub', '5')
  await p.selectOption('#take', { label: 'Rig 1 · first.iki' })
  await p.waitForFunction(() => document.querySelector('#sceneTitle').textContent === 'first.iki')
  assert.ok(await p.isVisible('#peer'))
  await p.selectOption('#peerTake', { label: 'Rig 2 · second.iki' })
  await ready()
  near(await shift(p, '#peerLive'), -(await shift(p, '#live')))
  await p.click('#pair')
  assert.equal(await p.isVisible('#peerPane'), false)
  await p.close()
  console.log('PASS · an earlier take plays in sync beside the current one')
}
