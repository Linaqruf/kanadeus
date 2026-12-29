// Soft areas on a painted layer: they lag behind the body, settle again and can
// change their size. Everything outside an area keeps its place.
const letters = /^[A-Za-z][A-Za-z0-9]{0,23}$/

// Split every triangle in four. Existing bends stay the same.
function refine(part) {
  const { mesh } = part,
    pairs = [],
    known = new Map()
  let next = mesh.vertices.length / 2
  const middle = (a, b) => {
    const key = a < b ? a + '_' + b : b + '_' + a
    if (!known.has(key)) {
      known.set(key, next++)
      pairs.push([a, b])
    }
    return known.get(key)
  }
  const indices = []
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a, b, c] = mesh.indices.slice(i, i + 3),
      ab = middle(a, b),
      bc = middle(b, c),
      ca = middle(c, a)
    indices.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca)
  }
  const extend = (list) => {
    const out = [...list]
    for (const [a, b] of pairs)
      out.push((list[2 * a] + list[2 * b]) / 2, (list[2 * a + 1] + list[2 * b + 1]) / 2)
    return out
  }
  mesh.vertices = extend(mesh.vertices)
  mesh.uvs = extend(mesh.uvs)
  mesh.indices = indices
  for (const k of [...(part.warps ?? []).flatMap((w) => w.keyforms), ...(part.warp2d?.keyforms2d ?? [])])
    k.offsets = extend(k.offsets)
}

const points = (part) =>
  Array.from({ length: part.mesh.vertices.length / 2 }, (_, i) => [
    part.transform.x + part.mesh.vertices[2 * i] * part.width,
    part.transform.y + part.mesh.vertices[2 * i + 1] * part.height,
  ])

// The smallest triangle in any pose compared with rest. Below zero it turned over.
// Overlapping areas add up, so try their poses together.
function tightest(part, at, moves) {
  const { indices } = part.mesh,
    area = ([a, b], [c, d], [e, f]) => (c - a) * (f - b) - (e - a) * (d - b)
  let least = 1,
    names = []
  for (let i = 0; i < indices.length; i += 3) {
    const ids = indices.slice(i, i + 3),
      rest = area(...ids.map((k) => at[k])),
      here = moves.filter(({ poses }) => poses.some((p) => ids.some((k) => p[2 * k] || p[2 * k + 1])))
    if (Math.abs(rest) < 1e-9 || !here.length) continue
    if (here.length > 4) throw Error('Let up to four soft areas overlap. Check ' + here.map((m) => m.name).join(', ') + '.')
    let sums = [ids.map((k) => at[k])]
    for (const { poses } of here)
      sums = sums.flatMap((s) => poses.map((p) => s.map(([x, y], j) => [x + p[2 * ids[j]], y + p[2 * ids[j] + 1]])))
    for (const corners of sums) {
      const now = area(...corners) / rest
      if (now < least) [least, names] = [now, here.map((m) => m.name)]
    }
  }
  return { least, names }
}

export function soften(model, list) {
  if (!Array.isArray(list) || !list.length || list.length > 8) throw Error('Export soft as a list of one to eight areas.')
  const have = new Set(model.parameters.map((p) => p.id)),
    report = [],
    plans = []
  for (const item of list) {
    const { name, layer = 'body', areas, weight = 0.5, amount = 1, resize = false } = item ?? {}
    if (!letters.test(name ?? '')) throw Error('Name each soft area with up to 24 letters or digits.')
    if (typeof layer !== 'string' || !/^\w+$/.test(layer)) throw Error(`Give the layer of ${name} as the name of a part, for example body.`)
    if (typeof resize !== 'boolean') throw Error(`Use true or false for resize of ${name}.`)
    for (const [key, v] of Object.entries({ weight, amount }))
      if (!Number.isFinite(v) || v < 0 || v > 1) throw Error(`Use a ${key} from 0 to 1 for ${name}.`)
    if (
      !Array.isArray(areas) ||
      !areas.length ||
      !areas.every((a) => [a?.at, a?.size].every((p) => p?.length === 2 && p.every(Number.isFinite)) && Math.min(...a.size) >= 4)
    )
      throw Error(`Give ${name} areas with at: [x, y] and size: [half width, half height] in canvas pixels.`)
    if (areas.some(({ size: [w, h] }) => w > model.canvas.width / 2 || h > model.canvas.height / 2))
      throw Error(`An area of ${name} is larger than the canvas. Size counts from the middle to the edge.`)
    const side = /^arm_([LR])$/.exec(layer)?.[1],
      wanted = side ? new RegExp(`^(arm|elbow|forearm)_${side}$`) : new RegExp(`^(${layer}|(piece|under|detail|swing)_${layer}__.+)$`)
    const parts = model.parts.filter((p) => wanted.test(p.id) && p.mesh)
    if (!parts.length) throw Error(`${name} needs the layer ${layer}.`)

    const bounce = 'ParamDetail_' + name,
      sway = bounce + 'Side',
      size = 'ParamSize_' + name
    for (const id of [bounce, sway, size]) if (have.has(id)) throw Error('Duplicate soft area ' + name)
    const label = name.replace(/(?<=[a-z0-9])(?=[A-Z])/g, ' ')
    model.parameters.push(
      { id: bounce, name: label + ' up and down', min: -1, max: 1, default: 0 },
      { id: sway, name: label + ' sideways', min: -1, max: 1, default: 0 }
    )
    if (resize) model.parameters.push({ id: size, name: label + ' size', min: -1, max: 1, default: 0 })
    for (const p of model.parameters) have.add(p.id)

    const spots = areas.map(({ at: [x, y], size: [w, h] }) => ({ x: x - model.canvas.width / 2, y: model.canvas.height / 2 - y, w, h }))
    // The side that faces a neighbor has little room to grow.
    for (const a of spots) {
      const other = spots.find((b) => b !== a && Math.abs(a.x - b.x) < a.w + b.w && Math.abs(a.y - b.y) < a.h + b.h)
      a.inner = other ? Math.sign(other.x - a.x) : 0
    }
    plans.push({ name, layer, parts, areas, spots, weight, amount, resize, bounce, sway, size })
  }

  // Refine every mesh first, so all areas of a layer share the same points.
  for (const { parts, areas } of plans)
    for (const part of parts) {
      const near = Math.min(...areas.flatMap((a) => a.size)) / 4
      for (let i = 0; i < 6; i++) {
        const at = points(part),
          { indices } = part.mesh
        let longest = 0
        for (let k = 0; k < indices.length; k += 3) {
          const [a, b, c] = indices.slice(k, k + 3).map((j) => at[j])
          for (const [p, q] of [[a, b], [b, c], [c, a]]) longest = Math.max(longest, Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1]))
        }
        if (longest <= near || at.length > 1500) break
        refine(part)
      }
    }

  const moves = new Map()
  for (const { name, layer, parts, spots, weight, amount, resize, bounce, sway, size } of plans) {
    // More weight swings further and slower. A larger size hangs lower and swings further as well.
    const travel = amount * (0.1 + 0.12 * weight),
      swing = (s) => 1 + (s > 0 ? 0.35 : 0.5) * s
    const field = (at, move) =>
      at.flatMap(([px, py]) => {
        // Neighbors share the skin between them. It follows both, but never further than one of them alone.
        let dx = 0,
          dy = 0,
          sum = 0,
          still = 1
        for (const { x, y, w, h, inner } of spots) {
          const u = (px - x) / w,
            v = (py - y) / h,
            r = u * u + v * v
          if (r >= 1) continue
          const k = (1 - r) ** 2,
            [a, b] = move(px - x, py - y, w, h, inner)
          dx += k * a
          dy += k * b
          sum += k
          still *= 1 - k
        }
        return sum ? [((1 - still) * dx) / sum, ((1 - still) * dy) / sum] : [0, 0]
      })
    const grown = (s) => (x, y, w, h, inner) => {
      const g = s * (s > 0 ? 0.3 : 0.26),
        t = Math.max(0, Math.min(1, (2 * inner * x) / w))
      return [g * x * (1 - 0.65 * t * t * (3 - 2 * t)), g * y - h * 0.1 * weight * s]
    }
    let touched = 0
    for (const part of parts) {
      const at = points(part),
        up = field(at, (x, y, w, h) => [0, h * travel]),
        across = field(at, (x, y, w) => [w * travel * 0.7, 0])
      if (![...up, ...across].some(Boolean)) continue
      touched++
      const scale = (values) => values.map((v, i) => Math.round((v / (i % 2 ? part.height : part.width)) * 1e6) / 1e6)
      // One layer can tie size and swing together once. Further areas grow and hang lower, but keep their swing.
      const tied = resize && !part.warp2d,
        reach = tied ? swing : () => 1,
        steps = resize ? [-1, 0, 1] : [0],
        sizes = steps.map((s) => (s ? field(at, grown(s)) : up.map(() => 0))),
        poses = steps.map((s, j) => [-1, 0, 1].map((b) => up.map((v, i) => sizes[j][i] + b * reach(s) * v)))
      if (!moves.has(part)) moves.set(part, [])
      moves.get(part).push({
        name,
        poses: poses
          .filter((_, j) => !resize || steps[j])
          .flatMap(([low, , high]) => [low, high])
          .flatMap((p) => [-1, 1].map((b) => p.map((v, i) => v + b * across[i]))),
      })
      part.warps ??= []
      if (tied) {
        part.warp2d = {
          parameter: bounce,
          parameterY: size,
          valuesX: [-1, 0, 1],
          valuesY: steps,
          keyforms2d: poses.flat().map((p) => ({ offsets: scale(p) })),
        }
      } else {
        part.warps.push({ parameter: bounce, keyforms: [-1, 0, 1].map((value) => ({ value, offsets: scale(up.map((v) => v * value)) })) })
        if (resize) part.warps.push({ parameter: size, keyforms: steps.map((value, j) => ({ value, offsets: scale(sizes[j]) })) })
      }
      part.warps.push({
        parameter: sway,
        keyforms: [-1, 0, 1].map((value) => ({ value, offsets: scale(across.map((v) => v * value)) })),
      })
    }
    if (!touched) throw Error(`${name} does not touch ${layer}. Check its position.`)

    // Speeds chosen by eye: about 2.4 swings per second for light areas, 1.3 for heavy ones.
    const hz = 2.4 - 1.1 * weight,
      w0 = 2 * Math.PI * hz,
      damping = 2 * (0.32 - 0.1 * weight) * w0
    const drive = (pairs) =>
      pairs.filter(([id]) => have.has(id)).map(([parameter, share]) => ({ parameter, weight: share, mode: 'lag' }))
    model.physics ??= []
    for (const [id, parameter, inputs] of [
      ['Up', bounce, drive([['ParamBodyAngleY', 1.1], ['ParamArmL', 0.25], ['ParamArmR', 0.25], ['ParamBreath', 0.3], [size, 0.5]])],
      ['Side', sway, drive([['ParamBodyAngleX', 1], ['ParamBodyAngleZ', 1], ['ParamStance', 0.8]])],
    ])
      if (inputs.length)
        model.physics.push({
          id: 'soft_' + name + id,
          inputs,
          output: { parameter, scale: 1 },
          mass: 1,
          stiffness: Math.round(w0 * w0 * 10) / 10,
          damping: Math.round(damping * 100) / 100,
        })
    report.push({ name, layer, parts: touched, resize })
  }
  for (const [part, list] of moves) {
    const { least, names } = tightest(part, points(part), list)
    if (least < 0.15) throw Error(`${names.join(' and ')} would fold. Move the areas apart, make them larger or lower the amount.`)
    for (const r of report) if (names.includes(r.name)) r.tightest = Math.min(r.tightest ?? 1, Math.round(least * 100) / 100)
  }
  return report
}
