import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { assetsRoot, cacheRoot, dataRoot, generatedRoot, outputDirs, snapshotRoot, stateFile, legacyRoot } from './paths.js'
import { getAliothIndex, getAliothPhase, getNanokaManifest, parsePhaseEnd } from './sources.js'
import { evalGlobals, loadVendorData } from './legacy.js'
import { phaseNames, readPhaseMap, aliasesForLegacyAbyssName, headerVersionFromOutput } from './naming.js'
import { buildAbyssData } from './adapters/abyss.js'
import { buildTheaterData } from './adapters/theater.js'
import { buildStygianData } from './adapters/stygian.js'
import { ensureAsset, renderPhase } from './render.js'

const MODES = ['abyss', 'theater', 'stygian']
const STATE_VERSION = 2
const FINGERPRINT_VERSION = 3
const ADAPTER_VERSION = 3
const RENDER_VERSION = '2026-12-28-fingerprint-1'
const RECENT_WINDOW_MS = 30 * 24 * 3600 * 1000
const RECENT_REVALIDATE_MS = 6 * 3600 * 1000
const MISSING_RETRY_MS = 24 * 3600 * 1000
let running = null
let firstModeReady = {}

function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')) } catch { return { version: STATE_VERSION, fingerprints: {}, checkedAt: null, successAt: null, phases: {} } }
}

function writeState(state) {
  fs.mkdirSync(dataRoot, { recursive: true })
  const tmp = `${stateFile}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2))
  fs.renameSync(tmp, stateFile)
}

function hash(data) {
  return crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 16)
}

async function fetchAllHistory(state, log) {
  const all = {}
  const changedModes = new Set()
  state.phases = state.phases || {}
  state.indexFingerprint = state.indexFingerprint || {}
  const nowMs = Date.now()
  for (const mode of MODES) {
    const index = await getAliothIndex(mode, { force: true })
    all[mode] = index.Phases
    const indexHash = hash(index)
    const indexChanged = !state.indexFingerprint[mode] || state.indexFingerprint[mode] !== indexHash
    if (indexChanged) changedModes.add(mode)
    const phasesDir = path.join(snapshotRoot, mode)
    fs.mkdirSync(phasesDir, { recursive: true })
    for (const meta of index.Phases) {
      const key = `${mode}:${meta._id}`
      const prev = state.phases[key]
      const snapshot = path.join(phasesDir, `${meta._id}.json`)
      const metaChanged = !prev || prev.time !== meta.Time || prev.ver !== meta.Ver
      const end = parsePhaseEnd(meta.Time)
      const recent = end && end.getTime() >= nowMs - RECENT_WINDOW_MS
      const lastFetched = prev?.fetchedAt ? Date.parse(prev.fetchedAt) : 0
      const dueRevalidate = recent && (!lastFetched || nowMs - lastFetched >= RECENT_REVALIDATE_MS)
      const needFetch = metaChanged || !fs.existsSync(snapshot) || dueRevalidate
      const phase = await getAliothPhase(mode, meta._id, { force: needFetch })
      const newHash = hash(phase)
      const changed = metaChanged || !prev || prev.hash !== newHash
      if (changed) {
        changedModes.add(mode)
        log?.(`[waste-plugin][endgame] ${prev ? '更新' : '新增'} ${mode}/${meta._id} ${meta.Ver} ${meta.Time}`)
      }
      if (needFetch) fs.writeFileSync(snapshot, JSON.stringify(phase))
      state.phases[key] = {
        time: meta.Time,
        ver: meta.Ver,
        hash: newHash,
        fetchedAt: needFetch ? new Date(nowMs).toISOString() : (prev?.fetchedAt || new Date(nowMs).toISOString()),
      }
    }
    state.indexFingerprint[mode] = indexHash
  }
  return { all, changedModes }
}

async function renderIfNeeded(task, state, log) {
  const outputPath = path.join(outputDirs[task.mode], `${task.outputName}.png`)
  const fp = state.fingerprints?.[task.mode]?.[task.outputName]
  if (fs.existsSync(outputPath) && (!task.hash || fp === task.hash)) return { skipped: true }
  log?.(`[waste-plugin][endgame] 渲染 ${task.mode} ${task.outputName}`)
  await renderPhase({
    mode: task.mode,
    phaseName: task.outputName,
    selector: task.selector || task.outputName,
    isNew: task.isNew,
    headerVersion: headerVersionFromOutput(task.outputName),
    outputPath,
  })
  state.fingerprints = state.fingerprints || {}
  state.fingerprints[task.mode] = state.fingerprints[task.mode] || {}
  state.fingerprints[task.mode][task.outputName] = task.hash || 'vendor'
  writeState(state)
  return { skipped: false }
}

export function buildTasks(state, map = readPhaseMap()) {
  const tasks = []
  const legacy = {
    abyss: loadVendorData('database.js', '_SpiralAbyssSchedule').map(x => x.Name),
    theater: loadVendorData('maze.js', '_plane').map(x => x.Ver),
    stygian: loadVendorData('bosschallenge.js', 'BossChallenge_Schedule').map(x => x.Ver),
  }
  for (const mode of MODES) {
    const seen = new Set()
    for (const selector of legacy[mode]) {
      for (const outputName of mode === 'abyss' ? aliasesForLegacyAbyssName(selector) : [selector]) {
        if (seen.has(outputName)) continue
        seen.add(outputName)
        const fingerprint = hash([RENDER_VERSION, mode, selector, outputName])
        tasks.push({ mode, outputName, selector, isNew: false, hash: fingerprint })
      }
    }
    for (const [outputName, meta] of Object.entries(map[mode] || {})) {
      const phase = state.phases?.[`${mode}:${meta.id}`] || meta
      const fingerprint = hash([RENDER_VERSION, mode, outputName, meta.id, phase.time, phase.hash])
      tasks.push({ mode, outputName, selector: outputName, isNew: true, hash: fingerprint })
    }
  }
  return tasks
}

function writePhaseMap(abyss, theater, stygian, state) {
  const file = path.join(generatedRoot, 'phase-map.json')
  const map = { abyss: {}, theater: {}, stygian: {} }
  for (const [mode, list] of Object.entries({ abyss, theater, stygian })) {
    for (const item of list || []) {
      const phase = state.phases?.[`${mode}:${item.id}`]
      map[mode][item.name] = { id: item.id, time: item.time, hash: phase?.hash || hash(item) }
    }
  }
  fs.mkdirSync(generatedRoot, { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(map, null, 2))
  fs.renameSync(tmp, file)
}

function collectAssetPaths(mode) {
  const paths = new Set()
  if (mode === 'abyss') {
    const d = evalGlobals(path.join(generatedRoot, 'abyss/database.js'), '({_Monsters,_bossguide})')
    for (const m of Object.values(d._Monsters || {})) for (const icon of m.Icon || []) paths.add(`homdgcat-res/monster/${icon}.png`)
    for (const g of Object.values(d._bossguide || {})) if (g.Icon) paths.add(`homdgcat-res/monster/${g.Icon}.png`)
  } else if (mode === 'theater') {
    const d = evalGlobals(path.join(generatedRoot, 'theater/maze.js'), '({_overall,_mons})')
    for (const m of Object.values(d._mons || {})) if (m.Icon) paths.add(`homdgcat-res/monster/${m.Icon}.png`)
    for (const o of d._overall || []) {
      for (const a of [...(o.Initial || []), ...(o.Invitation || [])]) if (a.Icon) paths.add(`homdgcat-res/Avatar/${a.Icon}.png`)
      for (const e of o.Elem || []) paths.add(`homdgcat-res/UI/${e}.png`)
    }
  } else if (mode === 'stygian') {
    const d = evalGlobals(path.join(generatedRoot, 'stygian/bosschallenge.js'), '({BossChallenge_Monsters})')
    for (const m of Object.values(d.BossChallenge_Monsters || {})) {
      if (m.Icon) paths.add(`images/LeyLineChallenge/${m.Icon}.png`)
      if (m.OriginalIcon) paths.add(`homdgcat-res/monster/${m.OriginalIcon}.png`)
      for (const text of [m.Advantage, m.Disadvantage]) {
        for (const hit of String(text || '').matchAll(/\{(\d+)\}/g)) paths.add(`homdgcat-res/UI/${hit[1]}.png`)
      }
    }
    paths.add('homdgcat-res/UI/check.png')
    paths.add('homdgcat-res/UI/close.png')
  }
  return [...paths]
}

function assetExists(pathname) {
  return fs.existsSync(path.join(assetsRoot, pathname)) || fs.existsSync(path.join(legacyRoot, pathname))
}

async function prefetchAssets(paths, log) {
  let downloaded = 0
  const stillMissing = []
  let idx = 0
  async function worker() {
    while (idx < paths.length) {
      const p = paths[idx++]
      if (await ensureAsset(p)) downloaded++
      else stillMissing.push(p)
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker))
  if (downloaded > 0) log?.(`[waste-plugin][endgame] 素材补齐 ${downloaded} 项`)
  if (stillMissing.length) log?.(`[waste-plugin][endgame] 镜像仍缺失 ${stillMissing.length} 项（不影响渲染）`)
  return { downloaded, stillMissing }
}

function generatedReady() {
  return ['abyss/database.js', 'abyss/database_extra.js', 'theater/maze.js', 'stygian/bosschallenge.js', 'phase-map.json']
    .every(name => fs.existsSync(path.join(generatedRoot, name)))
}

async function doSync({ log = console.log, maxRenders = 0 } = {}) {
  const state = readState()
  state.version = STATE_VERSION
  state.fingerprints = state.fingerprints || {}
  state.missingAssets = state.missingAssets || {}
  state.checkedAt = new Date().toISOString()
  writeState(state)
  log('[waste-plugin][endgame] 检查三路数据源')
  try {
    await getNanokaManifest({ force: true }).catch(() => {})
    const previousMap = readPhaseMap()
    const { changedModes, all } = await fetchAllHistory(state, log)
    const now = new Date()
    // A pre-announced phase can open without any change to the remote index.
    for (const mode of MODES) {
      const names = phaseNames(mode, all[mode], now)
      const previous = previousMap[mode] || {}
      if (Object.keys(names).length !== Object.keys(previous).length ||
          Object.entries(names).some(([id, name]) => String(previous[name]?.id) !== id ||
            previous[name]?.hash !== state.phases[`${mode}:${id}`].hash)) changedModes.add(mode)
    }
    const needBuild = changedModes.size > 0 || !generatedReady() || state.adapterVersion !== ADAPTER_VERSION
    if (needBuild) {
      const abyss = await buildAbyssData({ now })
      const theater = await buildTheaterData({ now })
      const stygian = await buildStygianData({ now })
      writePhaseMap(abyss.generated, theater.generated, stygian.generated, state)
      state.adapterVersion = ADAPTER_VERSION
      writeState(state)
    }
    const assetPaths = [...new Set(MODES.flatMap(mode => collectAssetPaths(mode)))]
    const nowMs = Date.now()
    const missingOnDisk = assetPaths.filter(p => !assetExists(p))
    const candidates = missingOnDisk.filter(p => {
      const last = Date.parse(state.missingAssets[p] || '')
      return needBuild || !last || nowMs - last >= MISSING_RETRY_MS
    })
    if (candidates.length) {
      const { stillMissing } = await prefetchAssets(candidates, log)
      for (const p of candidates) delete state.missingAssets[p]
      for (const p of stillMissing) state.missingAssets[p] = new Date(now).toISOString()
      writeState(state)
    }
    const map = readPhaseMap()
    const tasks = buildTasks(state, map)
    // 指纹算法升级时沿用与当前数据一致的成品图，避免公式变化触发一次全量重渲染
    if (state.fingerprintVersion !== FINGERPRINT_VERSION) {
      if (state.successAt && !state.lastError && state.fingerprintVersion === 2) {
        for (const t of tasks) {
          if (!state.fingerprints[t.mode]?.[t.outputName]) continue
          if (t.isNew && hash(previousMap[t.mode]?.[t.outputName] || {}) !== hash(map[t.mode][t.outputName])) continue
          state.fingerprints[t.mode][t.outputName] = t.hash
        }
        log('[waste-plugin][endgame] 指纹格式升级，沿用未变化的成品图')
      }
      state.fingerprintVersion = FINGERPRINT_VERSION
      writeState(state)
    }
    let rendered = 0
    for (const task of tasks) {
      if (maxRenders && rendered >= maxRenders) break
      const r = await renderIfNeeded(task, state, log)
      if (!r.skipped) rendered++
      if (!firstModeReady[task.mode]) firstModeReady[task.mode] = true
    }
    delete state.lastError
    state.successAt = new Date().toISOString()
    writeState(state)
    log(`[waste-plugin][endgame] 同步完成，本次渲染 ${rendered} 张`)
    return { rendered, tasks: tasks.length, changedModes: [...changedModes] }
  } catch (err) {
    state.lastError = String(err?.stack || err)
    writeState(state)
    log(`[waste-plugin][endgame] 同步失败：${err.message}`)
    throw err
  }
}

export function runEndgameSync(options = {}) {
  if (running) return running
  running = doSync(options).finally(() => { running = null })
  return running
}

export function isEndgameSyncRunning() {
  return !!running
}
