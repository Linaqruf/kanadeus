// Speed and loop change how a scene is watched, never what is saved.
import assert from 'node:assert/strict'

export async function checkPace(p, png) {
  const texture = 'data:image/png;base64,' + png.toString('base64')
  const keys = [[0, 0], [5, 10], [10, 0]]
  const rig = {
    version: 1, name: 'Shape', canvas: { width: 512, height: 640 },
    parameters: [{ id: 'ParamAngleX', name: 'Turn', min: -30, max: 30, default: 0 }],
    textures: [{ source: texture }],
    parts: [{ id: 'base', width: 512, height: 640, order: 0, color: [1, 1, 1, 1], transform: { x: 0, y: 0 },
      texture: { index: 0, uv: { x: 0, y: 0, width: 1, height: 1 } } }],
    motions: { Rehearsal: [{ description: 'Test scene', duration: 10, fadeIn: 0, fadeOut: 0,
      curves: [{ parameter: 'ParamAngleX', interpolation: 'linear', keys }] }] },
  }
  await p.setInputFiles('#inputArt', { name: 'Test shape.png', mimeType: 'image/png', buffer: png })
  await p.waitForSelector('#loaded')
  await p.click('#prepare')
  await p.waitForSelector('#modal[open]')
  await p.keyboard.press('Escape')
  await p.setInputFiles('#inputProof', { name: 'shape.iki', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(rig)) })
  await p.waitForFunction(() => document.querySelector('#type').textContent === 'Your scene')
  const time = async () => Number(await p.inputValue('#scrub'))
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.06, actual + ' should be near ' + expected)
  // Frames only pass inside runFor, however busy the machine is.
  await p.clock.install()
  await p.clock.pauseAt(Date.now() + 60000)
  async function play(from, ms) {
    await p.fill('#scrub', String(from))
    await p.click('#play')
    await p.clock.runFor(ms)
    const at = await time()
    await p.click('#play')
    return at
  }
  near(await play(1, 1000), 2)
  await p.click('#pace')
  await p.click('[data-speed="0.25"]')
  near(await play(1, 2000), 1.5)
  assert.equal(await p.innerText('#pace'), '¼×')
  await p.click('[data-speed="1"]')

  await p.fill('#scrub', '3.4')
  await p.click('#loopFrom')
  await p.fill('#scrub', '5.2')
  await p.click('#loopTo')
  assert.equal(await p.innerText('#loopRange'), '0:03.40 – 0:05.20')
  near(await play(4.8, 1000), 4)
  near(await play(8, 500), 3.9)
  // An end before the start keeps the edge that was just chosen.
  await p.fill('#scrub', '2')
  await p.click('#loopTo')
  assert.equal(await p.innerText('#loopRange'), '0:00.00 – 0:02.00')
  await p.click('#loopClear')
  assert.equal(await p.innerText('#loopRange'), 'Whole scene')
  near(await play(9.8, 1000), 0.8)

  // A note taken in slow motion keeps the time in the scene.
  await p.click('[data-speed="0.5"]')
  const at = await play(6, 1000)
  near(at, 6.5)
  await p.click('#art')
  assert.equal(await p.isVisible('#paceMenu'), false)
  await p.fill('#note', 'Ears first')
  await p.click('#post')
  assert.ok((await p.innerText('.entry')).includes(at.toFixed(2) + ' s'))
  await p.close()
  console.log('PASS · slow motion and a repeated section keep the times in notes intact')
}
