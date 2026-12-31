import fs from 'node:fs'
import path from 'node:path'
import { generatedRoot } from './paths.js'
import { isPhaseLive } from './sources.js'

// Earlier phases come from the bundled historical tables.
const firstPhase = { abyss: 51, theater: 21, stygian: 7 }

export function phaseNames(mode, phases, now = new Date()) {
  const versions = new Map()
  for (const { _id, Ver, Time } of phases) {
    if (_id < firstPhase[mode] || !isPhaseLive(Time, now)) continue
    const version = String(Ver).split('-')[0].trim()
    if (!/^\d+\.\d+$/.test(version)) throw new Error(`${mode}/${_id} 版本号无效`)
    if (!versions.has(version)) versions.set(version, [])
    versions.get(version).push(_id)
  }
  const names = {}
  for (const [version, ids] of versions) {
    ids.sort((a, b) => a - b).forEach((id, i) => {
      names[id] = ids.length === 1 ? version : version + String.fromCharCode(65 + i)
    })
  }
  return names
}

export function readPhaseMap() {
  try { return JSON.parse(fs.readFileSync(path.join(generatedRoot, 'phase-map.json'), 'utf8')) }
  catch { return {} }
}

export function aliasesForLegacyAbyssName(name) {
  const m = String(name).match(/^(\d+\.\d+)-(\d+\.\d+)$/)
  return m ? [m[1], m[2]] : [String(name)]
}

export function headerVersionFromOutput(output) {
  return String(output).replace(/[A-Z]$/, '')
}
