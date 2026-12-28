/**
 * Guoba-Plugin 面板配置适配
 * 契约：Guoba 扫描插件根目录的 guoba.support.js 并调用导出的 supportGuoba()。
 * 表单项与 config/default.yaml 的 roleList 段一一对应；保存写入 config/config.yaml。
 */
import { getConfig, getUserConfig, writeUserConfig } from './model/config.js'

const num = (v, min, max, dft) => {
  const n = Number(v)
  if (!Number.isFinite(n)) return dft
  return Math.min(max, Math.max(min, Math.round(n)))
}

/** 锅巴表单项：field 用点号表示嵌套配置 */
const sourceOptionsGi = [
  { label: '1 · NanokaCc（默认，含中文怪物/Boss 详情）', value: 1 },
  { label: '2 · Alioth（仅 Alioth theater 数据）', value: 2 }
]
const sourceOptionsSr = [
  { label: '1 · NanokaCc HSR（默认，内置 5.0→4001 版本目录）', value: 1 },
  { label: '2 · Alioth SR（动态版本映射与开放时间）', value: 2 }
]

const schemas = [
  { component: 'Divider', label: '原神 · 幻想真境剧诗角色列表（#202407幻想角色列表）' },
  {
    field: 'roleList.genshin.source',
    label: '角色数据源',
    component: 'Select',
    bottomHelpMessage: '纯净单选：选哪个就只用哪个源，不跨源补数据或自动切换；对应 miao wiki.yaml 的 roleCharInfoSource',
    componentProps: { options: sourceOptionsGi }
  },
  {
    field: 'roleList.genshin.enable',
    label: '启用该指令',
    component: 'Switch',
    bottomHelpMessage: '关闭后本插件不再处理该指令，消息继续回落到 miao-plugin'
  },
  {
    field: 'roleList.genshin.priority',
    label: '响应优先级',
    component: 'InputNumber',
    bottomHelpMessage: '数字越小越先响应，默认 5（miao-plugin 同名指令为 50）；修改后需重启生效',
    componentProps: { min: 1, max: 999, placeholder: '5' }
  },
  {
    field: 'roleList.genshin.minLevel',
    label: '练度等级门槛',
    component: 'InputNumber',
    bottomHelpMessage: '仅展示该等级及以上角色，默认 70；开幕试用补卡固定按 80 级展示',
    componentProps: { min: 1, max: 90, placeholder: '70' }
  },
  {
    field: 'roleList.genshin.renderScale',
    label: '出图精度（%）',
    component: 'InputNumber',
    bottomHelpMessage: '100~200，默认 140；数值越大图片越清晰、体积越大',
    componentProps: { min: 100, max: 200, placeholder: '140' }
  },

  { component: 'Divider', label: '星铁 · 我见奇旅角色列表（*5.0奇旅角色列表）' },
  {
    field: 'roleList.starRail.source',
    label: '角色数据源',
    component: 'Select',
    bottomHelpMessage: '纯净单选：Nanoka 用内置官方版本目录，Alioth 用动态 Ver 映射；选定后不再请求另一源',
    componentProps: { options: sourceOptionsSr }
  },
  {
    field: 'roleList.starRail.enable',
    label: '启用该指令',
    component: 'Switch',
    bottomHelpMessage: '关闭后本插件不再处理该指令（miao-plugin 无同名星铁指令，将无响应）'
  },
  {
    field: 'roleList.starRail.priority',
    label: '响应优先级',
    component: 'InputNumber',
    bottomHelpMessage: '数字越小越先响应，默认 5；修改后需重启生效',
    componentProps: { min: 1, max: 999, placeholder: '5' }
  },
  {
    field: 'roleList.starRail.minLevel',
    label: '练度等级门槛',
    component: 'InputNumber',
    bottomHelpMessage: '仅展示该等级及以上角色，默认 70；未拥有的试用角色固定按 80 级补全',
    componentProps: { min: 1, max: 90, placeholder: '70' }
  },
  {
    field: 'roleList.starRail.renderScale',
    label: '出图精度（%）',
    component: 'InputNumber',
    bottomHelpMessage: '100~200，默认 140；数值越大图片越清晰、体积越大',
    componentProps: { min: 100, max: 200, placeholder: '140' }
  }
]

const fields = schemas.map((s) => s.field).filter(Boolean)
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v)
const getPath = (obj, key) => key.split('.').reduce((o, k) => o?.[k], obj)

/** 把锅巴回传的嵌套对象摊平成点号键，便于按 field 白名单过滤 */
const flatten = (obj, pre = '') =>
  Object.entries(obj || {}).flatMap(([k, v]) => {
    const key = pre ? `${pre}.${k}` : k
    return isObj(v) && !fields.includes(key) ? flatten(v, key) : [[key, v]]
  })

function setPath(obj, key, value) {
  const keys = key.split('.')
  let o = obj
  for (const k of keys.slice(0, -1)) {
    o[k] = isObj(o[k]) ? o[k] : {}
    o = o[k]
  }
  o[keys[keys.length - 1]] = value
}

/** 保存前的取值修正：数值项夹取到合法区间，布尔项归一化 */
function normalize(key, value) {
  if (key.endsWith('.enable')) return value !== false && value !== 0 && value !== '0'
  if (key.endsWith('.source')) return Number(value) === 2 ? 2 : 1
  if (key.endsWith('.priority')) return num(value, 1, 999, 5)
  if (key.endsWith('.minLevel')) return num(value, 1, 90, 70)
  if (key.endsWith('.renderScale')) return num(value, 100, 200, 140)
  return value
}

export function supportGuoba() {
  return {
    pluginInfo: {
      name: 'waste-plugin',
      title: 'Waste 小插件',
      author: 'JiaDouDou',
      link: 'https://github.com/Small-JiaJia/waste-plugin',
      isV3: true,
      isV2: false,
      description: '幻想剧诗 / 异境奇旅角色列表、原神三路模式自动维护、抽卡模拟与抽签占卜等小工具',
      icon: 'mdi:toy-brick-outline',
      iconColor: '#4F8CFF'
    },
    configInfo: {
      schemas,
      getConfigData() {
        const cfg = getConfig()
        // 同时提供嵌套配置（...cfg）与锅巴 field 对应的点号扁平值
        const flat = Object.fromEntries(fields.map((f) => [f, getPath(cfg, f)]))
        return { ...cfg, ...flat }
      },
      setConfigData(data, { Result }) {
        // 基于现有用户配置读改写，保留锅巴表单未覆盖的手写配置
        const user = getUserConfig()
        for (const [key, raw] of flatten(data)) {
          if (!fields.includes(key)) continue
          setPath(user, key, normalize(key, raw))
        }
        writeUserConfig(user)
        return Result.ok({}, '保存成功~')
      }
    }
  }
}
