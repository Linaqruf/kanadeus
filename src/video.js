import { mp4, vp9Level } from './mp4.js'
import { film } from './stage.js'

const fps = 60
const longest = 1920
// Let the page paint and react to Cancel. A timer would stall in a hidden tab.
const pause = () =>
  new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = () => {
      port1.close()
      resolve()
    }
    port2.postMessage(0)
  })
// Firefox can report H.264 as supported and then refuse to encode it.
// Only a picture that really comes out proves the settings.
async function works(config, canvas) {
  let chunks = 0
  const encoder = new VideoEncoder({ output: () => chunks++, error() {} })
  try {
    encoder.configure(config)
    const frame = new VideoFrame(canvas, { timestamp: 0 })
    encoder.encode(frame, { keyFrame: true })
    frame.close()
    await encoder.flush()
  } catch {
    return false
  } finally {
    if (encoder.state !== 'closed') encoder.close()
  }
  return chunks > 0
}
// Most players open H.264. VP9 is the fallback for browsers without it.
async function settings(canvas) {
  const { width, height } = canvas
  if (typeof VideoEncoder !== 'undefined')
    for (const codec of ['avc1.640033', 'avc1.4d0033', 'avc1.42e033', `vp09.00.${vp9Level(canvas)}.08`]) {
      const config = { codec, width, height, framerate: fps, bitrate: 6e6 }
      if (codec.startsWith('avc')) config.avc = { format: 'avc' }
      if (await works(config, canvas)) return config
    }
  throw Error('This browser cannot save video. Open the project in a current Chrome, Edge or Firefox.')
}
// Encode the scene frame by frame. A slow PC takes longer but drops nothing.
export async function sceneVideo({ width, height }, onProgress, signal) {
  const scale = Math.min(1, longest / Math.max(width, height))
  // H.264 stores color for every second pixel, so both sides have to be even.
  const even = (x) => Math.max(2, Math.round((x * scale) / 2) * 2)
  const canvas = document.createElement('canvas')
  canvas.width = even(width)
  canvas.height = even(height)
  const ctx = canvas.getContext('2d')
  // An encoder can take long to answer. Cancel does not wait for it.
  const cancelled = new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
  cancelled.catch(() => {})
  // A canvas without a context cannot become a video frame.
  const config = await Promise.race([settings(canvas), cancelled])
  const frames = []
  let failure, avcC, colorSpace
  const encoder = new VideoEncoder({
    output(chunk, metadata) {
      const { description, colorSpace: space } = metadata?.decoderConfig || {}
      if (description && config.avc)
        avcC ??= new Uint8Array(description.buffer || description, description.byteOffset || 0, description.byteLength)
      colorSpace ??= space
      const data = new Uint8Array(chunk.byteLength)
      chunk.copyTo(data)
      frames.push({ data, key: chunk.type === 'key', at: chunk.timestamp })
    },
    error(e) {
      failure = e
    },
  })
  try {
    encoder.configure(config)
    const count = await film(canvas, fps, async (picture, i, total) => {
      signal.throwIfAborted()
      if (failure) throw failure
      // Video has no transparency. Use the desk color of the pin previews.
      ctx.fillStyle = '#edf2ec'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(picture, 0, 0)
      const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) })
      encoder.encode(frame, { keyFrame: i % fps === 0 })
      frame.close()
      onProgress((i + 1) / total)
      do {
        await pause()
      } while (encoder.encodeQueueSize > 8 && !failure && !signal.aborted)
    })
    await Promise.race([encoder.flush(), cancelled])
    signal.throwIfAborted()
    if (failure) throw failure
    if ((config.avc && !avcC) || frames.length !== count || frames.some((f, i) => i && f.at <= frames[i - 1].at))
      throw Error('The browser returned an incomplete video. Try again.')
    const file = mp4({ width: canvas.width, height: canvas.height, fps, avcC, colorSpace, frames })
    return { file, common: !!config.avc }
  } finally {
    if (encoder.state !== 'closed') encoder.close()
  }
}
