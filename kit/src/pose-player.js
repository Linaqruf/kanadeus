// This runs in a fresh tab. It draws one pose straight into a crop, never a reduced picture.
import { IkiPlayer } from '@ikijs/engine'
import { loadIkiModel } from '@ikijs/format'

const rigs = {}
window.openPose = async (key, source) => {
  const rig = loadIkiModel(source)
  if (!rig.textures.length || rig.textures.some((t) => !/^data:image\/png;base64,/i.test(t.source)))
    throw Error('Posing requires embedded PNG artwork.')
  const view = Object.assign(document.createElement('canvas'), { width: 16, height: 16 })
  document.body.append(view)
  const player = new IkiPlayer(view)
  const load = await player.load(rig)
  if (load.superseded || load.failedTextures.length) throw Error('The model did not load all its textures.')
  rigs[key] = { rig, player, view }
}
// The view is centered on the canvas and counts upward, so the crop centre is mirrored.
window.shotPose = (key, values, [x, y, w, h], width, height) => {
  const { rig, player, view } = rigs[key]
  view.style.cssText = 'display:block;width:' + width + 'px;height:' + height + 'px'
  // Every control not named goes back to its default, or the cell before it would leak in.
  for (const p of rig.parameters) player.setParameter(p.id, values[p.id] ?? p.default)
  player.setView({ x: x + w / 2 - rig.canvas.width / 2, y: rig.canvas.height / 2 - y - h / 2, width: w, height: h })
  player.renderFrame()
  if (view.width !== width || view.height !== height) throw Error('The browser did not give a ' + width + 'x' + height + ' drawing surface.')
  return view.toDataURL('image/png').split(',')[1]
}
