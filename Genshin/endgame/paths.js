import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const pluginRoot = path.resolve(__dirname, '../..')
export const yunzaiRoot = path.resolve(pluginRoot, '../..')
export const legacyRoot = path.join(pluginRoot, 'resources/genshin/endgame/legacy')
export const generatedRoot = path.join(pluginRoot, 'resources/genshin/endgame/generated')
export const assetsRoot = path.join(pluginRoot, 'resources/genshin/endgame/assets')
export const dataRoot = path.join(yunzaiRoot, 'data/waste-plugin/endgame')
export const cacheRoot = path.join(dataRoot, 'cache')
export const snapshotRoot = path.join(dataRoot, 'snapshots')
export const stateFile = path.join(dataRoot, 'state.json')
export const outputRoot = path.join(pluginRoot, 'resources/genshin')
export const outputDirs = {
  abyss: path.join(outputRoot, '深境螺旋'),
  theater: path.join(outputRoot, '幻想真境剧诗'),
  stygian: path.join(outputRoot, '幽境危战'),
}
