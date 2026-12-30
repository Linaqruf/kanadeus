// The tips must point at real guide headings and real commands, find themselves, and admit when nothing fits.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const lines = (text) => text.split(/\r?\n/)

// Written the way somebody describes what they see. The entry that has to come first is named by its id.
const described = {
  'stray-specks': 'a few faint dust specks beside the head float away from the hair in a turn',
  'soft-edge-fringe': 'there is a dark halo around the hair when I put it on a colored background',
  'leg-outline-in-body': 'the outline of her legs stays in the body when she shifts her weight',
  'skin-and-paper': 'pale skin and the cream paper are mixed up in my cutout',
  'bare-patch-behind': 'when the hair moves away the background shows through a hole behind it',
  'double-outline': 'I see a doubled dark line at the seam where the lock overlaps',
  'eye-leaks-while-closing': 'the eye shows white at the end of the blink and the glint leaves the eye',
  'two-lash-contours': 'when she smiles the lashes look doubled with two lines',
  'teeth-outside-lips': 'teeth stick out beside the lips when she says a small syllable',
  'brows-behind-fringe': 'the bangs cover the eyebrows so curious and worried look the same',
  'face-accessory': 'her glasses bend and slip when the head turns',
  'ear-and-jaw-on-turn': 'the jaw line gets cut off on the left side at the full turn',
  'features-slide': 'the face looks like a flat card, the nose and eyes just slide sideways',
  'collar-on-nod': 'the chin goes through the collar when she nods',
  'hair-roots-drift': 'the hair roots drift away from the scalp as the head moves',
  'split-lock': 'the side lock breaks apart where the second piece begins',
  'trim-peels-away': 'the gold border peels off the cape when it swings',
  'never-settles': 'the ponytail keeps wobbling long after the head stopped',
  'still-channel': 'the braid never moves and the review flags it as frozen',
  'shoulder-tears': "my character's shoulder tears when she lifts her arm",
  'elbow-sleeve': 'the sleeve pinches at the elbow when the arm is bent',
  'unseen-hand': 'the hand turns over and shows fingers that are not in the picture',
  'feet-slide': 'the shoes slide on the floor when the body shifts its weight',
  'hem-opens': 'the skirt lining shows a gap behind the hem when she sways',
  'build-size-limit': 'the build says the painted areas exceed the atlas, the texture is too large',
  'body-too-short': 'the rig is refused because the body is too short between the hips',
  'cutout-check-stops': 'npm run cutout fails and says two owners at one pixel',
  'cutout-seam-in-motion': 'the cutout passes the proof but a bright seam shows when she turns',
  'refine-bounds': 'refine says check against its original bounds and asks me to rebind',
  'soft-lines': 'a thin ink line looks blurry in the render but crisp in my painting',
  'compare-takes': "I can't compare take 1 and take 2 because the framing is different",
  'overview-hides-faults': 'the contact sheet thumbnails look fine but the client noticed a flaw at full size',
  'scene-missing': 'the review only plays the standard exercise and my scene is missing',
}
// Short descriptions in other words, found through the synonyms of an entry.
const synonyms = [
  ['dust floating beside the head', 'stray-specks'],
  ['spectacles keep slipping off', 'face-accessory'],
  ['hair jiggle never stops', 'never-settles'],
  ['the neck lining looks disconnected from the shirt', 'collar-on-nod'],
  ['bust refused, torso too short', 'body-too-short'],
  ['frozen stiff braid', 'still-channel'],
  // A negation turns the meaning around. Without it another entry would fit.
  ['the tail does not move', 'still-channel'],
  ["her ribbon doesn't swing", 'still-channel'],
  // Too much is a third thing, whatever part it is about.
  ['earring swings too much', 'never-settles'],
  ['earring moves too much', 'never-settles'],
  ['the necklace bounces around a lot', 'never-settles'],
  ['skirt swings too much', 'never-settles'],
  ['her scarf keeps swinging way too far', 'never-settles'],
  ['too much sway in the cape', 'never-settles'],
  ['the pendant does not move', 'still-channel'],
  // The same parts in a question about something else.
  ['her earring slips off when the head turns', 'face-accessory'],
  ['the ribbon peels off the braid when it swings', 'trim-peels-away'],
  ['black edge around the hair', 'soft-edge-fringe'],
  ['hair keeps swinging forever', 'never-settles'],
  ['elbow looks broken', 'elbow-sleeve'],
  ['skirt has a hole when walking', 'hem-opens'],
  ['bangs hide the eyebrows', 'brows-behind-fringe'],
  ['thumb and palm grip hidden behind the back', 'unseen-hand'],
  ['cloak ribbon with embroidery peels off', 'trim-peels-away'],
]
// Words from the domain mixed with things that have nothing to do with a rig.
const unrelated = [
  'how do I bake sourdough bread',
  'invoice for the client payment',
  'weather tomorrow in Paris',
  'my tree has an arm',
  'the hand moves too much',
  'qwxz',
  'the and of',
]
// Each text field has a limit, so that an entry stays something to glance at.
const limits = { title: 72, cause: 220, do: 300, check: 260 }
const total = 700

// What the entries say about the kit is checked against the packaged kit, not against the checkout.
export async function checkTips(kit) {
  for (const name of ['tips.json', 'tools/tips.mjs', 'tools/entry.mjs'])
    assert.ok(kit[name], 'The kit lacks ' + name + '. List it in kit/files.json.')
  const tips = JSON.parse(kit['tips.json'])
  const scripts = JSON.parse(kit['package.json']).scripts
  assert.ok(tips.length >= 20 && tips.length <= 35, 'Keep between 20 and 35 tips, got ' + tips.length)
  assert.equal(new Set(tips.map((tip) => tip.id)).size, tips.length, 'Every tip needs its own id')
  assert.equal(new Set(tips.map((tip) => tip.title)).size, tips.length, 'Every tip needs its own title')
  assert.deepEqual(Object.keys(described).sort(), tips.map((tip) => tip.id).sort(), 'Describe every tip once')

  for (const tip of tips) {
    for (const [field, limit] of Object.entries(limits))
      assert.ok(tip[field].length <= limit, tip.id + ' · ' + field + ' is ' + tip[field].length + ' characters, keep it to ' + limit)
    const size = ['title', 'cause', 'do', 'check'].reduce((sum, field) => sum + tip[field].length, 0)
    assert.ok(size <= total, tip.id + ' is ' + size + ' characters, keep it to ' + total)
    // The guide section has to exist in the guide the client gets, once and under exactly that name.
    const [file, heading] = tip.read
    assert.ok(typeof kit[file] === 'string' && /\.md$/.test(file), tip.id + ' reads ' + file + ', which the kit does not carry')
    const found = lines(kit[file]).filter((line) => /^#{1,6} /.test(line) && line.replace(/^#+ /, '') === heading)
    assert.equal(found.length, 1, tip.id + ' reads "' + heading + '" in ' + file + ', found ' + found.length + ' times')
    // Commands, tools and sheets named in an entry exist in this kit.
    const text = [tip.cause, tip.do, tip.check].join(' ')
    const named = [...(tip.commands || []), ...[...text.matchAll(/npm run ([\w:-]+)/g)].map((m) => m[1])]
    for (const name of named) assert.ok(scripts[name], tip.id + ' names the command ' + name + ', which scripts.json lacks')
    for (const [, tool] of text.matchAll(/tools\/([\w-]+\.mjs)/g))
      assert.ok(kit['tools/' + tool], tip.id + ' names tools/' + tool + ', which the kit lacks')
    const sources = Object.entries(kit)
      .filter(([name]) => /^tools\/.*\.mjs$/.test(name))
      .map(([, body]) => body)
      .join('\n')
    for (const [sheet] of text.matchAll(/\b\d\d-[a-z]+\b/g))
      assert.ok(sources.includes("'" + sheet + "'"), tip.id + ' names the sheet ' + sheet + ', which no tool writes')
    assert.doesNotMatch(JSON.stringify(tip), /\/(?:home|mnt|Users)\/|[A-Z]:\\|fork\//, tip.id + ' holds a local path')
  }
  assert.equal(scripts.tips, 'node tools/tips.mjs', 'Register the command in kit/scripts.json')

  // Run the packaged command in a folder of its own, the way a client would.
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'tips-'))
  try {
    for (const name of ['package.json', 'tips.json', 'tools/entry.mjs', 'tools/tips.mjs']) {
      fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true })
      fs.writeFileSync(path.join(cwd, name), kit[name])
    }
    const [, script] = scripts.tips.split(' ')
    const ask = async (...args) => (await run(process.execPath, [script, ...args], { cwd })).stdout
    const first = (out) => lines(out)[0].replace(/^1\. /, '')
    const numbered = (out) => lines(out).filter((line) => /^\d\. /.test(line))

    // The list names every title, grouped under its topic, and says how to ask.
    const all = lines(await ask())
    assert.match(all[0], /npm run tips --/)
    for (const topic of new Set(tips.map((tip) => tip.topic))) {
      const at = all.indexOf(topic)
      assert.ok(at > 0, 'The list lacks the topic ' + topic)
      const group = all.slice(at + 1, all.indexOf('', at))
      assert.deepEqual(group, tips.filter((tip) => tip.topic === topic).map((tip) => '  ' + tip.title))
    }

    // Every entry is found by its own title, and the answer has all five parts.
    for (const tip of tips) {
      const out = await ask(tip.title)
      assert.equal(first(out), tip.title, 'Its own title should find ' + tip.id + ', not ' + first(out))
      assert.ok(numbered(out).length <= 3)
      const [head, ...rest] = lines(out).filter((line) => line && !/^\d\. /.test(line))
      assert.match(head, /^ {3}Cause: /)
      assert.ok(rest.some((line) => /^ {3}Do: /.test(line)) && rest.some((line) => /^ {3}Check: /.test(line)))
      assert.ok(out.includes('   Read: ' + tip.read[0] + ', section "' + tip.read[1] + '"'))
    }

    // Somebody describes it in other words, and the right entry comes first.
    for (const tip of tips) {
      const question = described[tip.id]
      assert.notEqual(question, tip.title)
      const out = await ask(question)
      assert.equal(first(out), tip.title, '"' + question + '" should find ' + tip.id + ', not ' + first(out))
      assert.equal(await ask(question), out, 'The same question should give the same answer')
    }
    for (const [question, id] of synonyms) {
      const title = tips.find((tip) => tip.id === id).title
      assert.equal(first(await ask(question)), title, '"' + question + '" should find ' + id)
    }
    assert.equal(await ask('shoulder', 'tears', 'when', 'the', 'arm', 'rises'), await ask('shoulder tears when the arm rises'))
    assert.equal(first(await ask('SHOULDER TEARS!!! when the ARM rises?')), tips.find((t) => t.id === 'shoulder-tears').title)

    // A question that fits nothing says so, shows the topics and never offers an entry.
    for (const question of unrelated) {
      const out = await ask(question)
      assert.match(out, /^No tip matches /)
      assert.equal(numbered(out).length, 0, '"' + question + '" should match nothing')
      for (const topic of new Set(tips.map((tip) => tip.topic))) assert.ok(lines(out).some((line) => line.startsWith('  ' + topic)))
      assert.ok(!tips.some((tip) => out.includes(tip.title)))
    }

    // Wrong usage ends with a message and a code that is not zero.
    for (const args of [['--bogus'], ['--bogus', 'arm'], ['']]) {
      const failure = await ask(...args).then(
        () => assert.fail('Expected a failure for ' + JSON.stringify(args)),
        (error) => error
      )
      assert.equal(failure.code, 2)
      assert.match(failure.stderr, /Usage: npm run tips -- /)
    }
    assert.match(await ask('--help'), /Usage: npm run tips -- /)
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true })
  }
  console.log('PASS · ' + tips.length + ' tips point at real headings and commands and each one is found by its title and by a description')
}
