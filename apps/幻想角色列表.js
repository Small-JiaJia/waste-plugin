/**
 * #202407幻想角色列表（幻想真境剧诗 · 入场角色统计）
 *
 * 移植自 miao-plugin/apps/profile.js 的 YzprofileRoleStat / ProfileStat.roleStat 流程，
 * 并将期次数据源替换为 NanokaCc（主）+ alioth（兜底），HomDGCat / hakush 源已移除。
 *
 * 优先级 5 高于 miao-plugin 的 profile 插件（priority 50）：
 * Yunzai loader 按 priority 升序执行，本插件处理后返回非 false 即阻断后续 miao 指令。
 *
 * 角色面板数据仍复用 miao-plugin 的 MysApi / Player / Character 管线与 profile-stat 模板资源，
 * 模板副本位于 resources/character/profile-stat.html。
 */
import lodash from 'lodash'
import plugin from '../../../lib/plugins/plugin.js'
import { MysApi, Player, Character } from '../../miao-plugin/models/index.js'
import { Common, Format } from '../../miao-plugin/components/index.js'
import { ROLE_COMBAT_LIST_REG, parseRoleCombatMonth, getRoleCombatSchedule } from '../Genshin/rolecombat/schedule.js'
import { getConfig } from '../model/config.js'

/** 排除人偶（旅行者人偶？miao 原逻辑固定排除这两个 ID） */
const NOT_MANEKIN_IDS = [10000117, 10000118]

export class roleCombatList extends plugin {
  constructor() {
    const roleCfg = getConfig().roleList?.genshin || {}
    super({
      name: '幻想角色列表',
      dsc: '指定月份幻想真境剧诗入场角色统计（NanokaCc + alioth 数据源）',
      event: 'message',
      priority: Number(roleCfg.priority) || 5,
      rule: [
        {
          reg: ROLE_COMBAT_LIST_REG,
          fnc: 'roleCombatList'
        }
      ]
    })
  }

  /** 开幕试用角色在玩家面板中不存在时，补一份 80 级假数据（移植自 ProfileStat.mergeStart） */
  mergeStartAvatars(avatars, initialIds) {
    const initialAvatars = []
    for (const id of initialIds || []) {
      const char = Character.get(id)
      if (!char) continue
      initialAvatars.push({
        id,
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
          q: { level: 8, original: 8 }
        }
      })
    }

    const avatarMap = new Map()
    for (const avatar of avatars || []) avatarMap.set(avatar.id, avatar)
    for (const initial of initialAvatars) {
      if (avatarMap.has(initial.id)) {
        const existing = avatarMap.get(initial.id)
        avatarMap.set(initial.id, existing.level >= initial.level ? existing : initial)
      } else {
        avatarMap.set(initial.id, initial)
      }
    }

    let merged = [...avatarMap.values()]
    merged = lodash.orderBy(merged, 'elem,level,star,aeq,cons,weapon.level,weapon.star,weapon.affix,fetter'.split(','))
    merged = merged.reverse()
    return merged
  }

  /** 筛选：特邀角色 或 当期限制元素；等级 ≥ minLevel（默认 70）；排除人偶（移植自 ProfileStat.getRoleFilterFunc） */
  filterRoleAvatars(avatars, elements, invitationIds, minLevel = 70) {
    const elementSet = new Set(elements || [])
    const invitationSet = new Set(invitationIds || [])
    return lodash.filter(avatars, (ds) => {
      if (!ds || Number(ds.level || 0) < minLevel) return false
      if (NOT_MANEKIN_IDS.includes(ds.id)) return false
      return invitationSet.has(ds.id) || elementSet.has(ds.elem)
    })
  }

  /** 期次概要文本：限制元素 / 开幕角色 / 特邀角色 / 怪物情报（移植自 sendRoleCombatInfo） */
  buildSummaryText(schedule) {
    const formatNames = (ids) => lodash.compact((ids || []).map((id) => Character.get(id))).map((c) => c.name)
    const lines = [
      `限制元素：${(schedule.elements || []).map((el) => Format.elemName(el)).join('、')}`,
      `开幕角色：${formatNames(schedule.initialIds).join('、')}`,
      `特邀角色：${formatNames(schedule.invitationIds).join('、')}`
    ]
    if (schedule.monsterInfo) lines.push(schedule.monsterInfo)
    const source = schedule.version ? `${schedule.sourceLabel} ${schedule.version}` : schedule.sourceLabel
    lines.push(`数据来源：${source}`)
    return lines.join('\n')
  }

  async roleCombatList(e) {
    const cfg = getConfig().roleList?.genshin || {}
    if (cfg.enable === false) return false
    const minLevel = Number(cfg.minLevel) || 70
    const scale = (Number(cfg.renderScale) || 140) / 100
    const source = Number(cfg.source) === 2 ? 2 : 1

    const month = parseRoleCombatMonth(e.msg)
    if (!month) return false

    let schedule
    try {
      schedule = await getRoleCombatSchedule(month.year, month.month, { source })
    } catch (err) {
      logger.error(`[幻想角色列表] 期次数据查询失败：${err?.message || err}`)
      schedule = null
    }
    if (!schedule) {
      const dbName = source === 2 ? 'Alioth' : 'NanokaCc'
      await e.reply(`未从 ${dbName} 获取到 ${month.yyyymm} 幻想真境剧诗期次数据（该数据源无此月份或暂时不可用）；可在配置中切换数据源`)
      return true
    }

    // 角色面板数据沿用 miao 的 CK / Player 管线
    const mys = await MysApi.init(e)
    if (!mys || !mys.uid) {
      await e.reply('请先绑定 Cookie（【#刷新ck】）后再查询幻想角色列表')
      return true
    }
    const uid = mys.uid

    const player = Player.create(e, 'gs')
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
      }, 'gs')
    } catch (err) {
      logger.error(`[幻想角色列表] 角色面板数据获取失败：${err?.stack || err}`)
    }

    if (!avatarRet || avatarRet.length === 0) {
      await e.reply(`查询失败，暂未获得 #${uid} 角色数据，请绑定 CK 或发送【#更新面板】`)
      return true
    }

    // 先发期次概要文本
    await e.reply(this.buildSummaryText(schedule))

    // 合并开幕试用角色后按剧诗规则筛选
    avatarRet = this.mergeStartAvatars(avatarRet, schedule.initialIds)
    avatarRet = this.filterRoleAvatars(avatarRet, schedule.elements, schedule.invitationIds, minLevel)

    if (avatarRet.length === 0) {
      await e.reply(`当前筛选条件下没有符合的角色（限制元素或特邀角色，且等级 ≥ ${minLevel}，已排除人偶）`)
      return true
    }

    const faceChar = Character.get(player.face) || Character.get(avatarRet[0]?.id)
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

    // 凌晨 4 点前算前一天（与 miao 一致，模板 stat 模式实际不使用 week）
    const now = new Date()
    if (now.getHours() < 4) now.setDate(now.getDate() - 1)

    return await Common.render('waste-plugin', 'character/profile-stat', {
      save_id: uid,
      uid,
      info,
      isRole: true,
      updateTime: player.getUpdateTime(),
      isSelfCookie: e.isSelfCookie,
      face,
      mode: 'stat',
      week: now.getDay(),
      avatars: avatarRet,
      game: 'gs',
      pluginName: 'waste-plugin'
    }, { e, scale })
  }
}
