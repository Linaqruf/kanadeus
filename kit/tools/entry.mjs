import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

// True when a file was started directly, not imported. Node resolves junctions
// and symlinks in import.meta.url but leaves the path in process.argv as typed.
export function started(url) {
  const file = process.argv[1]
  return !!file && fs.existsSync(file) && fs.realpathSync(file) === fileURLToPath(url)
}
