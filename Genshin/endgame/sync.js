import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { cacheRoot, dataRoot, generatedRoot, outputDirs, snapshotRoot, stateFile, legacyRoot } from './paths.js'
import { getAliothIndex, getAliothPhase, getNanokaManifest, parsePhaseEnd } from './sources.js'
import { evalGlobals, loadVendorData } from './legacy.js'
import { abyssNewNames, theaterNewNames, stygianNewNames, aliasesForLegacyAbyssName, headerVersionFromOutput } from './naming.js'
import { buildAbyssData } from './adapters/abyss.js'
import { buildTheaterData } from './adapters/theater.js'
import { buildStygianData } from './adapters/stygian.js'
import { ensureAsset, renderPhase } from './render.js'

const MODES = ['abyss', 'theater', 'stygian']
let running = null
let firstModeReady = {}

function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')) } catch { return { version: 1, fingerprints: {}, checkedAt: null, successAt: null, phases: {} } }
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
  for (const mode of MODES) {
    const index = await getAliothIndex(mode, { force: true })
    all[mode] = index.Phases
    const phasesDir = path.join(snapshotRoot, mode)
    fs.mkdirSync(phasesDir, { recursive: true })
    for (const meta of index.Phases) {
      const key = `${mode}:${meta._id}`
      const end = parsePhaseEnd(meta.Time)
      const recent = end && end.getTime() >= Date.now() - 30 * 24 * 3600 * 1000
      const isNew = !state.phases?.[key] || recent
      const phase = await getAliothPhase(mode, meta._id, { force: isNew })
      state.phases = state.phases || {}
      state.phases[key] = { time: meta.Time, ver: meta.Ver, hash: hash(phase) }
      fs.writeFileSync(path.join(phasesDir, `${meta._id}.json`), JSON.stringify(phase))
      if (isNew) log?.(`[waste-plugin][endgame] 拉取 ${mode}/${meta._id} ${meta.Ver} ${meta.Time}`)
    }
  }
  return all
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

function buildTasks() {
  const tasks = []
  // 深渊：旧 vendor 数据回放 + 新期 Alioth 适配
  const abyssOld = loadVendorData('database.js', '_SpiralAbyssSchedule').map(x => x.Name)
  const seen = new Set()
  for (const name of abyssOld) {
    for (const alias of aliasesForLegacyAbyssName(name)) {
      if (seen.has(alias)) continue
      seen.add(alias)
      tasks.push({ mode: 'abyss', outputName: alias, selector: name, isNew: false, hash: 'vendor' })
    }
  }
  const abyssNew = loadGeneratedPhaseNames('abyss')
  for (const [name, meta] of Object.entries(abyssNew)) {
    tasks.push({ mode: 'abyss', outputName: name, selector: name, isNew: true, hash: meta.hash })
  }
  // 剧诗：旧 vendor + 新期
  const theaterOld = loadVendorData('maze.js', '_plane').map(x => x.Ver)
  for (const name of theaterOld) tasks.push({ mode: 'theater', outputName: name, selector: name, isNew: false, hash: 'vendor' })
  const theaterNew = loadGeneratedPhaseNames('theater')
  for (const [name, meta] of Object.entries(theaterNew)) tasks.push({ mode: 'theater', outputName: name, selector: name, isNew: true, hash: meta.hash })
  // 幽境：旧 vendor + 新期
  const styOld = loadVendorData('bosschallenge.js', 'BossChallenge_Schedule').map(x => x.Ver)
  for (const name of styOld) tasks.push({ mode: 'stygian', outputName: name, selector: name, isNew: false, hash: 'vendor' })
  const styNew = loadGeneratedPhaseNames('stygian')
  for (const [name, meta] of Object.entries(styNew)) tasks.push({ mode: 'stygian', outputName: name, selector: name, isNew: true, hash: meta.hash })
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

async function prefetchAssets(log) {
  let ok = 0
  const missing = []
  const paths = [...new Set(MODES.flatMap(mode => collectAssetPaths(mode)))]
  let idx = 0
  async function worker() {
    while (idx < paths.length) {
      const p = paths[idx++]
      if (await ensureAsset(p)) ok++
      else missing.push(p)
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker))
  if (missing.length) log(`[waste-plugin][endgame] 素材预抓取完成，成功 ${ok}，镜像缺失 ${missing.length}（不影响渲染继续）`)
  else log(`[waste-plugin][endgame] 素材预抓取完成，共 ${ok} 项`)
}

async function doSync({ log = console.log, maxRenders = 0 } = {}) {
  const state = readState()
  state.fingerprints = state.fingerprints || {}
  state.checkedAt = new Date().toISOString()
  writeState(state)
  log('[waste-plugin][endgame] 开始同步三路数据源')
  try {
    await getNanokaManifest({ force: true }).catch(() => {})
    await fetchAllHistory(state, log)
    const abyss = await buildAbyssData()
    const theater = await buildTheaterData()
    const stygian = await buildStygianData()
    writePhaseMap(abyss.generated, theater.generated, stygian.generated, state)
    await prefetchAssets(log)
    const tasks = buildTasks()
    let rendered = 0
    for (const task of tasks) {
      if (maxRenders && rendered >= maxRenders) break
      const r = await renderIfNeeded(task, state, log)
      if (!r.skipped) rendered++
      if (!firstModeReady[task.mode]) {
        firstModeReady[task.mode] = true
      }
    }
    state.successAt = new Date().toISOString()
    writeState(state)
    log(`[waste-plugin][endgame] 同步完成，本次渲染 ${rendered} 张`)
    return { rendered, tasks: tasks.length }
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
