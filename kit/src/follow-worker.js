// Runs beside the page, so that finding the face never slows the character down.
import { FaceLandmarker } from '/tracker/vision_bundle.mjs'

// The tracker's own score for an open jaw stays near zero for some people while they talk. The gap between their lips,
// measured against the height of the face, does not.
function lipGap(points, { width, height }) {
  const apart = (a, b) =>
    Math.hypot((points[a].x - points[b].x) * width, (points[a].y - points[b].y) * height, (points[a].z - points[b].z) * width)
  return apart(13, 14) / apart(10, 152)
}

let face
onmessage = async ({ data }) => {
  try {
    if (data.start) {
      face = await FaceLandmarker.createFromOptions(
        {
          wasmLoaderPath: '/tracker/vision_wasm_module_internal.js',
          wasmBinaryPath: '/tracker/vision_wasm_module_internal.wasm',
        },
        {
          baseOptions: { modelAssetPath: '/tracker/face_landmarker.task', delegate: 'CPU' },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
        }
      )
      postMessage({ ready: true })
      return
    }
    const { width, height } = data.frame,
      found = face.detectForVideo(data.frame, data.at),
      points = found.faceLandmarks[0]
    data.frame.close()
    postMessage({
      matrix: found.facialTransformationMatrixes[0]?.data,
      scores: {
        ...Object.fromEntries((found.faceBlendshapes[0]?.categories ?? []).map((c) => [c.categoryName, c.score])),
        lipGap: points ? lipGap(points, { width, height }) : 0,
      },
    })
  } catch (error) {
    postMessage({ failed: error?.message || String(error) })
  }
}
