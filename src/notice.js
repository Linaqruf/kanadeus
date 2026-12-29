import { $, message } from './ui.js'

// Reach a client who has gone back to the agent chat or another window.
// The tab title always changes. A desktop notification is their choice.
const titles = { ready: 'Delivery ready', paused: 'Your agent needs attention', error: 'Check the handoff' }
const key = 'kanadeus-notify'

export function notices() {
  const toggle = $('notify'),
    title = document.title
  let last = '',
    shown = null,
    kept = null
  // Browsers can block storage. The choice then lasts as long as this tab.
  function wanted() {
    try {
      return kept ?? localStorage.getItem(key) === 'on'
    } catch {
      return false
    }
  }
  function choose(on) {
    try {
      localStorage.setItem(key, on ? 'on' : 'off')
      kept = null
    } catch {
      kept = on
    }
  }
  const supported = () => 'Notification' in window && Notification.permission !== 'denied'
  const enabled = () => supported() && Notification.permission === 'granted' && wanted()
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
    if (enabled()) choose(false)
    else if ((await Notification.requestPermission()) === 'granted') choose(true)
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
    try {
      shown = new Notification(titles[state], { body: character, tag: key })
      shown.onclick = () => window.focus()
    } catch {
      // Some browsers offer notifications and then refuse to show one. The title is already set.
    }
  }
}
