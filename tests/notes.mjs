// After a revision the client settles each earlier note against the new take.
import assert from 'node:assert/strict'
import { importRig, openReview, slidingRig } from './scene.mjs'

export async function checkNotes(p, png) {
  const rail = () => p.locator('#rail').evaluate((el) => { el.scrollTop = 0 })
  const entry = (text) => p.locator('.entry').filter({ hasText: text })
  async function note(seconds, text) {
    await p.fill('#scrub', String(seconds))
    await p.click('#art')
    await p.fill('#note', text)
    await p.click('#post')
  }
  // Reading the request as text counts as sending it, as in the studio.
  async function send() {
    await rail()
    await p.click('#brief')
    const request = await p.inputValue('[aria-label="Agent instructions"]')
    await p.locator('#content').getByText('Save brief.txt', { exact: true }).evaluate((el) => el.click())
    await p.click('#close')
    const list = request.slice(request.lastIndexOf('\n[') + 1)
    return new Map(JSON.parse(list).map((n) => [n.number, n]))
  }
  await openReview(p, png)
  await importRig(p, slidingRig(png), 'first.iki')
  await note(2, 'Slower at the start')
  await note(5, 'Hold the far end')
  await note(8, 'Softer stop')
  assert.equal(await p.locator('.noteCheck').count(), 0)
  assert.equal((await send()).get(1).status, undefined)

  await importRig(p, slidingRig(png, 40), 'second.iki')
  assert.equal(await p.innerText('#noteCount'), '(3 · 3 to check)')
  assert.match(await p.innerText('#summary'), /Mark each one as fixed or still open/)
  // Look at the same moment and spot in the new take, not in the old one.
  await entry('Hold the far end').getByText('See it in the new take').click()
  assert.equal(await p.innerText('#sceneTitle'), 'second.iki')
  assert.equal(await p.inputValue('#scrub'), '5')
  assert.equal(await p.innerText('#pin'), '2')
  await entry('Slower at the start').getByRole('button', { name: 'Fixed', exact: true }).click()
  await entry('Hold the far end').getByText('Still open', { exact: true }).click()
  assert.equal(await p.innerText('#noteCount'), '(3 · 1 to check)')
  assert.equal(await p.innerText('#brief'), 'Return with notes')

  const sent = await send()
  assert.match(sent.get(1).status, /Fixed and confirmed/)
  assert.match(sent.get(2).status, /still open.*Repair it now/)
  assert.match(sent.get(3).status, /Earlier context only/)
  await p.reload()
  await p.waitForSelector('.entry.fixed')

  // The next take has to answer the open note again. A fixed one stays settled.
  await importRig(p, slidingRig(png, 20), 'third.iki')
  assert.equal(await p.innerText('#noteCount'), '(3 · 2 to check)')
  assert.ok(await entry('Hold the far end').getByText('Still open', { exact: true }).isVisible())
  await entry('Slower at the start').getByText('Reopen').click()
  assert.match((await send()).get(1).status, /still open/)

  // A note on the original is about the character too, so it opens on the latest rig.
  await p.click('#original')
  await p.locator('#art').click({ position: { x: 60, y: 90 } })
  const place = () => p.locator('#pin').evaluate(({ style }) => style.left + ' ' + style.top)
  const pinned = await place()
  await p.fill('#note', 'Keep this collar')
  await p.click('#post')
  await send()
  await importRig(p, slidingRig(png, 30), 'fourth.iki')
  await p.selectOption('#take', { label: 'Rig 1 · first.iki' })
  await p.waitForFunction(() => document.querySelector('#sceneTitle').textContent === 'first.iki')
  await entry('Keep this collar').getByText('See it in the new take').click()
  await p.waitForFunction(() => document.querySelector('#sceneTitle').textContent === 'fourth.iki')
  assert.ok(await p.isVisible('#pin'))
  assert.equal(await p.innerText('#pin'), '4')
  assert.equal(await place(), pinned, 'The pin stays on the same spot')
  await p.close()
  console.log('PASS · earlier notes can be settled or sent again after a new take')
}
