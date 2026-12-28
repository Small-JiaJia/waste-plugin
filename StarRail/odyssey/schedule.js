/**
 * 星穹铁道 · 我见奇旅 / 异境奇旅（Isee's Odyssey）期次角色数据
 *
 * 结构与 Genshin/rolecombat/schedule.js 一致：两个数据源由 config roleList.starRail.source
 * 纯净二选一，选定源独立完成「版本定位 → 期次名单」，不做跨源兜底：
 *
 *   source=1 NanokaCc HSR（https://static.nanoka.cc/hsr/<ver>/zh/odyssey/<id>.json）
 *     - 角色名单/封禁规则全部来自 Nanoka 期次详情；
 *     - 但 Nanoka 的 hsr/<ver>/maze_odyssey.json 索引只有解包占位日期（4001 标 2026-12-22，
 *       与官方 5.0 实际上线 2027-02-22 不符），也没有官方版本字段，无法按版本选期，
 *       因此用下方 NANOKA_VERSION_PHASE 内置「官方版本 → 期次」目录；新期确认后追加即可。
 *
 *   source=2 Alioth SR（https://alioth.wiki/sr/odyssey）
 *     - alioth 索引 Phases[].Ver（如 "5.0-5.1"，取起始段）动态提供官方版本→期次映射与开放时间；
 *     - 期次详情 Roster 提供角色名单。
 *
 * 唯一查询口径：官方版本号 *5.0奇旅角色列表
 *   - 仅接受 X.Y 纯版本号（无 v 前缀、无补丁号、无“版”后缀、无月份指令）；
 *   - 第二期数据未发布时 *5.1 直接 miss，不会误命中第一期。
 *
 * 官方角色分组定名（miyoushe 80247773）：
 *   Trial=试用角色；Fortune=「吉运旅伴」（当期赐福加成，非准入白名单）；
 *   Special/exempt=「畅行旅伴」（豁免本期 ban 命途/属性）。
 *   4001 期 ban_path=巡猎、ban_element=虚数，即本期封禁规则。
 */
import { getAliothPage, getNanokaManifest, getNanokaJson } from '../../Genshin/endgame/sources.js'

const HOUR = 3600 * 1000
const DAY = 24 * HOUR
/**
 * 缓存时效（与 Genshin/rolecombat 一致）：TTL 是新鲜度下限而非轮询间隔，
 * 仅在指令命中且缓存过期时重拉，磁盘缓存由全机器人共享。
 *   TTL_INDEX  manifest 版本指纹 / Alioth 期次索引：1 天，用于发现新版本与新期次；
 *   TTL_DETAIL 单期奇旅详情（角色名单/封禁规则）：7 天，期次上线后基本不变。
 * 紧急更新可删除 data/waste-plugin/endgame/cache 下对应文件立即强刷。
 */
const TTL_INDEX = DAY
const TTL_DETAIL = 7 * DAY

/** Yunzai 核心会把 * / 星铁 等前缀统一改写成 #星铁，这里同时兼容原始形态 */
const SR_PREFIX = '(?:#?(?:星铁|\\*|星轨|穹轨|星穹|崩铁|星穹铁道|崩坏星穹铁道|铁道))?'
/** 官方游戏版本号：仅接受 X.Y（如 5.0） */
const VERSION_TOKEN = '\\d+\\.\\d+'
/** 模式名：奇旅 / 异境奇旅 / 我见奇旅（官方英文名 Isee's Odyssey） */
const MODE_TOKEN = '(?:异境|我见)?奇旅'

/** 指令匹配：与 apps/奇旅角色列表.js 中的 reg 保持一致 */
export const ODYSSEY_LIST_REG = new RegExp(
  `^${SR_PREFIX}${VERSION_TOKEN}${MODE_TOKEN}(?:角色|练度)(?:汇总|统计|列表)[ |0-9]*$`
)

/**
 * NanokaCc 源专用：官方游戏版本 → 奇旅期次目录。
 * Nanoka 索引无官方版本字段，只能内置维护；key 为纯 X.Y，value 为期次 ID 与中文名。
 * Alioth 源不使用此表（动态读取 Phases[].Ver）。
 */
const NANOKA_VERSION_PHASE = {
  '5.0': { id: 4001, name: '星旅初程' }
}

/** 统一时间展示："2027/02/22 - 2027/04/05" → "2027/02/22 ~ 2027/04/05" */
function prettyTimeText(text) {
  return String(text || '').replace(/\s+-\s+/g, ' ~ ').trim()
}

/**
 * 从指令文本解析官方版本号（含 Yunzai 改写后的 #星铁 前缀形态）。
 * @returns {string|null} 如 "5.0"；非版本指令返回 null
 */
export function parseOdysseyVersion(msg = '') {
  const m = new RegExp(`^${SR_PREFIX}(${VERSION_TOKEN})${MODE_TOKEN}`).exec(String(msg || '').trim())
  return m ? m[1] : null
}

/**
 * alioth 期次 Ver 字段 → 该期的【官方版本键】。
 * "5.0-5.1" 表示内容横跨版本，但模式随 5.0 上线，权威归属取起始段 5.0。
 */
function phaseOfficialVersion(phase) {
  const first = String(phase?.Ver || '').split('-')[0].trim()
  return /^\d+\.\d+$/.test(first) ? first : ''
}

/** NanokaCc 角色名单：按期次 ID 直取 hsr/<ver>/zh/odyssey/<id>.json */
async function getNanokaRoster(phaseId) {
  const manifest = await getNanokaManifest({ ttlMs: TTL_INDEX })
  const version = manifest?.hsr?.latest
  if (!version) return null

  const detail = await getNanokaJson(`hsr/${version}/zh/odyssey/${phaseId}.json`, { ttlMs: TTL_DETAIL })
  if (!detail || (!Array.isArray(detail.trial_avatar) && !Array.isArray(detail.fortune_avatar))) {
    return null
  }

  const fortune = Array.isArray(detail.fortune_avatar)
    ? detail.fortune_avatar.map((f) => ({ id: f.id, level: f.level || 1 }))
    : []

  return {
    version,
    name: detail.name || '',
    banPaths: detail.ban_path || [],
    banElems: detail.ban_element || [],
    trialIds: detail.trial_avatar || [],
    specialIds: detail.exempt_avatar || [],
    fortune,
    fortuneIds: fortune.map((f) => f.id)
  }
}

/** source=1：纯 NanokaCc（内置版本目录定位期次，详情提供名单；不访问 alioth） */
async function getNanokaSchedule(version) {
  const entry = NANOKA_VERSION_PHASE[version]
  if (!entry) {
    return {
      miss: true,
      source: 'nanoka',
      sourceLabel: 'NanokaCc',
      version,
      ranges: Object.entries(NANOKA_VERSION_PHASE).map(([ver, p]) => ({
        id: p.id,
        name: p.name || `奇旅期次 ${p.id}`,
        officialVer: ver,
        officialTime: ''
      }))
    }
  }

  const roster = await getNanokaRoster(entry.id)
  if (!roster) return null

  return {
    source: 'nanoka',
    sourceLabel: 'NanokaCc',
    /** NanokaCc 客户端数据版本（如 4.8.51），仅用于来源展示 */
    version: roster.version || '',
    /** 指令查询的官方游戏版本（如 5.0） */
    gameVersion: version,
    phaseId: entry.id,
    name: roster.name || entry.name || `奇旅期次 ${entry.id}`,
    officialVer: version,
    // Nanoka 索引日期为解包占位时间，不是官方开放日程，不对外展示
    timeText: '',
    officialTime: '',
    banPaths: roster.banPaths,
    banElems: roster.banElems,
    trialIds: roster.trialIds,
    specialIds: roster.specialIds,
    fortune: roster.fortune,
    fortuneIds: roster.fortuneIds
  }
}

/** alioth 角色名单：期次详情 Roster */
async function getAliothRoster(phaseId) {
  const detailPage = await getAliothPage(`/sr/odyssey/${phaseId}`, { ttlMs: TTL_DETAIL })
  const roster = detailPage?.data?.[`hsr:ch:odyssey:index:phase:${phaseId}`]?.Roster
  if (!roster) return null

  const fortune = Array.isArray(roster.Fortune)
    ? roster.Fortune.map((f) => ({ id: f.ID, level: f.Level || 1 }))
    : []

  return {
    banPaths: roster.BanPath || [],
    banElems: roster.BanElem || [],
    trialIds: (roster.Trial || []).map((c) => c.ID),
    specialIds: (roster.Special || []).map((c) => c.ID),
    fortune,
    fortuneIds: fortune.map((f) => f.id)
  }
}

/** source=2：纯 Alioth SR（索引动态定位版本 + 详情 Roster） */
async function getAliothSchedule(version) {
  const indexPage = await getAliothPage('/sr/odyssey', { ttlMs: TTL_INDEX })
  const phases = indexPage?.data?.['hsr:ch:odyssey:index']?.Phases || []
  if (!phases.length) return null

  const picked = phases
    .filter((p) => phaseOfficialVersion(p) === version)
    .sort((a, b) => b._id - a._id)[0]

  if (!picked) {
    return {
      miss: true,
      source: 'alioth',
      sourceLabel: 'Alioth',
      version,
      ranges: phases.map((p) => ({
        id: p._id,
        name: p.Name || `Odyssey ${p._id}`,
        officialVer: phaseOfficialVersion(p),
        officialTime: prettyTimeText(p.Time)
      }))
    }
  }

  const roster = await getAliothRoster(picked._id)
  if (!roster) return null

  const officialTime = prettyTimeText(picked.Time)
  return {
    source: 'alioth',
    sourceLabel: 'Alioth',
    version: '',
    gameVersion: version,
    phaseId: picked._id,
    name: picked.Name || `Odyssey ${picked._id}`,
    officialVer: phaseOfficialVersion(picked),
    timeText: officialTime,
    officialTime,
    banPaths: roster.banPaths,
    banElems: roster.banElems,
    trialIds: roster.trialIds,
    specialIds: roster.specialIds,
    fortune: roster.fortune,
    fortuneIds: roster.fortuneIds
  }
}

/**
 * 按官方游戏版本精确获取奇旅期次（如 *5.0奇旅角色列表）。
 * @param {string} version 官方 X.Y 版本号
 * @param {object} [options]
 * @param {1|2} [options.source=1] 1=仅 NanokaCc HSR（内置版本目录）；2=仅 Alioth SR。
 *   所选源无该版本期次时返回 {miss:true}，请求失败返回 null；不会跨源兜底。
 * @returns {Promise<object|null>}
 */
export async function getOdysseyScheduleByVersion(version, options = {}) {
  const source = Number(options.source) === 2 ? 2 : 1
  const key = String(version || '').trim()
  const label = source === 2 ? 'Alioth' : 'NanokaCc'
  try {
    return source === 2 ? await getAliothSchedule(key) : await getNanokaSchedule(key)
  } catch (err) {
    globalThis.logger?.error?.(`[奇旅角色列表] ${label} 期次获取失败：${err?.message || err}`)
    return null
  }
}
