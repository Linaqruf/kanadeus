// Tails and ears that carry a mood. A tail bends along its own line, so its length and width stay while a wave
// travels from the root to the tip. Each expression gets a loop of the same name that a player can start with it.
const RAD = Math.PI / 180,
  STEPS = 32,
  ACROSS = [-1, -0.5, 0, 0.5, 1],
  FIVE = [-1, -0.5, 0, 0.5, 1],
  // Phase between root and tip of the wave. A little more than half a turn reads as an S.
  LAG = 1.15 * Math.PI

const rotate = ([x, y], a) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]
const round = (v) => Math.round(v * 1e5) / 1e5
const labelOf = (id) => /^(?:detail|swing)_.+?__(.+)$/.exec(id)?.[1]

// A smooth curve through the given points, as evenly spaced samples. It continues straight beyond both ends.
function follow(points) {
  const raw = [],
    at = (i) => points[Math.max(0, Math.min(points.length - 1, i))]
  for (let i = 0; i < points.length - 1; i++)
    for (let k = 0; k < 24; k++) {
      const t = k / 24,
        [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)]
      raw.push(
        [0, 1].map(
          (n) =>
            b[n] +
            0.5 * t * (c[n] - a[n] + t * (2 * a[n] - 5 * b[n] + 4 * c[n] - d[n] + t * (3 * (b[n] - c[n]) + d[n] - a[n])))
        )
      )
    }
  raw.push(at(points.length - 1))
  const far = [0]
  for (let i = 1; i < raw.length; i++) far.push(far[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]))
  const length = far.at(-1)
  const beyond = (a, b, d) => {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    return [b[0] + ((b[0] - a[0]) / l) * d, b[1] + ((b[1] - a[1]) / l) * d]
  }
  const point = (s) => {
    const d = s * length
    if (d < 0) return beyond(raw[1], raw[0], -d)
    if (d > length) return beyond(raw.at(-2), raw.at(-1), d - length)
    let i = 1
    while (i < far.length - 1 && far[i] < d) i++
    const t = (d - far[i - 1]) / (far[i] - far[i - 1] || 1)
    return [0, 1].map((n) => raw[i - 1][n] + (raw[i][n] - raw[i - 1][n]) * t)
  }
  return { length, point }
}

function rigTail(model, id, tail, alpha, keepOrder) {
  const { line, front = false } = Array.isArray(tail) ? { line: tail } : (tail ?? {}),
    { width: W, height: H } = model.canvas,
    label = labelOf(id),
    p = model.parts.find((part) => part.id === id),
    slider = model.parameters.find((q) => q.id === 'ParamDetail_' + label)
  if (!label || !p || !slider) throw Error('moods.tails needs a detail or swing layer. Check ' + id + '.')
  if (p.warp2d) throw Error(id + ' already bends in two directions.')
  if (
    !Array.isArray(line) ||
    line.length < 3 ||
    line.length > 16 ||
    !line.every((v) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite))
  )
    throw Error('Give the line of ' + id + ' as 3 to 16 points [x, y] in canvas pixels, from the root to the tip.')
  if (line.some(([x, y]) => x < 0 || y < 0 || x > W || y > H))
    throw Error('The line of ' + id + ' leaves the canvas. A tail cut off by the edge shows the cut when it moves.')

  // Even steps along the tail, and a little more at both ends for the outline.
  const { length, point } = follow(line),
    along = [-0.08, -0.04, ...Array.from({ length: STEPS + 1 }, (_, i) => i / STEPS), 1.04, 1.08],
    root = 2,
    center = along.map(point),
    normal = center.map((_, i) => {
      const a = center[Math.max(0, i - 1)],
        b = center[Math.min(center.length - 1, i + 1)],
        l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
      return [-(b[1] - a[1]) / l, (b[0] - a[0]) / l]
    })
  // How far the paint reaches from the line at each step.
  const { data, width, height } = alpha(id),
    reach = along.map(() => 0),
    ends = [0, center.length - 1]
  let painted = 0,
    outside = 0
  for (let y = 0; y < height; y += 2)
    for (let x = 0; x < width; x += 2) {
      if (data[4 * (y * width + x) + 3] < 8) continue
      painted++
      let best = Infinity,
        k = 0
      for (let i = 0; i < center.length; i++) {
        const d = Math.hypot(center[i][0] - x, center[i][1] - y)
        if (d < best) {
          best = d
          k = i
        }
      }
      reach[k] = Math.max(reach[k], best)
      // Paint past the last step has no mesh to show it.
      const [nx, ny] = normal[k],
        past = (x - center[k][0]) * ny - (y - center[k][1]) * nx
      if ((k === ends[0] && past < -3) || (k === ends[1] && past > 3)) outside++
    }
  if (!painted) throw Error(id + ' has no paint.')
  if (outside > painted * 0.004)
    throw Error('The line of ' + id + ' is shorter than its paint. Start at the root and end at the tip.')
  const half = reach.map((_, i) => Math.max(...reach.slice(Math.max(0, i - 2), i + 3)) + 5)
  if (Math.max(...reach) > length * 0.45)
    throw Error('The line of ' + id + ' does not follow its paint. Place the points in the middle of the tail.')

  const cx = W / 2 + p.transform.x,
    cy = H / 2 - p.transform.y,
    box = [cx - p.width / 2, cy - p.height / 2, cx + p.width / 2, cy + p.height / 2]
  const rest = along.flatMap((_, i) =>
    ACROSS.map((k) => [
      Math.min(box[2], Math.max(box[0], center[i][0] + normal[i][0] * half[i] * k)),
      Math.min(box[3], Math.max(box[1], center[i][1] + normal[i][1] * half[i] * k)),
    ])
  )
  const indices = []
  for (let i = 0; i < along.length - 1; i++)
    for (let k = 0; k < ACROSS.length - 1; k++) {
      const a = i * ACROSS.length + k,
        b = a + ACROSS.length
      indices.push(a, a + 1, b, b, a + 1, b + 1)
    }
  const areas = (points) => {
    const out = []
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [points[indices[i]], points[indices[i + 1]], points[indices[i + 2]]]
      out.push((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))
    }
    return out
  }
  const flat = areas(rest)
  if (flat.some((v) => v > 1) && flat.some((v) => v < -1))
    throw Error('The line of ' + id + ' turns more sharply than the tail is wide. Use fewer or smoother points.')

  // The direction changes by bend(s) degrees along the tail. Every step keeps its length.
  const pose = (bend) => {
    const angle = (s) => bend(Math.max(0, Math.min(1, s))) * RAD,
      c = []
    c[root] = center[root]
    for (let i = root - 1; i >= 0; i--) {
      const d = rotate([center[i][0] - center[root][0], center[i][1] - center[root][1]], angle(0))
      c[i] = [center[root][0] + d[0], center[root][1] + d[1]]
    }
    for (let i = root + 1; i < along.length; i++) {
      const d = rotate(
        [center[i][0] - center[i - 1][0], center[i][1] - center[i - 1][1]],
        angle((along[i] + along[i - 1]) / 2)
      )
      c[i] = [c[i - 1][0] + d[0], c[i - 1][1] + d[1]]
    }
    return rest.map((v, j) => {
      const i = Math.floor(j / ACROSS.length),
        d = rotate([v[0] - center[i][0], v[1] - center[i][1]], angle(along[i]))
      return [c[i][0] + d[0], c[i][1] + d[1]]
    })
  }

  // The free end lies right or left of the root, above or below it.
  const free = center.slice(root + STEPS / 2).reduce((sum, v) => [sum[0] + v[0], sum[1] + v[1]], [0, 0]),
    count = center.length - root - STEPS / 2,
    side = free[0] / count < center[root][0] ? -1 : 1,
    stands = free[1] / count < center[root][1]
  // A thick tail takes less bend than a slim one. The inner edge may shrink by about a fifth.
  const slack = (rate) =>
    Math.min(...along.map((s, i) => (s > 0.05 && s <= 1 ? (0.2 * length) / (rate(s) * half[i]) / RAD : Infinity)))
  let wave = Math.min(38, slack((s) => LAG * (0.3 + 0.7 * s))),
    curl = Math.min(85, slack((s) => 2 * s))
  const waving = (a, b) => (s) => wave * (0.3 + 0.7 * s) * (a * Math.cos(LAG * s) + b * Math.sin(LAG * s)),
    curling = (v) => (s) => side * v * curl * s * s
  // Both displacements add up in the player. Keep the ends of all sliders together free of folds.
  const folds = () =>
    [-1, 1].some((a) =>
      [-1, 1].some((b) =>
        [-1, 1].some((c) => {
          const one = pose(waving(a, b)),
            two = pose(curling(c)),
            both = areas(rest.map((v, i) => [0, 1].map((n) => one[i][n] + two[i][n] - v[n])))
          return both.some((v, i) => Math.abs(flat[i]) > 1 && v * flat[i] < 0)
        })
      )
    )
  // The curl folds a thick tail first, so it gives way first.
  while (wave > 4 && folds()) {
    if (curl < wave * 1.3) wave *= 0.92
    curl *= 0.92
  }

  const offsets = (bend) =>
    pose(bend).flatMap(([x, y], i) => [round((x - rest[i][0]) / p.width), round((rest[i][1] - y) / p.height)])
  // Motion that comes from the support was made for the old grid. Read it at the new points.
  const old = p.mesh.vertices,
    columns = old.findIndex((v, i) => i > 1 && i % 2 === 1 && Math.abs(v - old[1]) > 1e-6) >> 1,
    lines = old.length / 2 / columns
  const carry = (from) =>
    rest.flatMap(([x, y]) => {
      const u = ((x - box[0]) / p.width) * (columns - 1),
        v = ((y - box[1]) / p.height) * (lines - 1),
        i = Math.min(columns - 2, Math.floor(u)),
        j = Math.min(lines - 2, Math.floor(v)),
        read = (a, b, n) => from[2 * (b * columns + a) + n]
      return [0, 1].map((n) =>
        round(
          (read(i, j, n) * (1 - u + i) + read(i + 1, j, n) * (u - i)) * (1 - v + j) +
            (read(i, j + 1, n) * (1 - u + i) + read(i + 1, j + 1, n) * (u - i)) * (v - j)
        )
      )
    })
  const uv = p.texture.uv,
    names = Object.fromEntries(['Lift', 'Curl', 'Sway', 'Follow'].map((k) => [k, slider.id + k]))
  p.warps = [
    ...p.warps
      .filter((w) => w.parameter !== slider.id)
      .map((w) => ({ ...w, keyforms: w.keyforms.map((k) => ({ ...k, offsets: carry(k.offsets) })) })),
    { parameter: names.Curl, keyforms: FIVE.map((value) => ({ value, offsets: offsets(curling(value)) })) },
  ]
  // Two shapes a quarter turn apart. As cosine and sine they let the bend travel toward the tip.
  p.warp2d = {
    parameter: names.Sway,
    parameterY: names.Follow,
    valuesX: FIVE,
    valuesY: FIVE,
    keyforms2d: FIVE.flatMap((b) => FIVE.map((a) => ({ offsets: offsets(waving(a, b)) }))),
  }
  p.mesh = {
    vertices: rest.flatMap(([x, y]) => [(x - cx) / p.width, (cy - y) / p.height]),
    uvs: rest.flatMap(([x, y]) => [
      uv.x + ((x - box[0]) / p.width) * uv.width,
      uv.y + ((y - box[1]) / p.height) * uv.height,
    ]),
    indices,
  }
  // Raising and the spring turn the whole tail, so they never distort it.
  const lift = 40,
    give = (stands ? -1 : 1) * 14
  model.deformers.push({
    id: 'tail_' + label,
    parent: p.deformer,
    pivot: { x: center[root][0] - W / 2, y: H / 2 - center[root][1] },
    bindings: [
      { parameter: names.Lift, channel: 'rotate', from: -side * lift, to: side * lift },
      { parameter: slider.id, channel: 'rotate', from: -give, to: give },
    ],
  })
  p.deformer = 'tail_' + label
  const name = slider.name || label
  for (const [k, text] of [
    ['Lift', ' lift'],
    ['Curl', ' curl'],
    ['Sway', ' sway'],
    ['Follow', ' follow through'],
  ])
    model.parameters.push({ id: names[k], name: name + text, min: -1, max: 1, default: 0 })
  const spring = model.physics?.find((q) => q.output.parameter === slider.id)
  if (spring) {
    delete spring.input
    spring.inputs = [
      { parameter: 'ParamBodyAngleX', weight: 1, mode: 'lag' },
      { parameter: 'ParamBodyAngleZ', weight: 0.8, mode: 'lag' },
    ]
    // A heavy tail answers later and settles later.
    spring.stiffness = Math.round(Math.max(22, 44 - 60 * (Math.max(...half) / length)))
    spring.damping = round(0.66 * Math.sqrt(spring.stiffness))
  }
  // Seen from the front, a tail grows behind the body. A cutout keeps the order of its stack.
  if (!front && !keepOrder) {
    const parts = model.parts.filter((q) => q !== p).sort((a, b) => a.order - b.order),
      at = parts.findIndex((q) => /^(?:body|leg_[LR]|shoe_[LR])$/.test(q.id))
    if (at >= 0) {
      parts.splice(at, 0, p)
      parts.forEach((q, i) => (q.order = i))
      model.parts = parts
    }
  }

  // How far the tail leaves the canvas in a pose. The edge would cut it off.
  const spill = (sway, trail, up, bend) => {
    const a = pose(waving(sway, trail)),
      b = pose(curling(bend))
    return Math.max(
      ...rest.map((v, i) => {
        const d = rotate([a[i][0] + b[i][0] - v[0] - center[root][0], a[i][1] + b[i][1] - v[1] - center[root][1]], -side * up * lift * RAD),
          x = center[root][0] + d[0],
          y = center[root][1] + d[1]
        return Math.max(-x, x - W, -y, y - H)
      })
    )
  }
  // The mesh is a little wider than the paint, so a few pixels do not show.
  const room = Math.max(4, spill(0, 0, 0, 0))
  // Find a carriage that keeps the whole movement of a mood on the canvas. Move less if there is no room at all.
  const fits = ({ length, held: [up, bend], move }) => {
    const steps = Array.from({ length: 24 }, (_, i) => move((i / 24) * length, length))
    for (const size of [1, 0.7, 0.45, 0.25, 0])
      for (const [a, b] of [
        [up, bend],
        [up, -bend],
        [up * 0.6, bend * 0.6],
        [up * 0.6, -bend],
        [up * 0.3, bend * 0.4],
        [up * 0.3, -bend * 0.6],
        [0, 0],
      ])
        if (steps.every((m) => spill(m[0] * size, m[1] * size, a + m[2] * size, b + m[3] * size) <= room)) return { lift: a, curl: b, size }
    return { lift: 0, curl: 0, size: 0 }
  }
  return { id, names, fits, limits: { wave: Math.round(wave), curl: Math.round(curl), lift } }
}

// An ear turns around its root. Below zero it folds outward and down, above zero it stands up.
function rigEar(model, id, at, follow) {
  const label = labelOf(id),
    p = model.parts.find((part) => part.id === id),
    slider = model.parameters.find((q) => q.id === 'ParamDetail_' + label),
    face = model.parts.find((part) => part.id === 'face')
  if (!label || !p || !slider) throw Error('moods.ears needs detail or swing layers. Check ' + id + '.')
  if (!at) throw Error('Name the root of ' + id + ' in roots, so that the ear turns where it grows.')
  const { width: W, height: H } = model.canvas,
    x = at[0] - W / 2,
    y = H / 2 - at[1],
    side = x < face.transform.x ? -1 : 1,
    parameter = slider.id + 'Pose',
    // Attached paint such as an inner ear takes part.
    moving = [p, ...model.parts.filter((q) => follow?.[q.id] === id)]
  const points = (q) => {
    const out = []
    for (let i = 0; i < q.mesh.vertices.length; i += 2)
      out.push([q.transform.x + q.mesh.vertices[i] * q.width - x, q.transform.y + q.mesh.vertices[i + 1] * q.height - y])
    return out
  }
  const reach = Math.max(...points(p).map((v) => Math.hypot(...v)))
  for (const q of moving) {
    const from = points(q)
    q.warps ??= []
    q.warps.push({
      parameter,
      keyforms: FIVE.map((value) => ({
        value,
        offsets: from.flatMap((v) => {
          // The foot stays on the head and the turn grows smoothly from there, or the outline would show a kink.
          const u = Math.min(1, Math.hypot(...v) / (0.8 * reach)),
            free = u * u * (3 - 2 * u),
            grow = 1 + free * (value < 0 ? 0.16 : 0.06) * value,
            turned = rotate(v, free * side * (value < 0 ? 46 : 9) * value * RAD)
          return [round((turned[0] * grow - v[0]) / q.width), round((turned[1] * grow - v[1]) / q.height)]
        }),
      })),
    })
  }
  model.parameters.push({ id: parameter, name: (slider.name || label) + ' pose', min: -1, max: 1, default: 0 })
  return { id, parameter, character: side < 0 ? 'R' : 'L' }
}

const wheel = (t, period) => (2 * Math.PI * t) / period
const circle = (t, period, size, across = 1) => [size * Math.cos(wheel(t, period)), size * across * Math.sin(wheel(t, period))]
// A lash rests at the side for a moment before it returns.
const lash = (t, period) => Math.tanh(3.2 * Math.sin(wheel(t, period)))
const blip = (t, at, length) => (t > at && t < at + length ? Math.sin((Math.PI * (t - at)) / length) ** 2 : 0)

// Each mood gives sway, follow, change of lift and curl over time, the carriage [lift, curl] and the ears.
// Carriage and rhythm tell moods apart, speed alone does not.
const SHARED = {
  calm: {
    length: 8.4,
    about: 'Calm, a slow sweep',
    held: [0.05, 0.1],
    move: (t, d) => [...circle(t, d / 2, 0.5), 0.05 * Math.sin(wheel(t, d / 2)), 0.12 * Math.cos(wheel(t, d / 2))],
    ear: (t, d, i) => -0.4 * blip(t, d * (0.31 + 0.37 * i), 0.3),
  },
  sad: {
    length: 6,
    fade: 0.8,
    about: 'Sad, hanging low and hardly moving',
    held: [-0.5, 0.45],
    move: (t) => [...circle(t, 6, 0.14), 0, 0],
    ear: () => -0.65,
  },
  afraid: {
    length: 2,
    fade: 0.25,
    about: 'Afraid, tucked away and trembling',
    held: [-0.7, 0.7],
    move: (t) => [...circle(t, 0.2, 0.05), 0, 0],
    ear: () => -1,
  },
  surprised: {
    length: 3,
    fade: 0.15,
    about: 'Startled, stiff and raised',
    held: [0.4, -0.15],
    move: (t) => [...circle(t, 0.25, 0.04), 0, 0],
    ear: () => 1,
  },
}
const MOODS = {
  cat: {
    ...SHARED,
    happy: {
      length: 3,
      about: 'Happy, carried high with a hooked tip',
      held: [0.3, 0.6],
      move: (t) => [...circle(t, 1.5, 0.16), 0, 0.1 * Math.sin(wheel(t, 3))],
      ear: () => -0.15,
    },
    annoyed: {
      length: 3.6,
      fade: 0.3,
      about: 'Annoyed, lashing with short stops',
      held: [0.05, 0],
      move: (t) => [0.95 * lash(t, 1.8), 0.95 * lash(t - 0.16, 1.8), 0, 0],
      ear: () => -0.8,
    },
  },
  dog: {
    ...SHARED,
    happy: {
      length: 1.2,
      fade: 0.3,
      about: 'Happy, wagging fast',
      held: [0.2, 0],
      // The whole tail swings at its root, and the tip comes a moment later.
      move: (t) => [...circle(t - 0.07, 0.4, 0.9, 0.5), -0.5 * Math.cos(wheel(t, 0.4)), 0],
      ear: () => -0.2,
    },
    annoyed: {
      length: 2,
      fade: 0.3,
      about: 'Tense, raised and quivering',
      held: [0.55, 0],
      move: (t) => [...circle(t, 0.5, 0.1), 0, 0],
      ear: () => 0.7,
    },
  },
}
const GUESS = [
  ['afraid', /afraid|fear|scare|nervous|anxious|worr|panic/i],
  ['annoyed', /ang(?:ry|er)|annoy|irritat|furious|grump|pout|displeas|cross$/i],
  ['sad', /sad|unhapp|chagrin|cry|tear|disappoint|lonely|gloom|tired|sleep/i],
  ['surprised', /surpris|shock|startl|amaz/i],
  ['happy', /smil|laugh|happy|joy|delight|pleased|excite|proud|love|cheer|grin/i],
]

// Give tails and ears their controls. Returns the moods as a function of time for scenes and loops.
export function rigMoods(model, moods, { alpha, roots, follow: attached, keepOrder } = {}) {
  if (!moods || typeof moods !== 'object' || Array.isArray(moods)) throw Error('Export moods as an object with tails or ears.')
  const stray = Object.keys(moods).find((k) => !['animal', 'tails', 'ears', 'faces', 'scene'].includes(k))
  if (stray) throw Error('Unknown setting ' + stray + ' in moods. Use animal, tails, ears, faces and scene.')
  if (moods.scene !== undefined && typeof moods.scene !== 'function') throw Error('Give moods.scene as a function of seconds.')
  const { animal = 'cat', tails = {}, ears = [] } = moods,
    book = Object.hasOwn(MOODS, animal) && MOODS[animal]
  if (!book) throw Error('Use cat or dog for moods.animal. They wag for opposite reasons.')
  if (!Array.isArray(ears)) throw Error('Give moods.ears as a list of layer IDs.')
  if (!Object.keys(tails).length && !ears.length) throw Error('Name at least one tail or ear in moods.')
  for (const [piece, driver] of Object.entries(attached ?? {}))
    if (Object.hasOwn(tails, driver)) throw Error('Paint ' + piece + ' on ' + driver + ' itself. A tail with a line has no followers.')
  const rigs = Object.entries(tails).map(([id, tail]) => rigTail(model, id, tail, alpha, keepOrder)),
    pairs = ears.map((id) => rigEar(model, id, Array.isArray(roots?.[id]) ? roots[id] : roots?.[id]?.at, attached))
  const held = new Map(Object.entries(book).map(([mood, entry]) => [mood, rigs.map(({ fits }) => fits(entry))]))
  const one = (mood, t, length = book[mood].length) => {
    const { move, ear } = book[mood],
      values = {}
    rigs.forEach(({ names }, i) => {
      // Several tails follow one another instead of moving as a block.
      const [sway, trail, up, bend] = move((t + i * 0.13 * length) % length, length),
        { lift, curl, size } = held.get(mood)[i]
      Object.assign(values, {
        [names.Sway]: size * sway,
        [names.Follow]: size * trail,
        [names.Lift]: lift + size * up,
        [names.Curl]: curl + size * bend,
      })
    })
    pairs.forEach(({ parameter }, i) => (values[parameter] = ear(t % length, length, i)))
    for (const k of Object.keys(values)) values[k] = Math.max(-1, Math.min(1, values[k]))
    return values
  }
  // For a scene: a name, or weights such as { calm: 0.4, happy: 0.6 } to pass from one to the other.
  const at = (mix, t) => {
    const parts = typeof mix === 'string' ? { [mix]: 1 } : mix,
      out = {}
    for (const [mood, weight] of Object.entries(parts ?? {})) {
      if (!Object.hasOwn(book, mood)) throw Error('Unknown mood ' + mood + '. Use ' + Object.keys(book).join(', ') + '.')
      // A scene lasts ten seconds. Whole turns within that time let its end meet its start.
      const pace = (Math.max(1, Math.round(10 / book[mood].length)) * book[mood].length) / 10
      if (!Number.isFinite(weight)) throw Error('Give the weight of ' + mood + ' as a number.')
      for (const [id, v] of Object.entries(one(mood, t * pace))) out[id] = (out[id] ?? 0) + weight * v
    }
    if (!Object.keys(out).length) throw Error('Return a mood or weights from moods.scene.')
    for (const id of Object.keys(out)) out[id] = Math.max(-1, Math.min(1, out[id]))
    return out
  }
  // Moods that had to give up part of their movement, for the report.
  const cramped = [...held].filter(([, list]) => list.some(({ size }) => size < 1)).map(([mood]) => mood)
  return { book, rigs, pairs, one, at, animal, cramped }
}

// Drop keys that lie on the straight line between their neighbours.
function thin(keys) {
  const keep = [keys[0]]
  let from = 0
  while (from < keys.length - 1) {
    let to = from + 1
    const straight = (end) => {
      for (let i = from + 1; i < end; i++) {
        const u = (keys[i][0] - keys[from][0]) / (keys[end][0] - keys[from][0])
        if (Math.abs(keys[from][1] + (keys[end][1] - keys[from][1]) * u - keys[i][1]) > 0.004) return false
      }
      return true
    }
    while (to < keys.length - 1 && straight(to + 1)) to++
    keep.push(keys[to])
    from = to
  }
  return keep
}

// Write the moods into the model, after the scenes and expressions. Idle starts by itself in every Iki player. The loop of an expression has the
// name of the expression, so a player only has to ask for both.
export function moodLoops(model, moods, { book, one, at, pairs, animal, rigs, cramped }) {
  const faces = moods.faces ?? {},
    expressions = model.expressions ?? []
  for (const [id, mood] of Object.entries(faces)) {
    if (!expressions.some((e) => e.id === id)) throw Error('moods.faces names the unknown expression ' + id + '.')
    if (!Object.hasOwn(book, mood)) throw Error('Unknown mood ' + mood + '. Use ' + Object.keys(book).join(', ') + '.')
  }
  const curves = (mood, length, wink) => {
    const count = Math.round(length * 30),
      rows = Array.from({ length: count + 1 }, (_, i) => one(mood, i === count ? 0 : (i / count) * length, length))
    return Object.keys(rows[0]).map((parameter) => ({
      parameter,
      interpolation: 'linear',
      keys: thin(
        rows.map((row, i) => [
          i === count ? length : round((i / count) * length),
          round(parameter === wink ? Math.min(row[parameter], -0.7) : row[parameter]),
        ])
      ),
    }))
  }
  const loop = (mood, wink) => {
    const { length, fade = 0.5, about } = book[mood]
    return [{ description: about, duration: length, fadeIn: fade, fadeOut: 0.5, curves: curves(mood, length, wink) }]
  }
  // A scene without values of its own for tail and ears would hold them still.
  if (moods.scene && !model.motions?.Rehearsal) throw Error('moods.scene needs an exported scene(t).')
  for (const [name, clips] of Object.entries(model.motions ?? {}))
    if ((name === 'Rehearsal' || name.startsWith('Scene_')) && clips[0]?.duration === 10) {
      const play = name === 'Rehearsal' && moods.scene ? moods.scene : () => 'calm',
        rows = Array.from({ length: 301 }, (_, i) => at(play(i / 30), i / 30)),
        keyed = new Set(clips[0].curves.map((c) => c.parameter))
      for (const parameter of Object.keys(rows[0]).filter((id) => !keyed.has(id)))
        clips[0].curves.push({
          parameter,
          interpolation: 'linear',
          keys: thin(rows.map((row, i) => [i === 300 ? 10 : round(i / 30), round(row[parameter])])),
        })
    }
  model.loops ??= {}
  // Loops made for the head keep their acting, and the tail goes on calmly.
  for (const clips of Object.values(model.loops))
    for (const clip of clips) {
      const turns = Math.max(1, Math.round(clip.duration / book.calm.length))
      const calm = curves('calm', clip.duration / turns)
      clip.curves.push(
        ...calm.map((c) => ({
          ...c,
          keys: Array.from({ length: turns }, (_, n) =>
            c.keys.slice(n ? 1 : 0).map(([t, v]) => [round(t + (n * clip.duration) / turns), v])
          ).flat(),
        }))
      )
    }
  if (!Object.hasOwn(model.loops, 'Idle')) model.loops.Idle = loop('calm')
  const chosen = {}
  for (const { id, parameters } of expressions) {
    const mood = faces[id] ?? GUESS.find(([, words]) => words.test(id))?.[0] ?? 'calm',
      shut = ['L', 'R'].filter((s) => parameters.some((q) => q.parameter === 'ParamEye' + s + 'Open' && q.value < 0.4)),
      // A wink takes the ear of the same side along.
      wink = shut.length === 1 && pairs.find((e) => e.character === shut[0])?.parameter
    chosen[id] = mood
    if (mood === 'calm' && !wink) continue
    if (Object.hasOwn(model.loops, id)) throw Error('The model already has a loop named ' + id + '.')
    model.loops[id] = loop(mood, wink)
  }
  return { animal, tails: Object.fromEntries(rigs.map(({ id, limits }) => [id, limits])), faces: chosen, cramped }
}
