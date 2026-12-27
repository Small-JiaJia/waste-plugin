import fs from 'node:fs'
import {
  pluginName,
  pluginApplications
} from "./config/constant.js"

// 加载插件 apps（原有逻辑）
const files = fs.readdirSync(pluginApplications).filter(file => file.endsWith('.js'))

let ret = []

files.forEach((file) => {
  ret.push(import(`./apps/${file}`))
})

ret = await Promise.allSettled(ret)

let apps = {}
for (let i in files) {
  let name = files[i].replace('.js', '')

  if (ret[i].status !== 'fulfilled') {
    logger.error(`载入插件错误：${logger.red(name)}`)
    logger.error(ret[i].reason)
    continue
  }
  apps[name] = ret[i].value[Object.keys(ret[i].value)[0]]
}

logger.info('------(ˊ·ω·ˋ)------')
logger.info('waste-plugin载入成功!')
logger.info('仓库地址 https://github.com/Small-JiaJia/waste-plugin.git')
logger.info('Created By 小佳佳')
logger.info('-------------------')

// 三路模式：首次全历史同步、每次开机增量更新；不注册聊天指令
try {
  const { startEndgameAutoSync } = await import('./Genshin/endgame/bootstrap.js')
  startEndgameAutoSync()
} catch (err) {
  logger.error('[waste-plugin] 三路模式自动同步启动失败')
  logger.error(err)
}

export { apps }
