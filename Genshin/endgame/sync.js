import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { assetsRoot, cacheRoot, dataRoot, generatedRoot, outputDirs, snapshotRoot, stateFile, legacyRoot } from './paths.js'
import { getAliothIndex, getAliothPhase, getNanokaManifest, parsePhaseEnd } from './sources.js'
import { evalGlobals, loadVendorData } from './legacy.js'
import { abyssNewNames, theaterNewNames, stygianNewNames, aliasesForLegacyAbyssName, headerVersionFromOutput } from './naming.js'
import { buildAbyssData } from './adapters/abyss.js'
import { buildTheaterData } from './adapters/theater.js'
import { buildStygianData } from './adapters/stygian.js'
import { ensureAsset, renderPhase } from './render.js'

const MODES = ['abyss', 'theater', 'stygian']
const STATE_VERSION = 2
const FINGERPRINT_VERSION = 2
const ADAPTER_VERSION = 2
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

export function buildTasks(state) {
  const tasks = []
  const modeHashes = {}
  for (const mode of MODES) {
    // 指纹只取期次内容字段；fetchedAt 是复查时间，进入指纹会导致每次重验证都触发全模式重渲染
    const phaseHashes = Object.fromEntries(
      Object.entries(state.phases || {})
        .filter(([key]) => key.startsWith(`${mode}:`))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, p]) => [key, { time: p.time, ver: p.ver, hash: p.hash }]),
    )
    modeHashes[mode] = hash({ renderVersion: RENDER_VERSION, phases: phaseHashes })
  }
  // 深渊：旧 vendor 数据回放 + 新期 Alioth 适配
  const abyssOld = loadVendorData('database.js', '_SpiralAbyssSchedule').map(x => x.Name)
  const seen = new Set()
  for (const name of abyssOld) {
    for (const alias of aliasesForLegacyAbyssName(name)) {
      if (seen.has(alias)) continue
      seen.add(alias)
      tasks.push({
        mode: 'abyss', outputName: alias, selector: name, isNew: false,
        hash: hash({ modeHash: modeHashes.abyss, selector: name, outputName: alias }),
      })
    }
  }
  const abyssNew = loadGeneratedPhaseNames('abyss')
  for (const [name, meta] of Object.entries(abyssNew)) {
    tasks.push({
      mode: 'abyss', outputName: name, selector: name, isNew: true,
      hash: hash({ modeHash: modeHashes.abyss, phaseHash: meta.hash, name }),
    })
  }
  // 剧诗：旧 vendor + 新期
  const theaterOld = loadVendorData('maze.js', '_plane').map(x => x.Ver)
  for (const name of theaterOld) {
    tasks.push({
      mode: 'theater', outputName: name, selector: name, isNew: false,
      hash: hash({ modeHash: modeHashes.theater, selector: name }),
    })
  }
  const theaterNew = loadGeneratedPhaseNames('theater')
  for (const [name, meta] of Object.entries(theaterNew)) {
    tasks.push({
      mode: 'theater', outputName: name, selector: name, isNew: true,
      hash: hash({ modeHash: modeHashes.theater, phaseHash: meta.hash, name }),
    })
  }
  // 幽境：旧 vendor + 新期
  const styOld = loadVendorData('bosschallenge.js', 'BossChallenge_Schedule').map(x => x.Ver)
  for (const name of styOld) {
    tasks.push({
      mode: 'stygian', outputName: name, selector: name, isNew: false,
      hash: hash({ modeHash: modeHashes.stygian, selector: name }),
    })
  }
  const styNew = loadGeneratedPhaseNames('stygian')
  for (const [name, meta] of Object.entries(styNew)) {
    tasks.push({
      mode: 'stygian', outputName: name, selector: name, isNew: true,
      hash: hash({ modeHash: modeHashes.stygian, phaseHash: meta.hash, name }),
    })
  }
  return tasks
}

function loadGeneratedPhaseNames(mode) {
  const file = path.join(generatedRoot, 'phase-map.json')
  try {
    const all = JSON.parse(fs.readFileSync(file, 'utf8'))
    return all[mode] || {}
  } catch { return {} }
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
  fs.writeFileSync(file, JSON.stringify(map, null, 2))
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
    const { changedModes } = await fetchAllHistory(state, log)
    const needBuild = changedModes.size > 0 || !generatedReady() || state.adapterVersion !== ADAPTER_VERSION
    if (needBuild) {
      const abyss = await buildAbyssData()
      const theater = await buildTheaterData()
      const stygian = await buildStygianData()
      writePhaseMap(abyss.generated, theater.generated, stygian.generated, state)
      state.adapterVersion = ADAPTER_VERSION
      writeState(state)
    }
    const assetPaths = [...new Set(MODES.flatMap(mode => collectAssetPaths(mode)))]
    const now = Date.now()
    const missingOnDisk = assetPaths.filter(p => !assetExists(p))
    const candidates = missingOnDisk.filter(p => {
      const last = Date.parse(state.missingAssets[p] || '')
      return needBuild || !last || now - last >= MISSING_RETRY_MS
    })
    if (candidates.length) {
      const { stillMissing } = await prefetchAssets(candidates, log)
      for (const p of candidates) delete state.missingAssets[p]
      for (const p of stillMissing) state.missingAssets[p] = new Date(now).toISOString()
      writeState(state)
    }
    const tasks = buildTasks(state)
    // 指纹算法升级时沿用与当前数据一致的成品图，避免公式变化触发一次全量重渲染
    if (state.fingerprintVersion !== FINGERPRINT_VERSION) {
      const allExist = state.successAt && tasks.every(t => fs.existsSync(path.join(outputDirs[t.mode], `${t.outputName}.png`)))
      if (allExist) {
        for (const t of tasks) {
          state.fingerprints[t.mode] = state.fingerprints[t.mode] || {}
          state.fingerprints[t.mode][t.outputName] = t.hash
        }
        log('[waste-plugin][endgame] 指纹格式升级，沿用现有成品图')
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
