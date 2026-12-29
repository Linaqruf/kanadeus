// Turn the gaps of all frames into a few named spots, a sheet and one flag.
import { loadImage } from '@napi-rs/canvas'

// `found` lists { pose, gaps, more } for test poses and { time, gaps, more } for the scene.
// `more` counts the gaps of that frame that were not looked at.
// `open` looks at one gap again and returns its parts and pictures, or nothing for a natural opening.
export async function gapSpots(found, height, open) {
  const places = [],
    reach = height * 0.04
  const items = found.flatMap(({ gaps, more, ...at }) => gaps.map((gap) => ({ ...at, gap })))
  // Lead with the scene. That is what the client sees.
  items.sort((a, b) => (a.time === undefined) - (b.time === undefined) || b.gap.size - a.gap.size)
  for (const item of items) {
    const [x, y, w, h] = item.gap.box
    const place = places.find(([{ gap }]) => {
      const [left, top, width, height] = gap.box
      return (
        Math.abs(x + w / 2 - left - width / 2) < width / 2 + reach &&
        Math.abs(y + h / 2 - top - height / 2) < height / 2 + reach
      )
    })
    if (place) place.push(item)
    else places.push([item])
  }
  // Start with what paint covered at rest. Openings in the drawing come last.
  const most = (place) => Math.max(...place.map(({ gap }) => gap.covered))
  places.sort((a, b) => Math.round(most(b)) - Math.round(most(a)))
  // One seam often opens in several places. The two parts beside it tell seams apart.
  const spots = new Map(),
    shown = 20
  for (const place of places.slice(0, shown)) {
    for (const worst of place.slice(0, 3)) {
      const view = await open(worst.time ?? worst.pose, worst.gap.box)
      if (!view?.parts.length) continue
      const parts = view.parts.slice(0, 2).sort(),
        key = parts.join()
      if (!spots.has(key)) spots.set(key, { parts, worst, view, scene: new Set(), poses: new Set() })
      const { scene, poses } = spots.get(key)
      for (const { time, pose } of place) time === undefined ? poses.add(pose) : scene.add(time)
      break
    }
  }
  // Say what the limits left out instead of dropping it unseen.
  const cut = found.filter((f) => f.more),
    limit = {
      frames: cut.length,
      gaps: cut.reduce((a, f) => a + f.more, 0),
      places: Math.max(0, places.length - shown),
    }
  return {
    spots: [...spots.values()].map((spot) => ({
      ...spot,
      scene: [...spot.scene].sort((a, b) => a - b),
      poses: [...spot.poses],
    })),
    limit: limit.gaps || limit.places ? limit : null,
  }
}

const where = ({ parts, worst }, { width, height }) => {
  const [x, y, w, h] = worst.gap.box
  if (parts.length > 1) return 'between ' + parts.join(' and ')
  // A cropped figure has swayed off the frame.
  const edge = !x || !y || x + w === width || y + h === height
  return (edge ? 'at the picture edge of ' : 'inside ') + parts[0]
}

export async function gapSheet({ spots, limit }, report, sheet, rest) {
  report.gaps = spots.map(({ parts, scene, poses, worst }) => ({
    parts,
    scene,
    poses,
    worst: worst.time ?? worst.pose,
    box: worst.gap.box.map((v) => Math.round((v * report.modelSize.width) / report.width)),
  }))
  if (limit) {
    report.gapLimit = limit
    const left = []
    if (limit.gaps) left.push(limit.gaps + ' gaps in ' + limit.frames + ' frames or poses')
    if (limit.places) left.push(limit.places + ' places')
    report.flags.push('The search for background inside the character left out ' + left.join(' and ') + '. Look at 10-depth and 15-travel.')
  }
  if (!spots.length) return
  const cells = []
  for (const spot of spots.slice(0, 6)) {
    const { worst, view } = spot,
      [x, y, w, h] = worst.gap.box
    const cw = Math.min(report.width, Math.max(w * 1.5, report.height / 5)),
      ch = Math.min(report.height, Math.max(h * 1.3, report.height / 5))
    const box = [
      Math.max(0, Math.min(report.width - cw, x + w / 2 - cw / 2)),
      Math.max(0, Math.min(report.height - ch, y + h / 2 - ch / 2)),
      cw,
      ch,
    ]
    const at = worst.time === undefined ? worst.pose : worst.time.toFixed(1) + ' s'
    const picture = (png) => loadImage(Buffer.from(png, 'base64'))
    cells.push(
      { label: 'Rest · ' + where(spot, report), image: rest, box },
      { label: 'As seen · ' + at, image: await picture(view.seen), box },
      { label: 'Marked · ' + at, image: await picture(view.marked), box }
    )
  }
  sheet('28-gaps', 'Background inside the character · covered at rest, open in motion', cells, 3, 400, 380)
  const scene = spots.filter((s) => s.scene.length)
  report.flags.push(
    scene.length
      ? 'Background shows through in the scene ' +
          scene
            .slice(0, 3)
            .map((s) => where(s, report) + ' at ' + s.worst.time.toFixed(1) + ' s')
            .join(', ') +
          '. See 28-gaps.'
      : 'Background shows through in test poses ' + spots.slice(0, 3).map((s) => where(s, report)).join(', ') + '. See 28-gaps.'
  )
}
