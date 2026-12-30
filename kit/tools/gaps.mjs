// Turn the gaps of all frames into a few named spots, a sheet and one flag.
import { loadImage } from '@napi-rs/canvas'

// `found` lists { pose, gaps, more } for test poses and { time, gaps, more } for the scene.
// Every gap was followed back to rest in its own frame and names the parts beside it, the longest side first.
// `more` counts the gaps of that frame that were not looked at.
export function gapSpots(found) {
  const items = found.flatMap(({ gaps, more, ...at }) => gaps.map((gap) => ({ ...at, gap })))
  // Lead with the scene. That is what the client sees.
  items.sort((a, b) => (a.time === undefined) - (b.time === undefined) || b.gap.size - a.gap.size)
  // The two parts beside a seam name it. One gap can touch more parts, so count it for a seam that is already
  // listed as long as both of its parts are beside it.
  const spots = []
  for (const worst of items) {
    const all = worst.gap.parts
    let spot = spots.find(({ parts }) => parts.length === Math.min(2, all.length) && parts.every((id) => all.includes(id)))
    if (!spot) spots.push((spot = { parts: all.slice(0, 2).sort(), worst, scene: new Set(), poses: new Set() }))
    if (worst.time === undefined) spot.poses.add(worst.pose)
    else spot.scene.add(worst.time)
  }
  // Say what the limit left out instead of dropping it unseen.
  const cut = found.filter((f) => f.more)
  return {
    spots: spots.map((spot) => ({
      ...spot,
      scene: [...spot.scene].sort((a, b) => a - b),
      poses: [...spot.poses],
    })),
    limit: cut.length ? { frames: cut.length, gaps: cut.reduce((a, f) => a + f.more, 0) } : null,
  }
}

const where = ({ parts, worst }, { width, height }) => {
  const [x, y, w, h] = worst.gap.box
  if (parts.length > 1) return 'between ' + parts.join(' and ')
  // A cropped figure has swayed off the frame.
  const edge = !x || !y || x + w === width || y + h === height
  return (edge ? 'at the picture edge of ' : 'inside ') + parts[0]
}

// `open` draws one gap again and returns it as seen and marked.
export async function gapSheet({ spots, limit }, report, sheet, rest, open) {
  report.gaps = spots.map(({ parts, scene, poses, worst }) => ({
    parts,
    scene,
    poses,
    worst: worst.time ?? worst.pose,
    box: worst.gap.box.map((v) => Math.round((v * report.modelSize.width) / report.width)),
  }))
  if (limit) {
    report.gapLimit = limit
    report.flags.push(
      'The search for background inside the character left out ' +
        limit.gaps + ' gaps in ' + limit.frames + ' frames or poses. Look at 10-depth and 15-travel.'
    )
  }
  if (!spots.length) return
  const cells = []
  for (const spot of spots.slice(0, 6)) {
    const { worst } = spot,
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
    const [seen, marked] = await open(worst.time ?? worst.pose, worst.gap.box),
      picture = (png) => loadImage(Buffer.from(png, 'base64'))
    cells.push(
      { label: 'Rest · ' + where(spot, report), image: rest, box },
      { label: 'As seen · ' + at, image: await picture(seen), box },
      { label: 'Marked · ' + at, image: await picture(marked), box }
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
