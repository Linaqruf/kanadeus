// Find the tip for a problem you can see. Usage: npm run tips -- "shoulder tears when the arm rises"
// The data lives in tips.json. Matching needs no dependencies and no network.
import fs from 'node:fs'
import { started } from './entry.mjs'

const stop = new Set(
  ('a an the and or but of to in on at by for with from as into onto over about is are was were be been being am ' +
    'it its this that these those my me our your his her she he they them their i we you when while if then than so ' +
    'do does did not no can cant how what why where which who there here very too also some any all just up down ' +
    'look looks looked looking seem seems like get gets got goes go going make makes made keep keeps weird wrong bad ' +
    'odd off again always still really quite one thing things character characters ' +
    'would should could will has have had having after before during').split(' ')
)

// Plain suffix rules are enough. Both the query and the tips go through them.
export function stem(word) {
  let w = word
  if (w.length > 4 && w.endsWith('ies')) w = w.slice(0, -3) + 'y'
  else if (w.length > 4 && /(ss|x|ch|sh)es$/.test(w)) w = w.slice(0, -2)
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1)
  // "slipping" and "slipped" meet "slip", but "pulling" keeps its double l.
  const single = (s) => (/([^lsz])\1$/.test(s) ? s.slice(0, -1) : s)
  if (w.length > 5 && w.endsWith('ing')) w = single(w.slice(0, -3))
  else if (w.length > 4 && w.endsWith('ed')) w = single(w.slice(0, -2))
  else if (w.length > 4 && w.endsWith('ly')) w = w.slice(0, -2)
  if (w.length > 3 && w.endsWith('e')) w = w.slice(0, -1)
  return w
}

// Lower case words without the common ones, as stems, in the order they came.
// "does not move" is the opposite of "moves", so it has to survive as a word of its own. "swings too much" is a third
// thing. Without a word of its own a skirt that swings too much would find the tip for its hem.
export const stems = (text) =>
  String(text)
    .toLowerCase()
    .replace(/(\bnot|\bnever|\bcannot|n['’]t|\bno longer) (?:mov|swing|sway)\w*/g, ' motionless')
    .replace(/\b(?:mov|swing|sway|bounc|wobbl|jiggl)\w* (?:\w+ )?(?:too (?:much|far|hard|wildly|long)|a lot|wildly)\b/g, ' overswing')
    .replace(/\btoo much (?:mov|swing|sway|bounc|wobbl|jiggl)\w*/g, ' overswing')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w.length > 1 && !stop.has(w))
    .map(stem)

// A word in the title counts most, a synonym a little less and the text least.
const weights = { title: 3, also: 2, cause: 1, do: 1, check: 1 }

export function load(file = new URL('../tips.json', import.meta.url)) {
  const tips = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!Array.isArray(tips) || !tips.length) throw Error('tips.json holds no tips.')
  for (const tip of tips) {
    for (const key of ['id', 'topic', 'title', 'also', 'cause', 'do', 'check'])
      if (typeof tip[key] !== 'string' || !tip[key]) throw Error('A tip needs ' + key + ': ' + (tip.id || tip.title))
    if (!Array.isArray(tip.read) || tip.read.length !== 2) throw Error('A tip needs read [file, heading]: ' + tip.id)
  }
  return tips
}

// Returns the best one to three tips, or nothing when no tip fits what was said.
export function search(tips, query) {
  const asked = [...new Set(stems(query))]
  if (!asked.length) return []
  const index = tips.map((tip) => {
    const found = new Map()
    for (const [field, weight] of Object.entries(weights))
      for (const s of stems(tip[field])) found.set(s, Math.max(found.get(s) || 0, weight))
    return found
  })
  // A word that few tips use says more than one that most tips use.
  const rarity = (s) => 1 + Math.log(tips.length / (1 + index.filter((found) => found.has(s)).length))
  const scored = []
  index.forEach((found, order) => {
    const hits = asked.filter((s) => found.has(s))
    const named = hits.some((s) => found.get(s) >= 2)
    // Two words must agree, and at least half of what was said must be found.
    if (hits.length < Math.min(2, asked.length) || hits.length * 2 < asked.length || !named) return
    scored.push({ tip: tips[order], order, score: hits.reduce((sum, s) => sum + found.get(s) * rarity(s), 0) })
  })
  scored.sort((a, b) => b.score - a.score || a.order - b.order)
  return scored.filter((hit, i) => i < 3 && hit.score >= scored[0].score * 0.6).map((hit) => hit.tip)
}

function wrap(label, text, width = 100) {
  const lines = []
  let line = ''
  for (const word of text.split(' ')) {
    if (line && (line + ' ' + word).length > width - label.length) {
      lines.push(line)
      line = word
    } else line = line ? line + ' ' + word : word
  }
  lines.push(line)
  return lines.map((s, i) => (i ? ' '.repeat(label.length) : label) + s).join('\n')
}

export function show(tip, number) {
  return [
    number + '. ' + tip.title,
    wrap('   Cause: ', tip.cause),
    wrap('   Do: ', tip.do),
    wrap('   Check: ', tip.check),
    '   Read: ' + tip.read[0] + ', section "' + tip.read[1] + '"',
  ].join('\n')
}

export function topics(tips) {
  const counts = new Map()
  for (const tip of tips) counts.set(tip.topic, (counts.get(tip.topic) || 0) + 1)
  return counts
}

export function list(tips) {
  const out = ['Describe what you see: npm run tips -- "shoulder tears when the arm rises"', '']
  for (const [topic] of topics(tips)) {
    out.push(topic)
    for (const tip of tips) if (tip.topic === topic) out.push('  ' + tip.title)
    out.push('')
  }
  return out.join('\n').trimEnd()
}

const usage = 'Usage: npm run tips -- "what you see"\n       npm run tips          lists every title by topic'

function main(args) {
  const option = args.find((s) => s.startsWith('-'))
  if (option === '-h' || option === '--help') return console.log(usage)
  if (option && option !== '--list') {
    console.error('Unknown option ' + option + '.\n' + usage)
    process.exitCode = 2
    return
  }
  const words = args.filter((s) => s !== '--list')
  const query = words.join(' ').trim()
  if (words.length && !query) {
    console.error('The question is empty.\n' + usage)
    process.exitCode = 2
    return
  }
  const tips = load()
  if (!query) return console.log(list(tips))
  const found = search(tips, query)
  if (!found.length) {
    console.log('No tip matches "' + query + '". Name the part and what it does, for example "lash closed two lines".')
    console.log('Topics:')
    for (const [topic, count] of topics(tips)) console.log('  ' + topic + ' (' + count + ')')
    console.log('Run npm run tips to list every title.')
    return
  }
  console.log(found.map((tip, i) => show(tip, i + 1)).join('\n\n'))
}

if (started(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
