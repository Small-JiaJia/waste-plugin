// 期次 → 成品文件名。旧期次按玉衡杯最后版本数据里的名称；4.7 之后的深渊/剧诗按周期映射。
export const abyssNewNames = {
  51: '6.4', 52: '6.5A', 53: '6.5B', 54: '6.6', 55: '6.7',
  56: '7.0A', 57: '7.0B', 58: '7.1', 59: '7.2A', 60: '7.2B',
}

export const theaterNewNames = {
  21: '6.4A', 22: '6.4B', 23: '6.5', 24: '6.6A', 25: '6.6B',
  26: '6.7', 27: '7.0', 28: '7.1A', 29: '7.1B', 30: '7.2',
}

export const stygianNewNames = {
  7: '6.4', 8: '6.5', 9: '6.6', 10: '6.7', 11: '7.0', 12: '7.1', 13: '7.2', 14: '7.3',
}

export function aliasesForLegacyAbyssName(name) {
  const m = String(name).match(/^(\d+\.\d+)-(\d+\.\d+)$/)
  return m ? [m[1], m[2]] : [String(name)]
}

export function headerVersionFromOutput(output) {
  return String(output).replace(/[AB]$/, '')
}
