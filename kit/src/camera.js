// Hands camera pictures to the worker, one at a time. They are neither stored nor sent anywhere.
export async function openCamera(onFace, onEnd) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
  })
  const video = document.createElement('video'),
    worker = new Worker('/follow-worker.js', { type: 'module' })
  let open = true,
    waiting = true,
    shown = -1,
    ended
  function close(reason) {
    if (!open) return
    open = false
    ended = reason
    worker.terminate()
    for (const track of stream.getTracks()) track.stop()
    video.srcObject = null
    onEnd(reason)
  }
  worker.onerror = () => close('The face tracker could not start.')
  worker.onmessage = ({ data }) => {
    if (!open) return
    if (data.failed) return close('The face tracker stopped. ' + data.failed)
    waiting = false
    if (!data.ready) onFace(data.matrix, data.scores)
  }
  for (const track of stream.getTracks()) track.onended = () => close('The camera was disconnected.')
  async function look() {
    if (!open) return
    requestAnimationFrame(look)
    if (waiting || video.currentTime === shown) return
    waiting = true
    shown = video.currentTime
    try {
      const frame = await createImageBitmap(video)
      if (open) worker.postMessage({ frame, at: performance.now() }, [frame])
      else frame.close()
    } catch {
      // The camera can change its size between two pictures. The next one works again.
      waiting = false
    }
  }
  try {
    video.muted = video.playsInline = true
    video.srcObject = stream
    await video.play()
  } catch (error) {
    // A tracker that fails early also interrupts the camera. Name the tracker then.
    const reason = ended
    close()
    throw reason ? Error(reason) : error
  }
  worker.postMessage({ start: true })
  look()
  return close
}
