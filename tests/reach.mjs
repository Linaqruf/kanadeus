// A note can cover a stretch of the scene and point in a direction.
import assert from 'node:assert/strict'
import { importRig, openReview, slidingRig } from './scene.mjs'

export async function checkReach(p, png) {
  await openReview(p, png)
  assert.equal(await p.isVisible('#reach'), false)
  await importRig(p, slidingRig(png), 'shape.iki')
  const tap = async (x, y) => {
    const box = await p.locator('#art').boundingBox()
    await p.mouse.click(box.x + box.width * x, box.y + box.height * y)
  }
  const anchor = () => p.innerText('#anchor')

  await p.fill('#scrub', '2')
  await tap(0.3, 0.6)
  await p.fill('#note', 'Swing over and settle later')
  // The end has to come after the pinned moment.
  await p.click('#endAt')
  assert.match(await p.textContent('#toast'), /past 2\.00 s/)
  await p.fill('#scrub', '4.5')
  await p.click('#endAt')
  assert.match(await anchor(), /2\.00 s to 4\.50 s/)

  // One step of the slider after the pin is enough, at every point of the scene.
  const refused = await p.evaluate(async () => {
    const $ = (s) => document.querySelector(s)
    const move = (hundredths) => {
      $('#scrub').value = (hundredths / 100).toFixed(2)
      $('#scrub').dispatchEvent(new Event('input'))
    }
    const wrong = []
    const { left, top, width, height } = $('#art').getBoundingClientRect()
    const at = { bubbles: true, isPrimary: true, pointerId: 1, clientX: left + width * 0.3, clientY: top + height * 0.6 }
    for (let start = 0; start < 1000; start += 7) {
      // Each step draws the rig. Let a computer without graphics hardware keep up.
      await new Promise(requestAnimationFrame)
      move(start)
      for (const type of ['pointerdown', 'pointerup']) $('#art').dispatchEvent(new PointerEvent(type, at))
      move(start + 1)
      $('#endAt').click()
      const expected = (start / 100).toFixed(2) + ' s to ' + ((start + 1) / 100).toFixed(2) + ' s'
      if (!$('#anchor').textContent.includes(expected)) wrong.push(expected)
    }
    return wrong
  })
  assert.deepEqual(refused, [], 'The first step after the pin counts')

  // Placing the arrow returns to the pinned moment and keeps the pin.
  await p.fill('#scrub', '2')
  await tap(0.3, 0.6)
  await p.fill('#scrub', '4.5')
  await p.click('#endAt')
  await p.click('#arrowTo')
  assert.equal(await p.inputValue('#scrub'), '2')
  assert.match(await anchor(), /where the arrow should point/)
  await p.click('#arrowTo')
  assert.equal(await p.innerText('#arrowTo'), 'Add arrow', 'A second click cancels')
  await p.click('#arrowTo')
  await tap(0.7, 0.3)
  assert.match(await anchor(), /30%, 60% · Arrow to 70%, 30%/)
  assert.equal(await p.innerText('#arrowTo'), 'Remove arrow')
  assert.equal(await p.inputValue('#note'), 'Swing over and settle later')
  assert.ok(await p.isVisible('#arrow'))
  await p.fill('#scrub', '3')
  assert.equal(await p.isVisible('#arrow'), false, 'The arrow belongs to the pinned frame')
  await p.click('#post')

  // The keyboard does the same: arrow keys move the target, Enter sets it.
  await p.fill('#scrub', '6')
  await tap(0.5, 0.5)
  await p.fill('#note', 'Look up here')
  await p.focus('#arrowTo')
  await p.keyboard.press('Enter')
  await p.waitForFunction(() => document.activeElement.id === 'sheet')
  for (let i = 0; i < 5; i++) await p.keyboard.press('ArrowUp')
  await p.keyboard.press('Enter')
  assert.match(await anchor(), /6\.00 s · 50%, 50% · Arrow to 50%, [34]\d%/)
  await p.click('#post')

  // Both notes survive a reload and reach the agent with a marked picture.
  await p.waitForFunction(() => document.querySelector('#saveState').textContent === 'Draft saved locally')
  await p.reload()
  await p.locator('.entry').filter({ hasText: 'Swing over' }).getByText('Jump to frame').click()
  assert.ok(await p.isVisible('#arrow'))
  await p.locator('#rail').evaluate((el) => { el.scrollTop = 0 })
  await p.click('#brief')
  const request = await p.inputValue('[aria-label="Agent instructions"]')
  assert.match(request, /Two times mark a stretch.*An arrow shows the direction/)
  const notes = new Map(JSON.parse(request.slice(request.lastIndexOf('\n[') + 1)).map((n) => [n.number, n]))
  assert.match(notes.get(1).location, /2\.00 s to 4\.50 s · 30%, 60% · Arrow to 70%, 30%/)
  // The arrow has a white outline. Neither the shape nor the background is white.
  const drawn = await p.locator('.proofNote img').last().evaluate(async (img) => {
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = img.naturalWidth
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    // The picture is centered between the pin and the target.
    const { data } = ctx.getImageData(canvas.width / 2 - 8, canvas.width / 2 - 8, 16, 16)
    let white = 0
    for (let i = 0; i < data.length; i += 4) if (Math.min(data[i], data[i + 1], data[i + 2]) > 245) white++
    return white
  })
  assert.ok(drawn > 10, 'The marked picture shows the arrow')

  // The draft belongs to the first take. In another one the time cannot fit, whatever the playhead says.
  await p.click('#close')
  await p.fill('#scrub', '2')
  await tap(0.3, 0.6)
  await p.fill('#note', 'Settle later')
  await importRig(p, slidingRig(png, 40), 'second.iki')
  await p.fill('#scrub', '6')
  await p.click('#endAt')
  assert.match(await p.textContent('#toast'), /pinned to shape\.iki.*Show draft/)
  await p.click('#returnPin')
  await p.waitForFunction(() => document.querySelector('#sceneTitle').textContent === 'shape.iki')
  await p.fill('#scrub', '6')
  await p.click('#endAt')
  assert.match(await anchor(), /2\.00 s to 6\.00 s/)
  await p.close()
  console.log('PASS · a note covers a stretch of the scene and points in a direction')
}
