/**
 * waste-plugin 统一配置加载器
 *
 * 配置分两层，与常见 Yunzai 插件（如 ObservationPivot）一致：
 *   - config/default.yaml：随插件发布的默认结构，不要让用户改；
 *   - config/config.yaml：用户/锅巴生成的个人配置（已在 .gitignore 忽略），深度覆盖默认值。
 * getConfig() 按两个文件的 mtime 自动热重载；锅巴保存用 writeUserConfig()。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'

export const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const DEFAULT_FILE = path.join(pluginRoot, 'config', 'default.yaml')
export const USER_FILE = path.join(pluginRoot, 'config', 'config.yaml')

let cached = null
let cachedSig = ''

function mtime(file) {
  try {
    return fs.statSync(file).mtimeMs
  } catch {
    return 0
  }
}

/** 读取并解析一个 YAML 文件；不存在或解析失败时返回空对象（不阻断启动） */
export function readYaml(file) {
  if (!fs.existsSync(file)) return {}
  try {
    return YAML.parse(fs.readFileSync(file, 'utf8')) || {}
  } catch (err) {
    globalThis.logger?.error?.(`[waste-plugin] YAML 解析失败：${file}`)
    globalThis.logger?.error?.(err)
    return {}
  }
}

const isPlainObj = (v) => v && typeof v === 'object' && !Array.isArray(v)

/** 深度合并：数组与标量以覆盖值为准，对象递归合并 */
function deepMerge(base, over) {
  const out = { ...base }
  for (const [key, value] of Object.entries(over || {})) {
    out[key] = isPlainObj(value) && isPlainObj(base[key]) ? deepMerge(base[key], value) : value
  }
  return out
}

/** 获取合并后的完整配置；文件改动后下次调用自动重载 */
export function getConfig() {
  const sig = `${mtime(DEFAULT_FILE)}|${mtime(USER_FILE)}`
  if (cached && sig === cachedSig) return cached
  cached = deepMerge(readYaml(DEFAULT_FILE), readYaml(USER_FILE))
  cachedSig = sig
  return cached
}

/** 读取用户配置（锅巴回显已有值时使用） */
export function getUserConfig() {
  return readYaml(USER_FILE)
}

/** 全量写入用户配置（锅巴保存） */
export function writeUserConfig(config) {
  fs.mkdirSync(path.dirname(USER_FILE), { recursive: true })
  fs.writeFileSync(USER_FILE, YAML.stringify(config || {}))
  cached = null
  cachedSig = ''
}

/** 按点号路径取配置，如 getConfigPath('roleList.genshin.minLevel', 70) */
export function getConfigPath(key, defaultValue) {
  const value = String(key || '')
    .split('.')
    .reduce((obj, k) => (obj == null ? undefined : obj[k]), getConfig())
  return value === undefined ? defaultValue : value
}
