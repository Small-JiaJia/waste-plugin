import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

// Stage every pool before replacing any file. Each rename is atomic, not the whole batch.
export function writeRecordPools (dir, pools) {
  fs.mkdirSync(dir, { recursive: true })
  const pending = []
  try {
    for (const [type, records] of Object.entries(pools)) {
      if (!/^\d+$/.test(type) || !Array.isArray(records)) throw new TypeError('Invalid record pool')
      const file = path.join(dir, `${type}.json`)
      const tmp = `${file}.${randomUUID()}.tmp`
      pending.push({ file, tmp })
      fs.writeFileSync(tmp, JSON.stringify(records, null, '\t'), { flag: 'wx' })
    }
    for (const { file, tmp } of pending) fs.renameSync(tmp, file)
  } finally {
    for (const { tmp } of pending) fs.rmSync(tmp, { force: true })
  }
}
