import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { checkRigChange } from '../src/pass.js'
import { lastRig, rigs } from '../src/studio.js'
import { verifyRead } from './face-proof.mjs'

export function readRig(file) {
  let location = '.'
  for (const part of file.split('/')) {
    if (!part || part === '.' || part === '..' || /[\\:]/.test(part))
      throw Error('Expected a kit-relative rig path.')
    location = path.join(location, part)
    if (fs.lstatSync(location).isSymbolicLink()) throw Error('Use ordinary files for motion evidence.')
  }
  const info = fs.lstatSync(location)
  if (!info.isFile() || info.size > 50 * 1024 * 1024) throw Error('Use a local .iki up to 50 MB.')
  const raw = fs.readFileSync(location, 'utf8')
  createRequire(import.meta.url)('@ikijs/format').loadIkiModel(raw)
  return JSON.parse(raw)
}
export function checkPass(order, reply, selected) {
  if (!order.specialists || !rigs(reply.role)) return
  const after = readRig(reply.evidence[0])
  if (reply.role === 'rigger') return
  checkRigChange(reply.role, readRig(selected ?? lastRig(order).evidence[0]), after)
  if (reply.role === 'facial') verifyRead(after, reply.evidence, reply.proof)
}
