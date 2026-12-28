// Find where the background shows through the character in a pose.
// Compare with the rest pose afterwards. An open space in the drawing is no tear.
const solid = 128

// One coverage value per sample from WebGL pixels, which start at the bottom row.
export function coverage(pixels, width, height) {
  const alpha = new Uint8Array(width * height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) alpha[(height - 1 - y) * width + x] = pixels[4 * (y * width + x) + 3]
  return alpha
}

// `alpha` and `rest` come from coverage(). `least` is the smallest area that counts, in samples.
export function findGaps(alpha, rest, width, height, least = 1) {
  const total = width * height,
    seen = new Uint8Array(total),
    queue = new Int32Array(total)
  let size = 0
  function flood() {
    for (let done = 0; done < size; done++) {
      const i = queue[done],
        x = i % width
      for (let side = 0; side < 4; side++) {
        const j = side === 0 ? i - 1 : side === 1 ? i + 1 : side === 2 ? i - width : i + width
        if ((side === 0 && x === 0) || (side === 1 && x === width - 1) || j < 0 || j >= total) continue
        if (seen[j] || alpha[j] >= solid) continue
        seen[j] = 1
        queue[size++] = j
      }
    }
  }
  // Enter from the frame, except where a cropped figure reaches it.
  const enter = (i) => {
    if (seen[i] || alpha[i] >= solid || rest[i] >= solid) return
    seen[i] = 1
    queue[size++] = i
  }
  for (let x = 0; x < width; x++) [x, total - 1 - x].forEach(enter)
  for (let y = 0; y < height; y++) [y * width, y * width + width - 1].forEach(enter)
  flood()
  const gaps = []
  for (let start = 0; start < total; start++) {
    if (seen[start] || alpha[start] >= solid) continue
    seen[start] = 1
    queue[0] = start
    size = 1
    flood()
    if (size < least) continue
    const samples = queue.slice(0, size)
    let covered = 0
    for (const i of samples) if (rest[i] >= solid) covered++
    let left = width,
      right = 0,
      bottom = 0
    for (const i of samples) {
      const x = i % width
      if (x < left) left = x
      if (x > right) right = x
      if (i > bottom) bottom = i
    }
    const top = Math.floor(start / width)
    gaps.push({
      size,
      box: [left, top, right - left + 1, Math.floor(bottom / width) - top + 1],
      covered: covered / size,
      samples,
    })
  }
  return gaps.sort((a, b) => b.size - a.size)
}

// Points along the outline of a gap. `part` lies on the paint beside it, `gap` just inside.
export function outline({ samples }, alpha, width, height, count = 16) {
  const inside = new Set(samples),
    points = []
  for (const i of samples) {
    const x = i % width,
      y = Math.floor(i / width)
    for (const [dx, dy] of [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ]) {
      if (inside.has(i + dx + dy * width)) continue
      // Step past the soft edge on both sides.
      const px = x + 3 * dx,
        py = y + 3 * dy
      if (px < 0 || py < 0 || px >= width || py >= height || alpha[py * width + px] < solid) continue
      let depth = 0
      while (depth < 3 && inside.has(i - (depth + 1) * (dx + dy * width))) depth++
      points.push({ part: [px, py], gap: [x - depth * dx, y - depth * dy] })
    }
  }
  const step = Math.max(1, points.length / count)
  return Array.from({ length: Math.min(count, points.length) }, (_, n) => points[Math.floor(n * step)])
}

// Was this point painted at rest? Nobody knows beyond the frame, so call it painted.
export const painted = (rest, width, height, x, y) =>
  x < 0 || y < 0 || x >= width || y >= height || rest[y * width + x] >= solid
