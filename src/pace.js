import { duration } from '../kit/src/acting.js'
import { $ } from './ui.js'

// Playback speed and a repeated section. Both only change how a scene is
// watched. Notes, takes and exports keep the original timing.
export function pacing(now) {
  const button = $('pace'),
    panel = $('paceMenu'),
    speeds = [...panel.querySelectorAll('[data-speed]')]
  let speed, from, to
  const time = (s) => '0:' + s.toFixed(2).padStart(5, '0')
  function render() {
    const looping = from > 0 || to < duration
    const chosen = speeds.find((b) => Number(b.dataset.speed) === speed)
    for (const b of speeds) b.setAttribute('aria-pressed', b === chosen)
    button.textContent = chosen.textContent
    button.classList.toggle('looping', looping)
    button.title = 'Speed and loop' + (looping ? ' · Repeats ' + time(from) + ' to ' + time(to) : '')
    button.setAttribute('aria-label', button.title + ' · ' + chosen.textContent)
    $('loopRange').textContent = looping ? time(from) + ' – ' + time(to) : 'Whole scene'
    $('loopClear').disabled = !looping
    const { style } = $('scrub')
    style.setProperty('--from', (from / duration) * 100 + '%')
    style.setProperty('--to', (looping ? to / duration : 0) * 100 + '%')
  }
  function reset() {
    speed = 1
    from = 0
    to = duration
    show(false)
    render()
  }
  function show(open) {
    panel.hidden = !open
    button.setAttribute('aria-expanded', open)
  }
  // A new start past the old end, or the reverse, drops the edge it crossed.
  // Both edges use the times on display. Count their distance in whole steps
  // of 0.01 s, because 4.1 - 4 is slightly less than 0.1 for a computer.
  const short = () => Math.round((to - from) * 100) < 10
  function mark(edge) {
    const s = Math.round(now() * 100) / 100
    if (edge === 'from') {
      from = Math.min(s, duration - 0.1)
      if (short()) to = duration
    } else {
      to = Math.max(s, 0.1)
      if (short()) from = 0
    }
    render()
  }
  for (const b of speeds)
    b.onclick = () => {
      speed = Number(b.dataset.speed)
      render()
    }
  $('loopFrom').onclick = () => mark('from')
  $('loopTo').onclick = () => mark('to')
  $('loopClear').onclick = () => {
    from = 0
    to = duration
    render()
    $('loopFrom').focus()
  }
  button.onclick = () => show(panel.hidden)
  // Stay open while the client plays and scrubs to find both ends.
  document.addEventListener('pointerdown', (e) => {
    if (!$('transport').contains(e.target)) show(false)
  })
  $('playback').addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || panel.hidden) return
    show(false)
    button.focus()
  })
  reset()
  return {
    reset,
    // Where to begin when play is pressed outside the section.
    begin: (s) => (s < from || s >= to ? from : s),
    next(s, elapsed) {
      const next = s + elapsed * speed
      return next < to ? next : from + ((next - to) % (to - from))
    },
  }
}
