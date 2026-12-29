// Runs beside the page, so that finding the face never slows the character down.
import { FaceLandmarker } from '/tracker/vision_bundle.mjs'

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
    const found = face.detectForVideo(data.frame, data.at)
    data.frame.close()
    postMessage({
      matrix: found.facialTransformationMatrixes[0]?.data,
      scores: Object.fromEntries((found.faceBlendshapes[0]?.categories ?? []).map((c) => [c.categoryName, c.score])),
    })
  } catch (error) {
    postMessage({ failed: error?.message || String(error) })
  }
}
