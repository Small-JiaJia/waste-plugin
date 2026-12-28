/**
 * 幻想真境剧诗 · 期次角色数据
 *
 * 移植自 miao-plugin/apps/profile/ProfileStat.js 的剧诗期次解析与数据归一化，
 * 数据源只保留两个，且由 config roleList.genshin.source 纯净二选一、不做跨源兜底：
 *   1. NanokaCc：
 *      - 汇总 gi/<ver>/rolecombat.json（期次 ID、live 真实开放区间、元素、buff/invite ID）
 *      - 中文详情 gi/<ver>/zh/rolecombat/<期次ID>.json（avatar_config + difficulty_config，
 *        含每幕 Boss/怪物预览名称、怪物等级与机制，怪物情报同样来自 Nanoka，不请求 alioth）
 *   2. Alioth：alioth.wiki theater 索引 + 期次详情（经 Genshin/endgame/sources.js），含怪物文本
 * 原 HomDGCat / hakush.in / gitee overall.json 数据源已移除。
 *
 * 归一化后的期次结构：
 *   {
 *     source: 'nanoka' | 'alioth',
 *     sourceLabel: 'NanokaCc' | 'Alioth',
 *     elements: string[],        // miao 元素 key：pyro/hydro/...
 *     initialIds: number[],      // 开幕（Buff）角色完整 ID：1000000xx
 *     invitationIds: number[],   // 特邀角色完整 ID
 *     monsterInfo: string        // 可选，各幕怪物名称文本（所选数据源自带）
 *   }
 */
import { getAliothIndex, getAliothPhase, getAliothMonster, getNanokaManifest, getNanokaJson } from '../endgame/sources.js'
import { loadVendorData } from '../endgame/legacy.js'

/**
 * 本地缓存时效（与 StarRail/odyssey 一致）。TTL 是「缓存多久算过期」的新鲜度下限，
 * 不是定时轮询间隔：仅当有指令查询、且对应缓存已过期时才重新发起请求；
 * 磁盘缓存由全机器人所有群/用户共享，冷门期次查过一次后不会再产生请求。
 *   TTL_INDEX   版本清单 / 期次索引 / 汇总目录：1 天。Nanoka manifest 是服务端版本指纹，
 *               过期重拉后若 gi.latest 变化（如 7.3.51 → 7.4），会自动改走新版本目录；
 *               rolecombat.json 汇总含全部期次的 live 时间，按目录时效刷新以发现新月期次。
 *   TTL_DETAIL  单个期次中文详情 / Alioth 期次详情：7 天。期次上线后角色与怪物配置基本不变。
 * 紧急更新可删除 data/waste-plugin/endgame/cache 下对应文件立即强刷。
 */
const HOUR = 3600 * 1000
const DAY = 24 * HOUR
const TTL_INDEX = DAY
const TTL_DETAIL = 7 * DAY

/**
 * 指令匹配：与 miao-plugin/apps/profile.js 幻想指令严格一致
 *   /^#202\d{3}(幻想|真境|剧诗|幻想真境剧诗)(角色|练度)(汇总|统计|列表)[ |0-9]*$/
 * miao 另一条 #202\d{3}(幻想...)练度统计 已被本正则覆盖（练度 + 统计）。
 * 不支持 202407月 / 2024年7月 / 24年7月 / 裸 7月 等 miao 没有的写法。
 */
export const ROLE_COMBAT_LIST_REG = /^#202\d{3}(幻想|真境|剧诗|幻想真境剧诗)(角色|练度)(汇总|统计|列表)[ |0-9]*$/

/** NanokaCc rolecombat.json 的元素编号 → miao 元素 key（编号口径同 hakush） */
const NANOKA_ELEM_MAP = {
  2: 'pyro',
  3: 'hydro',
  4: 'dendro',
  5: 'electro',
  6: 'cryo',
  7: 'anemo',
  8: 'geo'
}

/** alioth 期次 Elem 英文名 → miao 元素 key */
const ALIOTH_ELEM_MAP = {
  Fire: 'pyro',
  Water: 'hydro',
  Grass: 'dendro',
  Elec: 'electro',
  Ice: 'cryo',
  Wind: 'anemo',
  Rock: 'geo'
}

const pad2 = (n) => String(n).padStart(2, '0')

/**
 * 从指令文本解析目标月份（口径同 miao ProfileStat.getMazeId：只认 #202MMM 六位 token）。
 * 仅支持 miao 原指令形态：#202407幻想角色列表 / #202407幻想练度统计 等。
 * @returns {{year:number, month:number, yyyymm:string}|null}
 */
export function parseRoleCombatMonth(msg = '') {
  const m = /^#(202\d{3})(?:幻想|真境|剧诗|幻想真境剧诗)/.exec(String(msg || '').trim())
  if (!m) return null

  const token = m[1]
  const year = Number(token.slice(0, 4))
  const month = Number(token.slice(4, 6))
  if (month < 1 || month > 12) return null
  return { year, month, yyyymm: token }
}

/** 读取旧 vendor maze.js 中的怪物 ID → { Name } 映射（alioth 新期怪物名仍复用它） */
let monsterNameCache
function getMonsterNameMap() {
  if (monsterNameCache !== undefined) return monsterNameCache
  try {
    monsterNameCache = loadVendorData('maze.js', '_mons') || {}
  } catch (err) {
    globalThis.logger?.debug?.(`[幻想角色列表] 读取 vendor 怪物名失败：${err?.message || err}`)
    monsterNameCache = {}
  }
  return monsterNameCache
}

function cleanMonsterName(name) {
  return String(name || '').replace(/<.*?>/g, '').trim()
}

/**
 * 用 alioth 期次的 Boss / Arcana 预览 + vendor 怪物名，
 * 还原 miao 版「第三幕/第六幕/第八幕/第十幕/圣牌挑战 I/II」怪物文本（含限时）。
 * vendor 字典缺新怪物名时回退到 alioth 怪物详情页（落盘缓存，避免漏幕）。
 */
async function buildAliothMonsterInfo(phase) {
  const mons = getMonsterNameMap()
  const lines = []
  const addLine = async (label, entry) => {
    const names = []
    for (const m of entry?.Monsters || []) {
      let name = cleanMonsterName(mons[m.ID]?.Name)
      if (!name) {
        try {
          const detail = await getAliothMonster(m.ID)
          name = cleanMonsterName(detail?.Name)
        } catch (err) {
          globalThis.logger?.debug?.(`[幻想角色列表] Alioth 怪物 ${m.ID} 名称获取失败：${err?.message || err}`)
        }
      }
      if (name && !names.includes(name)) names.push(name)
    }
    if (!names.length) return
    const time = entry?.Time ? `（${entry.Time}）` : ''
    lines.push(`${label}：${names.join('、')}${time}`)
  }

  const bossLabels = ['第三幕', '第六幕', '第八幕', '第十幕']
  for (let i = 0; i < Math.min(4, (phase?.Boss || []).length); i++) {
    await addLine(bossLabels[i], phase.Boss[i])
  }

  const arcanaLabels = ['圣牌挑战 I', '圣牌挑战 II']
  for (let i = 0; i < Math.min(2, (phase?.Arcana || []).length); i++) {
    await addLine(arcanaLabels[i], phase.Arcana[i])
  }

  return lines.join('\n')
}

/** "2027-01-01 04:00:00" → 时间戳；无法解析返回 NaN */
function parseScheduleTime(value) {
  if (!value) return NaN
  const t = Date.parse(String(value).replace(' ', 'T'))
  return Number.isNaN(t) ? NaN : t
}

/**
 * 从 NanokaCc rolecombat.json 选出目标月份对应的期次条目。
 *
 * 数据里每期有两组时间（2026 年末客户端分段解包后尤其明显）：
 *   - live_begin/live_end：该期在正式服的真实开放区间（如 KEY33 = 2027-01-01 ~ 2027-02-01）；
 *   - begin/end：解包片段的生效区间，可能是月中单日/跨月碎片（如 KEY33.begin = 2026-12-09）。
 * 因此不能只按 begin 的年月前缀匹配（会漏掉 #202701）。
 * 做法：以目标月 15 日 12:00 为探测点，落在 [start,end) 内的条目为候选；
 * 优先带 live_* 的正式排期，其次起点最接近目标月刷新点（1 日 04:00）的条目；
 * 都没有时回退旧的 begin 前缀匹配，兼容早期无完整 end 的数据。
 */
function pickNanokaEntry(all, year, month) {
  const probe = new Date(year, month - 1, 15, 12, 0, 0).getTime()
  const monthStart = new Date(year, month - 1, 1, 4, 0, 0).getTime()
  const candidates = []

  for (const [key, item] of Object.entries(all || {})) {
    if (!item || typeof item !== 'object') continue
    const hasLive = !!(item.live_begin || item.live_end)
    const start = parseScheduleTime(item.live_begin || item.begin)
    const end = parseScheduleTime(item.live_end || item.end)
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue
    if (start <= probe && probe < end) {
      candidates.push({ key, item, hasLive, gap: Math.abs(start - monthStart) })
    }
  }

  if (candidates.length) {
    candidates.sort((a, b) => Number(b.hasLive) - Number(a.hasLive) || a.gap - b.gap)
    return { key: candidates[0].key, item: candidates[0].item }
  }

  const ym = `${year}-${pad2(month)}`
  const fallbackKey = Object.keys(all || {}).find((key) => String(all[key]?.begin || '').startsWith(ym))
  return fallbackKey ? { key: fallbackKey, item: all[fallbackKey] } : null
}

/** 幕序中文标签（与 miao 文案一致：第三幕 / 第六幕 / 第八幕 / 第十幕） */
const NANOKA_ROOM_LABELS = {
  3: '第三幕',
  6: '第六幕',
  8: '第八幕',
  10: '第十幕'
}

/**
 * 从 NanokaCc 中文期次详情 difficulty_config 提取各 Boss 幕怪物情报。
 * 取最高难度（key 数字最大）的 room，输出所有带怪物预览 / Boss 标题的幕，
 * 如「第三幕：隐山猊兽」。名称在 zh 详情中已是中文，无需再查怪物字典。
 */
function buildNanokaMonsterInfo(detail) {
  const dc = detail?.difficulty_config
  if (!dc || typeof dc !== 'object') return ''
  const diffKey = Object.keys(dc)
    .map(Number)
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => b - a)[0]
  const rooms = diffKey === undefined ? null : dc[String(diffKey)]?.room
  if (!rooms || typeof rooms !== 'object') return ''

  const lines = []
  for (const [roomNo, room] of Object.entries(rooms)) {
    const names = [...new Set((room?.monster_preview_list || [])
      .map((m) => cleanMonsterName(m?.name))
      .filter(Boolean))]
    const title = cleanMonsterName(room?.title)
    if (!names.length && !title) continue
    const label = NANOKA_ROOM_LABELS[Number(roomNo)] || `第${roomNo}幕`
    lines.push(`${label}：${names.length ? names.join('、') : title}`)
  }
  return lines.join('\n')
}

/**
 * NanokaCc 独立数据源：汇总按真实开放区间（live_*）定位月份与期次 ID，
 * 再拉取该期中文详情补齐角色配置与怪物情报；全程不访问 alioth。
 */
async function getNanokaSchedule(year, month) {
  const manifest = await getNanokaManifest({ ttlMs: TTL_INDEX })
  const version = manifest?.gi?.latest
  if (!version) return null

  const all = await getNanokaJson(`gi/${version}/rolecombat.json`, { ttlMs: TTL_INDEX })
  const picked = pickNanokaEntry(all, year, month)
  if (!picked) return null
  const entry = picked.item

  // 中文详情（角色配置 + 怪物/Boss 情报）；详情缺失时退回汇总 ID，怪物情报留空
  let detail = null
  try {
    detail = await getNanokaJson(`gi/${version}/zh/rolecombat/${picked.key}.json`, { ttlMs: TTL_DETAIL })
  } catch (err) {
    globalThis.logger?.debug?.(`[幻想角色列表] NanokaCc 期次详情 ${picked.key} 获取失败：${err?.message || err}`)
  }
  const avatarCfg = detail?.avatar_config || {}
  const detailBuffIds = (avatarCfg.buff_avatar_list || []).map((b) => b?.id).filter(Boolean)

  return {
    source: 'nanoka',
    sourceLabel: 'NanokaCc',
    version,
    phaseId: Number(picked.key),
    elements: (avatarCfg.element_list || entry.element || [])
      .map((code) => NANOKA_ELEM_MAP[code])
      .filter(Boolean),
    initialIds: detailBuffIds.length ? detailBuffIds : (entry.buff || []),
    invitationIds: avatarCfg.invite_avatar_list || entry.invite || [],
    monsterInfo: buildNanokaMonsterInfo(detail)
  }
}

/** source=2 独立数据源 Alioth：theater 索引 Time 为 "YYYY/MM"，Ver 为该期归属的游戏版本 */
async function getAliothSchedule(year, month) {
  const index = await getAliothIndex('theater', { ttlMs: TTL_INDEX })
  const ym = `${year}/${pad2(month)}`
  const meta = (index.Phases || []).find((p) => String(p?.Time || '').startsWith(ym))
  if (!meta) return null

  const phase = await getAliothPhase('theater', meta._id, { ttlMs: TTL_DETAIL })
  return {
    source: 'alioth',
    sourceLabel: 'Alioth',
    // alioth 无独立数据版本号；meta.Ver 是该期归属的游戏版本，单独存放避免与 Nanoka 数据版本混淆
    gameVer: meta.Ver || '',
    time: meta.Time,
    phaseId: meta._id,
    elements: (phase.Elem || []).map((name) => ALIOTH_ELEM_MAP[name]).filter(Boolean),
    // alioth 短 ID 与 miao/hakush 一致，需要 +10000000 转完整角色 ID
    initialIds: (phase.Initial || []).map((item) => item.ID + 10000000),
    invitationIds: (phase.Invitation || []).map((item) => item.ID + 10000000),
    monsterInfo: await buildAliothMonsterInfo(phase)
  }
}

/**
 * 获取指定月份的剧诗期次归一化数据（数据源纯净二选一，不做跨源兜底）。
 * @param {number} year
 * @param {number} month
 * @param {object} [options]
 * @param {1|2} [options.source=1] 1=仅 NanokaCc（含其中文详情怪物情报）；2=仅 Alioth。
 *   对应 config roleList.genshin.source。所选源无该期或请求失败时返回 null，由调用方提示，
 *   不会静默切换到另一个数据源。
 * @returns {Promise<object|null>}
 */
export async function getRoleCombatSchedule(year, month, options = {}) {
  const source = Number(options.source) === 2 ? 2 : 1
  const fetcher = source === 2 ? getAliothSchedule : getNanokaSchedule
  const label = source === 2 ? 'Alioth' : 'NanokaCc'
  try {
    return await fetcher(year, month)
  } catch (err) {
    globalThis.logger?.error?.(`[幻想角色列表] ${label} 期次获取失败：${err?.message || err}`)
    return null
  }
}
