// Write one silent H.264 or VP9 track with a constant frame rate as an MP4 file.
// The index comes first, so a player can start before it has the whole file.
const u16 = (x) => [(x >>> 8) & 255, x & 255]
const u32 = (x) => [...u16(x >>> 16), ...u16(x)]
const ascii = (s) => Array.from(s, (c) => c.charCodeAt(0))
const zeros = (n) => new Array(n).fill(0)
const matrix = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].flatMap(u32)
const box = (type, ...parts) => {
  const body = parts.flat()
  return [...u32(body.length + 8), ...ascii(type), ...body]
}
const full = (type, flags, ...parts) => box(type, u32(flags), ...parts)

// Players guess the color matrix from the frame size when it is missing.
const primaries = { bt709: 1, bt470bg: 5, smpte170m: 6 }
const transfers = { bt709: 1, smpte170m: 6, 'iec61966-2-1': 13 }
const matrices = { bt709: 1, bt470bg: 5, smpte170m: 6 }
// Level 4.1 ends at 2228224 samples per picture. A large square needs level 5.
export const vp9Level = ({ width, height }) => (width * height > 2228224 ? 50 : 41)
function picture({ width, height, avcC, colorSpace }) {
  const unknown = 2
  const color = [
    primaries[colorSpace?.primaries] || unknown,
    transfers[colorSpace?.transfer] || unknown,
    matrices[colorSpace?.matrix] || unknown,
  ]
  const range = colorSpace?.fullRange ? 1 : 0
  const format = avcC
    ? box('avcC', Array.from(avcC))
    : // Profile 0, 8 bits, 4:2:0
      full('vpcC', 0x1000000, [0, vp9Level({ width, height }), (8 << 4) | (1 << 1) | range, ...color], u16(0))
  return box(avcC ? 'avc1' : 'vp09', zeros(6), u16(1), zeros(16), u16(width), u16(height), u32(0x480000), u32(0x480000),
    zeros(4), u16(1), zeros(32), u16(24), u16(0xffff), format,
    box('colr', ascii('nclx'), color.flatMap(u16), [range << 7]))
}
function index(track, offset) {
  const { width, height, fps, frames } = track
  const count = frames.length
  const keys = frames.flatMap((f, i) => (f.key ? [i + 1] : []))
  const samples = box('stbl',
    full('stsd', 0, u32(1), picture(track)),
    full('stts', 0, u32(1), u32(count), u32(1)),
    full('stss', 0, u32(keys.length), keys.flatMap(u32)),
    full('stsc', 0, u32(1), u32(1), u32(count), u32(1)),
    full('stsz', 0, u32(0), u32(count), frames.flatMap((f) => u32(f.data.length))),
    full('stco', 0, u32(1), u32(offset)))
  const media = box('mdia',
    full('mdhd', 0, zeros(8), u32(fps), u32(count), u16(0x55c4), zeros(2)),
    full('hdlr', 0, zeros(4), ascii('vide'), zeros(12), ascii('Kanadeus'), [0]),
    box('minf',
      full('vmhd', 1, zeros(8)),
      box('dinf', full('dref', 0, u32(1), full('url ', 1))),
      samples))
  return box('moov',
    full('mvhd', 0, zeros(8), u32(fps), u32(count), u32(0x10000), u16(0x100), zeros(10), matrix, zeros(24), u32(2)),
    box('trak',
      full('tkhd', 3, zeros(8), u32(1), zeros(4), u32(count), zeros(16), matrix, u32(width * 65536), u32(height * 65536)),
      media))
}
export function mp4(track) {
  const type = box('ftyp', ascii('isom'), u32(512), ascii('isomiso2mp41'))
  const size = track.frames.reduce((sum, f) => sum + f.data.length, 0)
  // The index has the same length for any offset, so measure it once first.
  const start = type.length + index(track, 0).length + 8
  const head = Uint8Array.from([...type, ...index(track, start), ...u32(size + 8), ...ascii('mdat')])
  return new Blob([head, ...track.frames.map((f) => f.data)], { type: 'video/mp4' })
}
