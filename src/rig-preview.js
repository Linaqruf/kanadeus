// Kanadeus uses the same player for idle motion, expressions and gestures.
// This controller owns only the preview. A pose never changes the saved model.
import { IkiMotion } from '@ikijs/engine'
import { $, tag } from './ui.js'

const pretty = s => s.replace(/^Scene_|^Param(Detail_)?/, '').replaceAll('_', ' ')
  .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase())
const lockedHint = 'Idle motion is off while you compare two rigs.'
const names = { AngleX: 'Turn', AngleY: 'Nod', AngleZ: 'Tilt', EyeBallX: 'Look across', EyeBallY: 'Look up' }
function group(key) {
  if (/^Angle/.test(key)) return 'Head'
  if (/^(Eye|Brow)/.test(key)) return 'Eyes & brows'
  if (/^(Mouth|Cheek|Lip)/.test(key)) return 'Mouth & cheeks'
  if (/^(Body|Breath|Arm|Leg|Hand|Foot|Elbow|Stance)/.test(key)) return 'Body'
  if (/^(Hair|Ambient)/.test(key)) return 'Hair & sway'
  return 'Details'
}

function controls(model, player, hold, onPose) {
  const root = $('knobs')
  root.replaceChildren()
  const list = new Map(), rows = []
  for (const param of model.parameters) {
    const key = param.id.replace(/^Param/, '')
    const section = group(key)
    if (!list.has(section)) {
      const details = tag('details')
      details.open = list.size === 0
      list.set(section, details)
      root.append(details)
    }
    const details = list.get(section)
    const row = tag('label', '', 'controlLine')
    const title = tag('span', names[key] || param.name || pretty(key))
    const input = tag('input'), out = tag('span')
    const binary = key.startsWith('Swap_')
    input.type = 'range'
    input.min = param.min
    input.max = param.max
    input.step = binary ? '1' : 'any'
    input.disabled = param.max <= param.min
    input.dataset.control = param.id
    input.setAttribute('aria-label', title.textContent)
    input.title = title.textContent
    const sync = () => {
      const v = player.getParameter(param.id)
      input.value = v
      out.textContent = (Math.abs(v) < .005 ? 0 : v).toFixed(binary ? 0 : 2)
    }
    input.oninput = () => {
      const v = Number(input.value)
      hold()
      player.setParameter(param.id, v)
      player.renderFrame()
      onPose()
      sync()
    }
    row.append(title, input, out)
    details.append(row)
    rows.push({ details, sync })
  }
  for (const [label, details] of list) {
    const heading = tag('summary', label)
    heading.append(tag('small', details.childElementCount))
    details.prepend(heading)
    details.ontoggle = () => {
      if (details.open) for (const item of rows) if (item.details === details) item.sync()
    }
  }
  return (all = false) => {
    for (const row of rows) if (all || row.details.open) row.sync()
  }
}

const EASE_MS = 420

export function rigPreview(onIdleChange, onPose) {
  const panel = $('rigLab'), gaze = $('followGaze')
  const gestures = $('gesture'), expressions = $('expression')
  const inspecting = () => !panel.hidden
  let model, player, motion, frame, previous, sync, time, returnToDesk
  let simulate = true, locked = false
  const running = () => !!motion
  function defaults() {
    for (const p of model.parameters) player.setParameter(p.id, p.default)
  }
  function tick(now) {
    if (!motion) return
    if (!document.hidden && !$('modal').open) {
      time += previous ? Math.min(now - previous, 80) : 0
      motion.update(time)
      // The idle moves the head around the upright pose. A rig drawn with a tilted head eases over from it.
      if (time < EASE_MS)
        for (const p of model.parameters)
          if (/^ParamAngle[XYZ]$/.test(p.id) && p.default) {
            const u = time / EASE_MS
            player.setParameter(p.id, p.default + (player.getParameter(p.id) - p.default) * u * u * (3 - 2 * u))
          }
      player.renderFrame()
      if (inspecting()) sync()
    }
    previous = now
    frame = requestAnimationFrame(tick)
  }
  function reflectGaze() {
    gaze.parentElement.hidden = !running()
    $('follow').disabled = !running()
    $('follow').setAttribute('aria-pressed', String(running() && gaze.checked))
  }
  function reflect() {
    $('idle').setAttribute('aria-pressed', String(running()))
    $('holdPose').textContent = running() ? 'Hold pose' : 'Play idle motion'
    $('labHint').textContent = locked
      ? 'The sliders move both rigs. ' + lockedHint
      : running()
      ? 'Moving a slider holds the pose. Play idle motion to resume.'
      : 'Pose held. Adjust more sliders or play idle motion to follow the cursor.'
    reflectGaze()
    onIdleChange()
  }
  function pause() {
    if (!motion) return
    cancelAnimationFrame(frame)
    motion = null
    reflect()
  }
  function start() {
    if (locked) return
    pause()
    defaults()
    previous = time = 0
    motion = new IkiMotion(simulate ? model : { ...model, physics: [], physicsChains: [] },
      id => player.getParameter(id), (id, v) => player.setParameter(id, v))
    frame = requestAnimationFrame(tick)
    reflect()
  }
  // Idle motion is random and would move only one of two compared rigs.
  const idleTitle = $('idle').title
  function lock(on) {
    locked = on
    if (on) pause()
    $('idle').disabled = $('holdPose').disabled = on
    $('idle').title = on ? lockedHint : idleTitle
    showPresets()
    reflect()
  }
  // Gestures and faces play on top of the idle motion.
  const showPresets = () => { $('presetRow').hidden = locked || (gestures.disabled && expressions.disabled) }
  function hold() {
    pause()
    gestures.value = expressions.value = ''
  }
  function reset() {
    hold()
    defaults()
    player.renderFrame()
    onPose()
    sync(true)
  }
  function open(restore) {
    returnToDesk = restore
    const options = (el, label, items) => {
      el.replaceChildren(new Option(items.length ? label : 'None included', ''),
        ...items.map(key => new Option(pretty(key), key)))
      el.disabled = !items.length
      el.parentElement.hidden = el.disabled
    }
    options(gestures, 'Play a motion', Object.keys(model.motions || {}).filter(k => model.motions[k]?.length))
    options(expressions, 'Resting face', (model.expressions || []).map(item => item.id))
    showPresets()
    sync = controls(model, player, hold, onPose)
    sync(true)
    panel.hidden = false
    $('rail').classList.add('inspecting')
    $('inspectRig').setAttribute('aria-expanded', 'true')
    $('rail').scrollTop = 0
    $('labTitle').focus({ preventScroll: true })
    reflect()
  }
  function dismiss() {
    if (!inspecting()) return
    pause()
    returnToDesk = sync = null
    $('knobs').replaceChildren()
    panel.hidden = true
    $('rail').classList.remove('inspecting')
    $('inspectRig').setAttribute('aria-expanded', 'false')
  }
  $('leaveLab').onclick = () => {
    const restore = returnToDesk
    dismiss()
    restore()
    $('inspectRig').focus({ preventScroll: true })
  }
  $('resetPose').onclick = reset
  $('holdPose').onclick = () => running() ? hold() : start()
  expressions.onchange = () => {
    if (!running()) start()
    if (expressions.value) motion.playExpression(expressions.value)
    else motion.stopExpression()
  }
  gestures.onchange = () => {
    const key = gestures.value
    if (!key) return
    if (!running()) start()
    motion.playMotion(key, 0)
    gestures.value = ''
  }
  // The green stage is the interaction surface. Keep gaze relative to the
  // displayed character even when the original is on the left for comparison.
  const stage = $('stage')
  const clear = () => motion?.clearGazeTarget()
  stage.addEventListener('pointermove', e => {
    if (!running() || !gaze.checked || e.buttons || e.pointerType === 'touch') return
    const area = stage.getBoundingClientRect()
    const rig = $('live').getBoundingClientRect()
    if (!area.width || !area.height || !rig.width || !rig.height) return
    motion.setGazeTarget(
      (e.clientX - rig.left - rig.width / 2) * 2 / area.width,
      (rig.top + rig.height / 2 - e.clientY) * 2 / area.height)
  })
  for (const event of ['pointerleave', 'pointercancel', 'pointerdown']) stage.addEventListener(event, clear)
  window.addEventListener('blur', clear)
  gaze.onchange = () => {
    reflectGaze()
    clear()
  }
  $('follow').onclick = () => gaze.click()
  return {
    attach(m, p, physics) {
      model = m
      player = p
      simulate = physics
      reflectGaze()
    },
    start, pause, lock, running, open, inspecting, dismiss,
  }
}
