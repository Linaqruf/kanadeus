// An accessory normally hangs, so its bend holds the top edge. An ear, a raised tail or a tentacle grows from
// another side. Hold the named point instead and let the bend increase toward the far end.
export function rootBends(model, roots) {
  if (!roots || typeof roots !== 'object' || Array.isArray(roots) || !Object.keys(roots).length)
    throw Error('Export roots as a map of layer IDs to points, for example { swing_body__20Tail: [600, 980] }.')
  const { width, height } = model.canvas
  for (const [id, root] of Object.entries(roots)) {
    const { at, angle = 10, stiff = false } = Array.isArray(root) ? { at: root } : (root ?? {})
    const p = model.parts.find((part) => part.id === id),
      label = /^(?:detail|swing)_.+?__(.+)$/.exec(id)?.[1],
      bend = label && p?.warps?.find((w) => w.parameter === 'ParamDetail_' + label)
    if (!bend) throw Error('roots needs a detail or swing layer. Check ' + id + '.')
    if (!Array.isArray(at) || at.length !== 2 || !at.every(Number.isFinite))
      throw Error('Give the root of ' + id + ' as [x, y] in canvas pixels.')
    if (!Number.isFinite(angle) || angle <= 0 || angle > 30)
      throw Error('Use an angle above 0 and up to 30 degrees for ' + id + '.')
    const x = at[0] - width / 2 - p.transform.x,
      y = height / 2 - at[1] - p.transform.y
    if (Math.abs(x) > p.width / 2 + 1 || Math.abs(y) > p.height / 2 + 1)
      throw Error('The root of ' + id + ' lies outside its paint. Check the point ' + at.join(', ') + '.')
    const points = []
    for (let i = 0; i < p.mesh.vertices.length; i += 2)
      points.push([p.mesh.vertices[i] * p.width - x, p.mesh.vertices[i + 1] * p.height - y])
    const reach = Math.max(...points.map((v) => Math.hypot(...v)))
    // A positive value carries the free end to the right, whether the piece hangs or stands. The springs rely on it.
    // A piece that points sideways counts as hanging. Its root may lie a little above or below its middle.
    const side = y < -Math.abs(x) / 2 ? -1 : 1
    bend.keyforms = [-1, 0, 1].map((value) => ({
      value,
      offsets: points.flatMap(([dx, dy]) => {
        const turn = ((value * side * angle * Math.PI) / 180) * (stiff ? 1 : Math.hypot(dx, dy) / reach),
          c = Math.cos(turn),
          s = Math.sin(turn)
        return [(dx * c - dy * s - dx) / p.width, (dx * s + dy * c - dy) / p.height]
      }),
    }))
  }
}
