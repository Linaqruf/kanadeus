import { $, message } from './ui.js'

// Reach a client who has gone back to the agent chat or another window.
// The tab title always changes. A desktop notification is their choice.
const titles = { ready: 'Delivery ready', paused: 'Your agent needs attention', error: 'Check the handoff' }
const key = 'kanadeus-notify'

export function notices() {
  const toggle = $('notify'),
    title = document.title
  let last = '',
    shown = null
  const supported = () => 'Notification' in window && Notification.permission !== 'denied'
  const enabled = () => supported() && Notification.permission === 'granted' && localStorage.getItem(key) === 'on'
  function render() {
    toggle.hidden = !supported()
    toggle.setAttribute('aria-pressed', enabled())
    toggle.textContent = enabled() ? 'Notifications on' : 'Notify me'
  }
  function clear() {
    document.title = title
    shown?.close()
    shown = null
  }
  toggle.onclick = async () => {
    if (enabled()) localStorage.setItem(key, 'off')
    else if ((await Notification.requestPermission()) === 'granted') localStorage.setItem(key, 'on')
    else message('Notifications stay off. The tab title still changes when a delivery is ready.')
    render()
  }
  window.addEventListener('focus', clear)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) clear()
  })
  render()
  return function update(ticket, state, character) {
    const now = ticket + ' ' + state
    if (now === last) return
    last = now
    // An agent that carries on no longer needs anyone.
    clear()
    if (!titles[state] || (!document.hidden && document.hasFocus())) return
    document.title = '● ' + titles[state] + ' · ' + title
    if (!enabled()) return
    shown = new Notification(titles[state], { body: character, tag: key })
    shown.onclick = () => window.focus()
  }
}
