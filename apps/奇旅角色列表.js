/**
 * *5.0奇旅角色列表（崩坏：星穹铁道 · 我见奇旅/异境奇旅 Odyssey 入场角色统计）
 *
 * 与 apps/幻想角色列表.js 同方向的星铁版本：
 *   - 查询词：仅支持官方版本号（*5.0奇旅角色列表）。版本键取 alioth 索引 Ver 起始段
 *     精确匹配（5.0-5.1 归一化为 5.0），不做区间包含；*5.1 及更高后续版本在数据源
 *     发布对应期次前统一回复 miss（文案参考 miao 原神侧无该期数据的两行提示）。
 *     不提供月份形式，避免解包占位时间与官方日程错位造成误导；
 *   - 角色名单：按期次 ID 直取 NanokaCc HSR（zh/odyssey/<id>.json），
 *     失败时用 alioth 期次详情 Roster；
 *   - 角色面板：复用 miao-plugin 的 MysApi / Player / Character 星铁管线；
 *   - 渲染：复用移植到 waste-plugin 的 character/profile-stat 模板（game=sr）。
 *
 * Yunzai 核心会把 * / 星铁 前缀统一改写为 #星铁，正则对两种形态均兼容。
 * priority 5 高于 miao-plugin（50），命中并处理后阻断后续插件。
 */
import lodash from 'lodash'
import plugin from '../../../lib/plugins/plugin.js'
import { MysApi, Player, Character } from '../../miao-plugin/models/index.js'
import { Common } from '../../miao-plugin/components/index.js'
import {
  ODYSSEY_LIST_REG,
  parseOdysseyVersion,
  getOdysseyScheduleByVersion
} from '../StarRail/odyssey/schedule.js'
import { getConfig } from '../model/config.js'

/** 命途枚举 → 中文名（Nanoka 用内部代号 Rogue，alioth 用语义名 Hunt，两者都兼容） */
const PATH_NAME = {
  Rogue: '巡猎',
  Hunt: '巡猎',
  Warrior: '毁灭',
  Destruction: '毁灭',
  Mage: '智识',
  Erudition: '智识',
  Shaman: '同谐',
  Harmony: '同谐',
  Warlock: '虚无',
  Nihility: '虚无',
  Knight: '存护',
  Preservation: '存护',
  Priest: '丰饶',
  Abundance: '丰饶',
  Memory: '记忆',
  Remembrance: '记忆',
  Elation: '欢愉'
}

/** 属性枚举 → 中文名 */
const ELEM_NAME = {
  Physical: '物理',
  Fire: '火',
  Ice: '冰',
  Lightning: '雷',
  Thunder: '雷',
  Wind: '风',
  Quantum: '量子',
  Imaginary: '虚数'
}

export class odysseyRoleList extends plugin {
  constructor() {
    const roleCfg = getConfig().roleList?.starRail || {}
    super({
      name: '奇旅角色列表',
      dsc: '按官方版本号查询我见奇旅入场角色统计（NanokaCc HSR + alioth SR 数据源）',
      event: 'message',
      priority: Number(roleCfg.priority) || 5,
      rule: [
        {
          reg: ODYSSEY_LIST_REG,
          fnc: 'odysseyRoleList'
        }
      ]
    })
  }

  /** 试用角色在玩家面板中不存在时，补一份 80 级假数据（对齐原神版 mergeStart，补 T 行迹） */
  mergeTrialAvatars(avatars, trialIds) {
    const trialAvatars = []
    for (const id of trialIds || []) {
      const char = Character.get(id, 'sr')
      if (!char) continue
      trialAvatars.push({
        id,
        game: 'sr',
        name: char.name,
        elem: char.elem,
        abbr: char.abbr,
        star: char.star,
        face: char.face,
        level: 80,
        cons: 0,
        talent: {
          a: { level: 8, original: 8 },
          e: { level: 8, original: 8 },
          q: { level: 8, original: 8 },
          t: { level: 8, original: 8 }
        }
      })
    }

    const avatarMap = new Map()
    for (const avatar of avatars || []) avatarMap.set(avatar.id, avatar)
    for (const trial of trialAvatars) {
      if (avatarMap.has(trial.id)) {
        const existing = avatarMap.get(trial.id)
        avatarMap.set(trial.id, existing.level >= trial.level ? existing : trial)
      } else {
        avatarMap.set(trial.id, trial)
      }
    }

    let merged = [...avatarMap.values()]
    merged = lodash.orderBy(merged, 'elem,level,star,aeq,cons,weapon.level,weapon.star,weapon.affix,fetter'.split(','))
    merged = merged.reverse()
    return merged
  }

  /**
   * 筛选本期可登场角色（与 miao 原神「幻想角色列表」的本期限制语义同构，但规则方向相反）：
   *   - 等级 ≥70（沿用练度统计线）；
   *   - 试用位 trial 保留：官方提供的试用角色，含 mergeTrialAvatars 补的 80 级假数据；
   *   - 畅行旅伴 special/exempt 豁免本期 ban（如 4001 的银狼LV.999 为虚数仍可上场）；
   *   - 其余角色：命途与属性均不命中本期 banPath/banElem 才保留。
   * 吉运旅伴 fortune 只是当期赐福加成名单（fortune_avatar.level 为吉运等级），不是准入白名单，不参与筛选。
   * 口径注意：miao 星铁元数据用 weapon 字段存中文命途（如「巡猎」）、elem 存中文属性（如「虚数」）；
   * 数据源 ban 枚举是英文码（Nanoka Rogue / alioth Hunt，Imaginary 等），用 PATH_NAME/ELEM_NAME 归一化。
   */
  filterOdysseyAvatars(avatars, schedule, minLevel = 70) {
    const banPaths = new Set((schedule.banPaths || []).map((p) => PATH_NAME[p] || p))
    const banElems = new Set((schedule.banElems || []).map((el) => ELEM_NAME[el] || el))
    const trialIds = new Set(schedule.trialIds || [])
    const exemptIds = new Set(schedule.specialIds || [])

    return lodash.filter(avatars, (ds) => {
      if (!ds || Number(ds.level || 0) < minLevel) return false
      const id = ds.id
      // 试用位与畅行豁免位不受 ban 规则限制
      if (trialIds.has(id) || exemptIds.has(id)) return true

      const char = Character.get(id, 'sr')
      const path = char?.weapon || ''
      const elem = char?.elem || ds.elem || ''
      // 元数据缺失时不做命途误杀（banPaths.has('') 恒为 false）；属性仍可正常判定
      return !banPaths.has(path) && !banElems.has(elem)
    })
  }

  /** 是否为多命途形态角色：开拓者（穹/星）与三月七，同一角色拥有多个命途形态 */
  isMultiPathAvatar(id) {
    const char = Character.get(id, 'sr')
    return !!char && (char.isTrailblazer || char.meta?.key === 'mar7th')
  }

  /** 多命途形态角色展示名：开拓者统一「开拓者·命途」，三月七补齐「三月七·命途」 */
  multiPathName(id) {
    const char = Character.get(id, 'sr')
    if (!char) return ''
    const path = char.weapon || ''
    if (char.isTrailblazer) return path ? `开拓者·${path}` : '开拓者'
    return path ? `三月七·${path}` : '三月七'
  }

  /**
   * 拆分普通角色与多命途形态角色，模板中分区展示（普通列表在上，多命途形态列表在下）。
   * multiCharCount 为多命途角色本体数：同一角色的多个命途形态只计 1 名。
   */
  splitMultiPathAvatars(avatars) {
    const normal = []
    const multi = []
    const multiKeys = new Set()
    for (const avatar of avatars || []) {
      if (this.isMultiPathAvatar(avatar.id)) {
        const char = Character.get(avatar.id, 'sr')
        multiKeys.add(char?.meta?.key || avatar.id)
        const label = this.multiPathName(avatar.id)
        multi.push({ ...avatar, abbr: label || avatar.abbr || avatar.name })
      } else {
        normal.push(avatar)
      }
    }
    return { normal, multi, multiCharCount: multiKeys.size }
  }

  /** 期次概要文本 */
  buildSummaryText(schedule) {
    const charName = (id) => Character.get(id, 'sr')?.name
    const joinNames = (ids) => lodash.compact((ids || []).map(charName)).join('、')

    const lines = [`奇旅期次：${schedule.name}（${schedule.gameVersion || schedule.officialVer || ''}）`]
    if (schedule.officialTime) {
      lines.push(`官方开放：${schedule.officialTime}（官方日程，角色名单为已曝光前瞻数据）`)
    } else if (schedule.timeText) {
      lines.push(`数据排期：${schedule.timeText}（解包时间，未经官方确认）`)
    }
    const paths = (schedule.banPaths || []).map((p) => PATH_NAME[p] || p)
    const elems = (schedule.banElems || []).map((e) => ELEM_NAME[e] || e)
    if (paths.length) lines.push(`封禁命途：${paths.join('、')}`)
    if (elems.length) lines.push(`封禁属性：${elems.join('、')}`)
    if (schedule.trialIds?.length) lines.push(`试用角色：${joinNames(schedule.trialIds)}`)
    if (schedule.fortune?.length) {
      const fortuneText = schedule.fortune
        .map((f) => {
          const name = charName(f.id)
          return name ? `${name}(吉运Lv${f.level})` : null
        })
        .filter(Boolean)
        .join('、')
      if (fortuneText) lines.push(`吉运旅伴：${fortuneText}`)
    }
    if (schedule.specialIds?.length) lines.push(`畅行旅伴：${joinNames(schedule.specialIds)}`)
    const source = schedule.version ? `${schedule.sourceLabel} ${schedule.version}` : schedule.sourceLabel
    lines.push(`数据来源：${source}`)
    return lines.join('\n')
  }

  async odysseyRoleList(e) {
    const cfg = getConfig().roleList?.starRail || {}
    if (cfg.enable === false) return false
    const minLevel = Number(cfg.minLevel) || 70
    const scale = (Number(cfg.renderScale) || 140) / 100
    const source = Number(cfg.source) === 2 ? 2 : 1

    const version = parseOdysseyVersion(e.msg)
    if (!version) return false

    // 核心通常已因 * 前缀设置 game=sr，这里显式兜底
    e.game = 'sr'
    e.isSr = true

    let schedule
    try {
      schedule = await getOdysseyScheduleByVersion(version, { source })
    } catch (err) {
      logger.error(`[奇旅角色列表] 期次数据查询失败：${err?.message || err}`)
      schedule = null
    }
    if (schedule?.miss) {
      // 文案结构参考 miao 原神侧 ProfileStat.roleStat 无该期数据时的两行回复：
      //   当前月份不在 X 数据库中……
      //   X 数据库目前可供查询的月份：202407 - 202512
      const verNum = (v) => {
        const m = /^(\d+)\.(\d+)$/.exec(String(v || ''))
        return m ? Number(m[1]) * 100 + Number(m[2]) : -1
      }
      const ranges = schedule.ranges || []
      const latestVer = ranges
        .map((r) => r.officialVer)
        .filter(Boolean)
        .sort((a, b) => verNum(a) - verNum(b))
        .pop() || ''

      // 文案结构参考 miao 原神侧 ProfileStat.roleStat 无该期数据时的两行回复，数据库名随所选源变化
      const dbName = schedule.sourceLabel || (source === 2 ? 'Alioth' : 'NanokaCc')
      // 查询版本高于已收录的最新官方版本（5.1/5.2/5.3……）：统一说明后续版本均未发布，
      // 不把 miss 写成只针对某一个版本；旧版本/无归属版本走“不在数据库中”口径。
      const headline = latestVer && verNum(version) > verNum(latestVer)
        ? `游戏版本 ${version} 及 ${latestVer} 之后的后续版本暂无已发布的奇旅期次数据，需等官方上线对应版本并由${dbName}收录`
        : `当前版本 ${version} 不在 ${dbName} 奇旅数据库中，暂无归属该官方版本的期次数据`

      const available = ranges
        .map((r) => {
          const head = r.name || `期次${r.id}`
          const meta = [
            r.officialVer ? `官方版本 ${r.officialVer}` : '',
            r.officialTime ? `官方开放 ${r.officialTime}` : ''
          ].filter(Boolean).join('，')
          return meta ? `${head}（${meta}）` : head
        })
        .join('；')
      const body = available
        ? `${dbName} 奇旅数据库目前可供查询的版本：${available}`
        : `${dbName} 奇旅数据库暂未提供任何期次`

      await e.reply(`${headline}\n${body}`)
      return true
    }
    if (!schedule) {
      const dbName = source === 2 ? 'Alioth SR' : 'NanokaCc HSR'
      await e.reply(`未从 ${dbName} 获取到 ${version} 版本奇旅期次数据（该数据源暂时不可用或未收录）；可在配置中切换数据源`)
      return true
    }

    const mys = await MysApi.init(e)
    if (!mys || !mys.uid) {
      await e.reply('请先绑定 Cookie（【#刷新ck】）后再查询奇旅角色列表')
      return true
    }
    const uid = mys.uid

    const player = Player.create(e, 'sr')
    let avatarRet = []
    try {
      avatarRet = await player.refreshAndGetAvatarData({
        index: 2,
        detail: 1,
        talent: 1,
        rank: true,
        retType: 'array',
        sort: true,
        isRole: true
      }, 'sr')
    } catch (err) {
      logger.error(`[奇旅角色列表] 角色面板数据获取失败：${err?.stack || err}`)
    }

    if (!avatarRet || avatarRet.length === 0) {
      await e.reply(`查询失败，暂未获得 #${uid} 星铁角色数据，请绑定 CK 或发送【#星铁更新面板】`)
      return true
    }

    await e.reply(this.buildSummaryText(schedule))

    avatarRet = this.mergeTrialAvatars(avatarRet, schedule.trialIds)
    avatarRet = this.filterOdysseyAvatars(avatarRet, schedule, minLevel)

    if (avatarRet.length === 0) {
      await e.reply(`当前奇旅期次相关角色均未达到 ${minLevel} 级（试用角色会自动补 80 级展示）`)
      return true
    }

    const { normal, multi, multiCharCount } = this.splitMultiPathAvatars(avatarRet)

    const faceChar = Character.get(player.face, 'sr') || Character.get((normal[0] || multi[0])?.id, 'sr')
    const imgs = faceChar?.imgs || {}
    const face = {
      banner: imgs.banner,
      face: imgs.face,
      qFace: imgs.qFace,
      name: player.name || `#${uid}`,
      sign: player.sign,
      level: player.level
    }

    const info = player.getInfo()
    info.stats = info.stats || {}
    info.statMap = {
      achievement: '成就',
      wayPoint: '锚点',
      avatar: '角色',
      avatar5: '五星角色',
      goldCount: '金卡总数'
    }

    const now = new Date()
    if (now.getHours() < 4) now.setDate(now.getDate() - 1)

    return await Common.render('waste-plugin', 'character/profile-stat', {
      save_id: `sr-${uid}`,
      uid,
      info,
      isRole: true,
      title: '奇旅角色列表',
      updateTime: player.getUpdateTime(),
      isSelfCookie: e.isSelfCookie,
      face,
      mode: 'stat',
      week: now.getDay(),
      avatars: normal,
      multiAvatars: multi,
      totalCount: normal.length + multiCharCount,
      game: 'sr',
      pluginName: 'waste-plugin'
    }, { e, scale })
  }
}
