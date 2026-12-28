import fs from 'node:fs'
import path from 'node:path'
import { cacheRoot } from './paths.js'
import { decodeNuxt } from './nuxt.js'

const ALIOTH = 'https://alioth.wiki'
const NANOKA = 'https://static.nanoka.cc'
const HEADERS = { 'user-agent': 'Mozilla/5.0 (compatible; waste-plugin/endgame)' }

async function fetchText(url, timeout = 30000) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(timeout) })
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`)
  return res.text()
}

async function fetchJson(url, timeout = 30000) {
  return JSON.parse(await fetchText(url, timeout))
}

function cacheFile(...parts) {
  return path.join(cacheRoot, ...parts)
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(data))
  fs.renameSync(tmp, file)
}

function cacheFresh(file, ttlMs) {
  if (!ttlMs) return true
  try {
    return Date.now() - fs.statSync(file).mtimeMs < ttlMs
  } catch {
    return false
  }
}

export async function getAliothPage(pathname, { force = false, ttlMs = 0 } = {}) {
  const key = pathname.replace(/^\/+/, '').replace(/[^\w./-]/g, '_')
  const file = cacheFile('alioth', `${key}.json`)
  if (!force) {
    const cached = readJson(file)
    if (cached && cacheFresh(file, ttlMs)) return cached
  }
  const html = await fetchText(`${ALIOTH}${pathname}`)
  const top = decodeNuxt(html)
  writeJson(file, top)
  return top
}

export async function getAliothIndex(mode, { force = false, ttlMs = 0 } = {}) {
  const top = await getAliothPage(`/gi/${mode}`, { force, ttlMs })
  const index = top?.data?.[`gi:ch:${mode}:index`]
  if (!index?.Phases?.length) throw new Error(`Alioth ${mode} 索引为空`)
  return index
}

export async function getAliothPhase(mode, id, { force = false, ttlMs = 0 } = {}) {
  const top = await getAliothPage(`/gi/${mode}/${id}`, { force, ttlMs })
  const phase = top?.data?.[`gi:ch:${mode}:index:phase:${id}`]
  if (!phase) throw new Error(`Alioth ${mode}/${id} 期数据为空`)
  return phase
}

export async function getAliothMonster(id, { force = false } = {}) {
  const top = await getAliothPage(`/gi/monster/${id}`, { force })
  const main = top?.data?.[`/gi/monster/${id}`]?.Main
  if (!main) throw new Error(`Alioth monster/${id} 数据为空`)
  return main
}

export async function getNanokaManifest({ force = false, ttlMs = 0 } = {}) {
  const file = cacheFile('nanoka', 'manifest.json')
  if (!force) {
    const cached = readJson(file)
    if (cached?.gi?.latest && cacheFresh(file, ttlMs)) return cached
  }
  const manifest = await fetchJson(`${NANOKA}/manifest.json`)
  writeJson(file, manifest)
  return manifest
}

export async function getNanokaJson(relPath, { force = false, ttlMs = 0 } = {}) {
  const file = cacheFile('nanoka', relPath.replace(/^\/+/, '').replace(/[^\w./-]/g, '_') + '.json')
  if (!force) {
    const cached = readJson(file)
    if (cached && cacheFresh(file, ttlMs)) return cached
  }
  const data = await fetchJson(`${NANOKA}/${relPath.replace(/^\/+/, '')}`)
  writeJson(file, data)
  return data
}

export async function getNanokaLeylineNames({ force = false } = {}) {
  try {
    const manifest = await getNanokaManifest({ force })
    const version = manifest?.gi?.latest
    if (!version) return {}
    const index = await getNanokaJson(`gi/${version}/leyline.json`, { force })
    const out = {}
    for (const item of Object.values(index || {})) {
      const date = String(item.begin || '').slice(0, 10)
      if (date && item.zh) out[date] = item.zh
    }
    return out
  } catch {
    return {}
  }
}

export function parsePhaseStart(time) {
  const m = String(time || '').match(/(\d{4})[/-](\d{1,2})(?:[/-](\d{1,2}))?/)
  if (!m) return null
  const month = Number(m[2])
  const day = m[3] ? Number(m[3]) : 1
  return new Date(Number(m[1]), month - 1, day, 0, 0, 0)
}

export function parsePhaseEnd(time) {
  const parts = String(time || '').split(' - ')
  if (parts.length < 2) return parsePhaseStart(time)
  const m = parts[1].match(/(\d{4})[/-](\d{1,2})(?:[/-](\d{1,2}))?/)
  if (!m) return null
  const month = Number(m[2])
  const day = m[3] ? Number(m[3]) : 1
  return new Date(Number(m[1]), month - 1, day, 23, 59, 59)
}

export function isPhaseLive(time, now = new Date()) {
  const start = parsePhaseStart(time)
  return !!start && start <= now
}
