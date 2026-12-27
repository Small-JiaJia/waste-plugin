import { runEndgameSync, isEndgameSyncRunning } from './sync.js'

let started = false
let timer = null

export function startEndgameAutoSync({ delay = 15000 } = {}) {
  if (started) return
  started = true
  timer = setTimeout(() => {
    timer = null
    runEndgameSync({
      log: (...args) => (globalThis.logger?.mark ? globalThis.logger.mark(args.join(' ')) : console.log(...args)),
    }).catch(() => {})
  }, delay)
  timer.unref?.()
  process.once('exit', () => {
    if (timer) clearTimeout(timer)
  })
}

export { isEndgameSyncRunning }
