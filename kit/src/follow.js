// Turns what a face tracker sees into the controls of a rig. Camera, page and tracker stay outside.
const deg = 180 / Math.PI
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const mix = (a, b, t) => a + (b - a) * t
const ramp = (v, a, b) => {
  const t = clamp((v - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}

// The matrix is stored by columns and places the face in the camera's view: x right, y up, z toward the camera.
export function headPose(m) {
  return {
    turn: Math.atan2(m[8], m[10]) * deg,
    nod: Math.asin(clamp(m[9], -1, 1)) * deg,
    tilt: Math.atan2(m[1], m[5]) * deg,
  }
}

// How quickly a control closes in on the face, per second. Large steps go faster, so a still face stays calm.
// A blink is over after two to five camera pictures, so the lids are the fastest.
const pace = { Angle: [7, 0.9], Body: [3, 0.2], Eye: [45, 60], EyeBall: [12, 12], Mouth: [18, 20], Brow: [10, 8] }
const paceOf = (id) => pace[/^(Angle|Body|EyeBall|Eye|Mouth|Brow)/.exec(id)[1]]
const samples = 20

// The character acts like a mirror. FIND returns a control of the current rig by its ID.
export function faceFollower(find) {
  const now = new Map()
  let neutral, gathered, target, weight = 0, seen = false

  // Rest differs from person to person and with the place of the camera, so it is measured first.
  function center() {
    neutral = undefined
    gathered = []
  }
  center()

  function measure(matrix, scores) {
    const s = (name) => scores[name] ?? 0,
      pair = (name) => (s(name + 'Left') + s(name + 'Right')) / 2
    return {
      ...headPose(matrix),
      blinkLeft: s('eyeBlinkLeft'),
      blinkRight: s('eyeBlinkRight'),
      // Toward the right of the camera picture, which is the left of the person.
      across: (s('eyeLookOutLeft') + s('eyeLookInRight') - s('eyeLookInLeft') - s('eyeLookOutRight')) / 2,
      up: pair('eyeLookUp') - pair('eyeLookDown'),
      lips: s('lipGap'),
      smile: pair('mouthSmile'),
      frown: pair('mouthFrown'),
      brow: (s('browInnerUp') + pair('browOuterUp')) / 2 - pair('browDown'),
    }
  }

  // A null matrix means that no face was found.
  function see(matrix, scores = {}) {
    seen = !!matrix
    if (!seen) return
    const f = measure(matrix, scores)
    if (!Object.values(f).every(Number.isFinite)) {
      seen = false
      return
    }
    if (!neutral) {
      gathered.push(f)
      if (gathered.length < samples) return
      // The median ignores a blink while measuring.
      neutral = Object.fromEntries(
        Object.keys(f).map((k) => [k, gathered.map((g) => g[k]).sort((a, b) => a - b)[samples >> 1]])
      )
    }
    const n = neutral,
      from = (k) => f[k] - n[k],
      // Somebody who smiles while measuring can still smile a little more.
      above = (k, full) => clamp((f[k] - n[k]) / Math.max(0.15, full - Math.min(n[k], full / 2)), -1, 1),
      turn = from('turn')
    // The score of a blink depends on the person and on where they look. In videos of seven people it peaked between
    // 0.4 and 0.8, with open eyes between 0.02 and 0.55. So count from their rest in shares of what is left above it.
    const lid = (k) => {
      const open = Math.min(n[k], 0.45)
      return 1 - ramp((f[k] - open) / (1 - open), 0.2, 0.36)
    }
    let left = lid('blinkLeft'),
      right = lid('blinkRight')
    // A turned head hides one eye, and the tracker guesses it. Small differences are noise as well.
    if (turn > 18) left = right
    else if (turn < -18) right = left
    else if (Math.abs(left - right) < 0.45) left = right = (left + right) / 2
    const AngleX = -turn * 1.2,
      AngleY = from('nod') * 1.4,
      AngleZ = from('tilt') * 1.2
    target = {
      AngleX,
      AngleY,
      AngleZ,
      BodyAngleX: AngleX * 0.12,
      BodyAngleY: AngleY * 0.08,
      BodyAngleZ: AngleZ * 0.12,
      // In a mirror the right eye of the person is the left eye of the character.
      EyeLOpen: right,
      EyeROpen: left,
      EyeBallX: -from('across') * 1.6,
      EyeBallY: from('up') * 1.6,
      // Closed lips measure below 0.015 and an open vowel about 0.12. Somebody may already talk while measuring.
      MouthOpenY: clamp((f.lips - clamp(n.lips, 0.012, 0.03)) / 0.11, 0, 1),
      MouthForm: above('smile', 0.8) - above('frown', 0.5),
      BrowLY: from('brow') * 1.5,
      BrowRY: from('brow') * 1.5,
    }
  }

  // Call once per frame before the idle motion. Values ease in with the face and back out without it.
  function step(ms) {
    const dt = clamp(ms, 0, 100) / 1000
    weight = clamp(weight + (seen && target ? dt / 0.4 : -dt / 0.8), 0, 1)
    if (!target) return
    for (const [key, aim] of Object.entries(target)) {
      const id = 'Param' + key,
        p = find(id)
      if (!p) continue
      const goal = clamp(aim, p.min, p.max),
        was = now.get(id) ?? goal,
        [calm, eager] = paceOf(key)
      now.set(id, mix(was, goal, 1 - Math.exp(-dt * (calm + eager * Math.abs(goal - was)))))
    }
  }

  return {
    center,
    see,
    step,
    ids: () => [...now.keys()].filter(find),
    // The camera is off and the character is back in its idle.
    done: () => !weight,
    // Replaces what the idle wrote. Hair and other springs read the result.
    apply: (id, value) => (now.has(id) ? mix(value, now.get(id), weight * weight * (3 - 2 * weight)) : value),
    state: () => (!seen ? 'lost' : neutral ? 'following' : 'measuring'),
  }
}
