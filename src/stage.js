import { IkiPlayer } from '@ikijs/engine'
import { loadIkiModel } from '@ikijs/format'
import { pacing } from './pace.js'
import { poseAt, duration } from '../kit/src/acting.js'
import { message } from './ui.js'
import { rehearse, showHairShade } from '../kit/src/dynamics.js'
import { rigPreview } from './rig-preview.js'
import { showNote } from './ui.js'
const $ = (id) => document.getElementById(id)
const el = $('live'),
  sheet = $('sheet'),
  art = $('art'),
  still = $('still')
const playerSize = 2160
const takes = new Map()
const aim = $('aim'),
  pane = $('takePane'),
  peer = $('peer'),
  peerLive = $('peerLive')
const pairSpace = matchMedia('(min-width: 970px) and (min-height: 511px)')
export const isPaired = () => !$('peerPane').hidden
// The left view shows the original or another take. A rig there runs on the
// same clock, physics setting and rest pose as the one under review.
let peerAsset = null,
  peerPlayer,
  peerRig = null
export function pair(asset, left = '', right = '') {
  const paired = !!asset && pairSpace.matches
  $('peerPane').hidden = $('takeLabel').hidden = !paired
  sheet.classList.toggle('paired', paired)
  $('pair').setAttribute('aria-pressed', paired)
  const changed = paired && asset.id !== peerAsset?.id
  if (!paired || changed) peerRig = null
  peerAsset = paired ? asset : null
  if (paired) {
    split(null)
    $('peerLabel').textContent = left
    $('takeLabel').textContent = right
    const rig = asset.kind === 'rig'
    peer.hidden = rig
    peerLive.hidden = !rig
    if (!rig) peer.src = asset.data
    else {
      // Compare both rigs from the same rest pose.
      if (live.running()) reset()
      if (changed) loadPeer(asset)
    }
  }
  live.lock(paired && asset.kind === 'rig')
  syncShade()
  if (mode === 'manual') fit()
  else framing(mode)
}
async function loadPeer(asset) {
  peerLive.style.visibility = 'hidden'
  try {
    const parsed = loadIkiModel(asset.data)
    const scene = rehearse(parsed, poseAt, duration)
    peerPlayer ??= new IkiPlayer(peerLive)
    const r = await peerPlayer.load(parsed)
    if (r.superseded || peerAsset !== asset) return
    if (r.failedTextures.length) throw Error('Could not load the rig textures.')
    canvasSize(peerLive, asset)
    showHairShade(parsed, shaded)
    peerRig = { model: parsed, pose: scene }
    syncShade()
    if (live.inspecting()) mirrorPose()
    else syncPeer()
    peerLive.style.visibility = ''
  } catch (e) {
    if (peerAsset === asset) message(e.message)
  }
}
function syncPeer() {
  if (peerRig) show(peerPlayer, peerRig.model, neutral ? {} : peerRig.pose(seconds, simulate))
}
// While the client moves a slider, both rigs take the same pose.
function mirrorPose() {
  if (!peerRig) return
  const held = model.parameters.map((p) => [p.id.slice(5), engine.getParameter(p.id)])
  show(peerPlayer, peerRig.model, Object.fromEntries(held))
}
pairSpace.onchange = () => {
  if (isPaired()) $('pair').click()
}

let engine,
  active,
  model,
  pose,
  playing = false,
  seconds = 0,
  prev = 0,
  neutral = true,
  simulate = true
export const hasScene = () => current?.kind === 'rig' && !!pose?.client
const slider = $('divider'),
  curtain = $('curtain')
let bounds = null
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const live = rigPreview(updatePin, mirrorPose)
export const dismissInspector = live.dismiss
const pace = pacing(() => seconds)
let zoom = 1,
  cx = 0.5,
  cy = 0.5,
  drag = null,
  current = null,
  placed,
  mode = 'full'
// Pins stay in the shared comparison frame, including on older projects.
// A returned portrait can occupy only part of it, e.g. a square head crop.
function contentSize(asset, frame) {
  if (!asset || !frame) return { w: 1, h: 1 }
  const ratio = (asset.width * frame.height) / (asset.height * frame.width)
  return { w: Math.min(1, ratio), h: Math.min(1, 1 / ratio) }
}
function fitMedia() {
  // Give the renderer its own canvas bounds. A swinging lock must stop at
  // the export edge, even inside a taller comparison frame.
  const { w, h } = contentSize(current, bounds)
  for (const node of [still, el, curtain]) {
    Object.assign(node.style, {
      width: w * 100 + '%',
      height: h * 100 + '%',
      left: (1 - w) * 50 + '%',
      top: (1 - h) * 50 + '%',
    })
  }
}
export function artworkPoint(pin, asset, frame) {
  const { w, h } = contentSize(asset, frame)
  return {
    x: limit(0.5 + (pin.x - 0.5) / w, 0, 1),
    y: limit(0.5 + (pin.y - 0.5) / h, 0, 1),
  }
}
export function position() {
  // The full portrait at this desk size, independent of the client's detail zoom.
  const viewHeight = Math.round(
    (art.getBoundingClientRect().height * contentSize(current, bounds).h) / zoom
  )
  return {
    zoom,
    cx,
    cy,
    seconds,
    neutral,
    mode,
    paired: isPaired(),
    ...(viewHeight > 0 ? { viewHeight } : {}),
    ...(current?.kind === 'rig' && !simulate ? { physics: false } : {}),
  }
}
function syncPhysics() {
  const b = $('physics')
  b.hidden = current?.kind !== 'rig' || !pose?.outputs || $('review').hidden
  b.setAttribute('aria-pressed', String(simulate))
  b.title = simulate ? 'Compare without simulated motion' : 'Restore simulated motion at this time'
}
$('physics').onclick = () => {
  simulate = !simulate
  live.attach(model, engine, simulate)
  if (live.running()) live.start()
  syncPhysics()
  if (!neutral) seek(seconds)
  else updatePin()
}
// The client can judge a rig without the shadow of the fringe. The choice holds for every moment, every take
// and both sides of a comparison.
let shaded = true
const shadeRigs = () =>
  [current?.kind === 'rig' && model, peerRig?.model].filter((m) => m && m.parameters.some((p) => p.id === 'ParamHairShade'))
function syncShade() {
  const b = $('hairShade'),
    shade = shadeRigs().length
  b.hidden = !shade || $('review').hidden
  b.setAttribute('aria-pressed', String(shaded))
  b.title = shaded ? 'Compare without the shadow of the fringe' : 'Show the shadow of the fringe'
}
$('hairShade').onclick = () => {
  shaded = !shaded
  for (const rig of shadeRigs()) showHairShade(rig, shaded)
  if (current.kind === 'rig') engine.renderFrame()
  if (peerRig) peerPlayer.renderFrame()
  syncShade()
}
export function restorePose(p) {
  if (!p) return
  mode = p.mode || 'manual'
  zoom = Math.min(7, Math.max(1, p.zoom))
  cx = p.cx
  cy = p.cy
  stop()
  if (current?.kind === 'rig') {
    simulate = !pose.outputs || p.physics !== false
    live.attach(model, engine, simulate)
    syncPhysics()
    p.neutral ? reset() : seek(p.seconds)
  }
  fit()
}
export function setPin(pin) {
  placed = pin
  updatePin()
}
// Start outside the ring around the pin and finish with a head at the target.
function arrowPath(x, y, toX, toY, gap, head) {
  const angle = Math.atan2(toY - y, toX - x),
    start = Math.min(gap, Math.hypot(toX - x, toY - y) / 2)
  const point = (x, y, turn, length) => [x + Math.cos(turn) * length, y + Math.sin(turn) * length].join(' ')
  const tip = toX + ' ' + toY
  return (
    'M' + point(x, y, angle, start) + 'L' + tip +
    'M' + point(toX, toY, angle + 2.6, head) + 'L' + tip + 'L' + point(toX, toY, angle - 2.6, head)
  )
}
function updatePin() {
  const dot = $('pin')
  dot.hidden =
    live.running() || live.inspecting() ||
    !slider.hidden ||
    !placed ||
    placed.x == null ||
    current?.id !== placed.asset ||
    (current?.kind === 'rig' &&
      (playing ||
        neutral !== placed.neutral ||
        simulate !== (placed.physics !== false) ||
        Math.abs(seconds - placed.seconds) > 0.01))
  $('arrow').hidden = dot.hidden || !placed.to
  if (dot.hidden) return
  if (placed.to) {
    const { offsetWidth: w, offsetHeight: h } = art
    const path = arrowPath(placed.x * w, placed.y * h, placed.to.x * w, placed.to.y * h, 16, 11)
    for (const line of $('arrow').querySelectorAll('path')) line.setAttribute('d', path)
  }
  // Keep the target centered on the saved coordinates. Only the number
  // moves, including when a zoomed frame is panned against an edge.
  dot.style.left = placed.x * 100 + '%'
  dot.style.top = placed.y * 100 + '%'
  // It also makes room for an arrow that points to the right.
  const left = art.offsetLeft + placed.x * art.offsetWidth
  dot.classList.toggle('left', left > pane.clientWidth - 44 || (placed.to?.x > placed.x && left > 44))
  dot.classList.toggle('below', art.offsetTop + placed.y * art.offsetHeight < 44)
}
const limit = (v, min, max) => Math.max(min, Math.min(max, v))
function size() {
  const { clientWidth: w, clientHeight: h } = pane
  const reserve = $('stage').classList.contains('review') ? 38 : 100
  // Always use one physical frame. Proof renders may round their aspect by a pixel.
  const base = bounds || current
  const s = Math.min((w - 20) / base.width, Math.max(1, h - reserve) / base.height)
  return { w, h, width: base.width * s * zoom, height: base.height * s * zoom }
}
function fit() {
  if (!current) return
  const { width, height, w, h } = size()
  const l = Math.max(0, 0.5 - (w - 20) / width / 2),
    v = Math.max(0, 0.5 - (h - 38) / height / 2)
  cx = limit(cx, 0.5 - l, 0.5 + l)
  cy = limit(cy, 0.5 - v, 0.5 + v)
  Object.assign(art.style, {
    width: width + 'px',
    height: height + 'px',
    left: w / 2 - width * cx + 'px',
    top:
      h / 2 -
      height * cy +
      (mode === 'full' && !$('stage').classList.contains('review') ? -13 : 0) +
      'px',
  })
  if (isPaired()) {
    // A take can fill only part of the shared frame, on this side as well.
    const part = contentSize(peerAsset, bounds)
    for (const node of [peer, peerLive])
      Object.assign(node.style, {
        width: width * part.w + 'px',
        height: height * part.h + 'px',
        left: parseFloat(art.style.left) + (width * (1 - part.w)) / 2 + 'px',
        top: parseFloat(art.style.top) + (height * (1 - part.h)) / 2 + 'px',
      })
    if (peerRig) peerPlayer.renderFrame()
  }
  updateSplit()
  if (placed) updatePin()
  for (const [id, name] of [
    ['fit', 'full'],
    ['face', 'face'],
    ['boots', 'boots'],
  ])
    $(id).setAttribute('aria-pressed', mode === name)
  art.style.touchAction = $('review').hidden || zoom <= 1 ? 'pan-y pinch-zoom' : 'none'
  $('minus').disabled = zoom <= 1
  $('plus').disabled = zoom >= 6.99
  art.style.cursor = zoom > 1 ? 'grab' : viewOnly() ? 'default' : 'crosshair'
  if (model && current.kind === 'rig') engine.renderFrame()
}
export function framing(frame) {
  mode = frame
  zoom = 1
  cx = cy = 0.5
  if (current && frame !== 'full') {
    const { w, h, width, height } = size()
    const face = frame === 'face'
    const target = face ? 0.285 : frame === 'boots' ? 0.32 : 0.52
    zoom = Math.min(
      (h - 10) / height / target,
      (w - 20) / width / (face ? 0.7 : frame === 'boots' ? 0.68 : 0.98)
    )
    zoom = Math.max(1, zoom)
    cy = frame === 'boots' ? 0.85 : face ? 0.146 : 0.245
  }
  fit()
}
function setZoom(dir) {
  mode = 'manual'
  zoom = limit(zoom * Math.pow(1.35, dir), 1, 7)
  fit()
}
$('minus').onclick = () => setZoom(-1)
$('plus').onclick = () => setZoom(1)
$('fit').onclick = () => framing('full')
$('face').onclick = () => framing('face')
$('boots').onclick = () => framing('boots')
new ResizeObserver(() => {
  if (mode === 'manual') fit()
  else framing(mode)
}).observe(sheet)
function setTime() {
  $('scrub').value = seconds
  $('scrub').style.setProperty('--percent', seconds * 10 + '%')
  $('timer').textContent = '0:' + seconds.toFixed(2).padStart(5, '0')
  updatePin()
}
function show(player, rig, values) {
  for (const p of rig.parameters) player.setParameter(p.id, values[p.id.slice(5)] ?? p.default)
  player.renderFrame()
}
function apply(values) {
  if (!model || current?.kind !== 'rig') return
  show(engine, model, values)
  syncPeer()
  setTime()
}
function seek(s) {
  seconds = limit(s, 0, duration)
  neutral = false
  apply(pose(seconds, simulate))
}
export function reset() {
  stop()
  neutral = true
  seconds = 0
  apply({})
}
let frameRequest = null
function state(run) {
  playing = run
  prev = 0
  if (frameRequest !== null) cancelAnimationFrame(frameRequest)
  frameRequest = playing ? requestAnimationFrame(tick) : null
  const label = run ? 'Pause rehearsal' : 'Play rehearsal'
  $('play').title = label
  $('play').setAttribute('aria-label', label)
  $('play').innerHTML = run
    ? '<svg viewBox="0 0 24 24"><path d="M8 5v14M16 5v14" stroke-width="4"/></svg>'
    : '<svg viewBox="0 0 24 24"><path d="M6 3L20 12 6 21Z" fill="currentColor" stroke="none"/></svg>'
  updatePin()
}
export function stop() {
  state(false)
  if (live.running()) {
    live.pause()
    // A neutral pin must reopen on the identical face, never mid-blink.
    apply({})
  }
}
function startIdle() {
  reset()
  live.start()
}
$('idle').onclick = () => live.running() ? reset() : startIdle()
reducedMotion.onchange = () => {
  if (reducedMotion.matches && live.running() && !live.inspecting()) reset()
}
$('inspectRig').onclick = () => {
  const back = position(), wasIdle = live.running(), scroll = $('rail').scrollTop
  state(false)
  $('aim').hidden = true
  live.open(() => {
    restorePose(back)
    if (wasIdle) live.start()
    $('rail').scrollTop = scroll
    updatePin()
  })
}
function tick(now) {
  if (playing && model && current?.kind === 'rig' && !document.hidden) {
    const dt = prev ? Math.min((now - prev) / 1000, 0.1) : 0
    prev = now
    seek(pace.next(seconds, dt))
  }
  if (playing) frameRequest = requestAnimationFrame(tick)
}
$('play').onclick = () => {
  live.pause()
  if (!playing && pace.begin(seconds) !== seconds) seek(pace.begin(seconds))
  state(!playing)
}
$('rest').onclick = reset
$('scrub').oninput = (e) => {
  // Stopping the idle motion resets the slider, so read it first.
  const at = +e.target.value
  stop()
  seek(at)
}
function canvasSize(canvas, { width, height }) {
  const s = Math.min(1, playerSize / Math.max(width, height))
  canvas.width = Math.round(width * s)
  canvas.height = Math.round(height * s)
}
export async function load(asset, { frame = null, reference = null } = {}) {
  const wasIdle = live.running()
  live.dismiss()
  stop()
  if (frame) {
    takes.clear()
    pace.reset()
  } else if (current?.kind === 'rig') takes.set(current.id, { neutral, seconds, simulate, idle: wasIdle })
  const rig = asset.kind === 'rig'
  if (rig && active !== asset.id) {
    const parsed = loadIkiModel(asset.data)
    const next = rehearse(parsed, poseAt, duration)
    engine ??= new IkiPlayer(el)
    const r = await engine.load(parsed)
    if (r.superseded) return
    if (r.failedTextures.length) {
      if (model) await engine.load(model)
      throw Error('Could not load the rig textures.')
    }
    model = parsed
    showHairShade(model, shaded)
    pose = next
    active = asset.id
    canvasSize(el, asset)
  }
  if (!rig) {
    still.src = asset.data
    await still.decode()
  }
  if (frame) bounds = reference || asset
  current = asset
  fitMedia()
  el.hidden = !rig
  still.hidden = rig
  $('playback').hidden = !rig
  $('rigTools').hidden = !rig
  sheet.dataset.medium = rig ? 'rig' : 'art'
  if (rig) {
    const p = takes.get(asset.id)
    simulate = p?.simulate ?? true
    live.attach(model, engine, simulate)
    if (p && !p.neutral) seek(p.seconds)
    else if (!reducedMotion.matches && (p?.idle ?? true)) startIdle()
    else reset()
  } else {
    neutral = true
    seconds = 0
    setTime()
    syncPeer()
  }
  syncPhysics()
  syncShade()
  if (frame) framing(frame)
  else fit()
  updatePin()
}
// Draw every frame of the scene in order at a fixed size, whatever the window
// shows. The visitor has to copy the canvas before its first await, while the
// picture is still there.
export async function film({ width, height }, fps, visit) {
  state(false)
  const rig = model,
    scene = pose,
    physics = simulate,
    count = duration * fps,
    canvas = document.createElement('canvas')
  // The player takes the size of its picture from the page. This canvas is not
  // on it, so name the size here. The half pixel survives the rounding down.
  const side = (length) => ({ get: () => (length + 0.5) / (window.devicePixelRatio || 1) })
  Object.defineProperties(canvas, { clientWidth: side(width), clientHeight: side(height) })
  const player = new IkiPlayer(canvas)
  try {
    if ((await player.load(rig)).failedTextures.length) throw Error('Could not load the rig textures.')
    for (let i = 0; i < count; i++) {
      const values = scene(i / fps, physics)
      for (const p of rig.parameters) player.setParameter(p.id, values[p.id.slice(5)] ?? p.default)
      player.renderFrame()
      await visit(canvas, i, count)
    }
    return count
  } finally {
    player.destroy()
    // Browsers allow few of these at once and would drop the one on the desk.
    canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
// Capture immediately, before a different take or playhead can replace this pose.
export function pinPreview(pin) {
  const source = current.kind === 'rig' ? el : still
  const w = source.naturalWidth || source.width,
    h = source.naturalHeight || source.height
  if (!w || !h || pin.x == null) return
  const point = artworkPoint(pin, current, bounds),
    target = pin.to ? artworkPoint(pin.to, current, bounds) : point
  // Keep the whole arrow in the picture. A long one can need more than the
  // short side of the artwork, which leaves an empty margin.
  const reach = Math.max(Math.abs(target.x - point.x) * w, Math.abs(target.y - point.y) * h) * 1.3
  const size = Math.max(reach, Math.min(w, h, Math.max(64, (Math.min(w, h) * 0.64) / Math.sqrt(pin.zoom))))
  const corner = (center, side) =>
    size > side ? (side - size) / 2 : limit(center * side - size / 2, 0, side - size)
  const x = corner((point.x + target.x) / 2, w),
    y = corner((point.y + target.y) / 2, h)
  const out = document.createElement('canvas')
  out.width = out.height = 384
  const ctx = out.getContext('2d')
  ctx.fillStyle = '#edf2ec'
  ctx.fillRect(0, 0, 384, 384)
  if (current.kind === 'rig') engine.renderFrame()
  ctx.drawImage(source, x, y, size, size, 0, 0, 384, 384)
  const at = (p) => [((p.x * w - x) * 384) / size, ((p.y * h - y) * 384) / size]
  const mark = new Path2D(pin.to ? arrowPath(...at(point), ...at(target), 18, 18) : '')
  const ring = new Path2D()
  ring.arc(...at(point), 16, 0, 2 * Math.PI)
  mark.addPath(ring)
  ctx.lineCap = ctx.lineJoin = 'round'
  ctx.strokeStyle = 'white'
  ctx.lineWidth = 8
  ctx.stroke(mark)
  ctx.strokeStyle = '#b8461a'
  ctx.lineWidth = 4
  ctx.stroke(mark)
  return out.toDataURL('image/png')
}
const viewOnly = () => $('review').hidden || current?.preview || live.inspecting() || $('review').classList.contains('complete')
export function events(place) {
  let x = 0.5,
    y = 0.5
  function mark() {
    aim.hidden = false
    aim.style.left = x * 100 + '%'
    aim.style.top = y * 100 + '%'
  }
  sheet.onfocus = () => {
    if (!sheet.matches(':focus-visible') || !current || !slider.hidden || viewOnly()) return
    x = cx
    y = cy
    mark()
  }
  sheet.onblur = () => {
    aim.hidden = true
  }
  sheet.onkeydown = (e) => {
    if (e.target !== sheet || !slider.hidden || !current) return
    if (e.key === 'Escape') {
      aim.hidden = true
      return
    }
    const dir = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
    const preview = viewOnly()
    if (preview && !dir) return
    if (!dir && e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    if (aim.hidden) {
      x = cx
      y = cy
    }
    if (!preview) stop()
    if (!dir) {
      aim.hidden = true
      place({ ...position(), asset: current.id, x, y })
      $('note').focus()
      showNote()
      return
    }
    const [dx, dy] = dir,
      step = e.altKey ? 1 : e.shiftKey ? 36 : 9
    if (preview || e.shiftKey) {
      mode = 'manual'
      cx += (step * dx) / art.offsetWidth
      cy += (step * dy) / art.offsetHeight
      fit()
      if (preview) return
      x = cx
      y = cy
    } else {
      x = limit(x + (step * dx) / art.offsetWidth, 0, 1)
      y = limit(y + (step * dy) / art.offsetHeight, 0, 1)
      if (
        Math.abs(x - cx) * art.offsetWidth > pane.clientWidth / 2 - 12 ||
        Math.abs(y - cy) * art.offsetHeight > pane.clientHeight / 2 - 12
      ) {
        mode = 'manual'
        cx = x
        cy = y
        fit()
      }
    }
    mark()
  }
  art.onpointerdown = (e) => {
    aim.hidden = true
    if (e.button !== 0 || !current) return
    if ($('review').hidden && (zoom <= 1 || e.pointerType === 'touch')) return
    drag = { x: e.clientX, y: e.clientY, cx, cy, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  art.onpointermove = (e) => {
    if (!drag) return
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y
    if (Math.hypot(dx, dy) > 5) drag.moved = true
    if (drag.moved && zoom > 1) {
      cx = drag.cx - dx / art.offsetWidth
      cy = drag.cy - dy / art.offsetHeight
      mode = 'manual'
      fit()
    }
  }
  art.onpointerup = (e) => {
    if (!drag) return
    const moved = drag.moved
    drag = null
    if (moved || viewOnly()) return
    const r = art.getBoundingClientRect()
    stop()
    place({
      ...position(),
      asset: current.id,
      x: limit((e.clientX - r.left) / r.width, 0, 1),
      y: limit((e.clientY - r.top) / r.height, 0, 1),
    })
  }
  art.onpointercancel = art.onlostpointercapture = () => {
    drag = null
  }
  for (const node of [peer, peerLive]) {
    node.onpointerdown = art.onpointerdown
    node.onpointermove = art.onpointermove
    node.onpointerup = node.onpointercancel = node.onlostpointercapture = () => {
      drag = null
    }
  }
}
function updateSplit() {
  if (slider.hidden) return
  // Clip both layers. A transparent PNG must never reveal the other pose.
  const box = curtain.getBoundingClientRect()
  const px = sheet.getBoundingClientRect().left + (sheet.clientWidth * slider.value) / 100
  const edge = limit(Math.round(px - box.left), 0, box.width)
  curtain.style.clipPath = edge === box.width ? 'none' : 'inset(0 ' + (box.width - edge) + 'px 0 0)'
  still.style.clipPath = el.style.clipPath = edge === 0 ? 'none' : 'inset(0 0 0 ' + edge + 'px)'
  slider.style.setProperty('--edge', slider.value + '%')
}
slider.oninput = updateSplit
const crop = $('crop')
crop.oninput = () => {
  curtain.style.objectPosition = crop.value + '% ' + crop.value + '%'
}
function fitOriginal(asset) {
  // Fill exactly the returned take's rectangle, leaving the live pose in place.
  // Portraits usually keep the top of a taller reference. Other crops can be
  // aligned manually, without changing the original or the side-by-side view.
  const { w, h } = contentSize(current, asset)
  const vertical = h < 1
  $('cropMatch').hidden = Math.min(w, h) > 0.995
  $('cropStart').textContent = vertical ? 'Top' : 'Left'
  $('cropEnd').textContent = vertical ? 'Bottom' : 'Right'
  crop.value = vertical ? 0 : 50
  curtain.style.objectFit = 'cover'
  crop.oninput()
}
export function split(asset) {
  const on = !!asset
  slider.hidden = curtain.hidden = !on
  sheet.tabIndex = on ? -1 : 0
  sheet.setAttribute('aria-label', viewOnly()
    ? 'Artwork preview. Use arrow keys to pan after zooming.'
    : 'Artwork. Use arrow keys to position a pin, Shift and arrows to pan, Enter to place.')
  aim.hidden = true
  updatePin()
  if (!on) {
    $('cropMatch').hidden = true
    still.style.clipPath = el.style.clipPath = curtain.style.clipPath = ''
  }
  $('hold').setAttribute('aria-pressed', on)
  if (on) {
    stop()
    slider.value = 50
    curtain.src = asset.data
    fitOriginal(asset)
    updateSplit()
  }
}
