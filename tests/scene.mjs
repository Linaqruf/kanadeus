// A commission with rigs that slide sideways and back within ten seconds.
// The distance tells two takes apart in a screenshot.
export function slidingRig(png, distance = 80) {
  return {
    version: 1, name: 'Shape', canvas: { width: 512, height: 640 },
    parameters: [{ id: 'ParamAngleX', name: 'Turn', min: -30, max: 30, default: 0 }],
    textures: [{ source: 'data:image/png;base64,' + png.toString('base64') }],
    parts: [{ id: 'base', width: 512, height: 640, order: 0, color: [1, 1, 1, 1], transform: { x: 0, y: 0 },
      bindings: [{ parameter: 'ParamAngleX', channel: 'translateX', from: -distance, to: distance }],
      texture: { index: 0, uv: { x: 0, y: 0, width: 1, height: 1 } } }],
    motions: { Rehearsal: [{ description: 'Test scene', duration: 10, fadeIn: 0, fadeOut: 0,
      curves: [{ parameter: 'ParamAngleX', interpolation: 'linear', keys: [[0, 0], [5, 30], [10, 0]] }] }] },
  }
}
export async function importRig(p, rig, name) {
  await p.setInputFiles('#inputProof', { name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(rig)) })
  await p.waitForFunction((name) => document.querySelector('#sceneTitle').textContent === name, name)
}
export async function openReview(p, png) {
  await p.setInputFiles('#inputArt', { name: 'Test shape.png', mimeType: 'image/png', buffer: png })
  await p.waitForSelector('#loaded')
  await p.fill('#direction', 'Slide over and come back.')
  await p.click('#prepare')
  await p.waitForSelector('#modal[open]')
  await p.keyboard.press('Escape')
}
