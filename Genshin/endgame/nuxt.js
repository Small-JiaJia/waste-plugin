export function decodeNuxt(html) {
  const m = String(html).match(
    /<script type="application\/json" data-nuxt-data="nuxt-app" data-ssr="true" id="__NUXT_DATA__">([\s\S]*?)<\/script>/,
  )
  if (!m) throw new Error('未找到 __NUXT_DATA__')
  const arr = JSON.parse(m[1])
  const cache = new Map()
  const special = new Map([
    ['Reactive', 1], ['ShallowReactive', 2], ['Ref', 3], ['ShallowRef', 4],
    ['EmptyRef', 5], ['EmptyShallowRef', 6], ['Object', 13],
  ])
  function decode(i) {
    if (i < 0) return undefined
    if (cache.has(i)) return cache.get(i)
    const v = arr[i]
    if (typeof v !== 'object' || v === null) return v
    if (Array.isArray(v)) {
      if (typeof v[0] === 'string' && special.has(v[0])) {
        const tag = v[0]
        if (['Reactive', 'ShallowReactive', 'Ref', 'ShallowRef', 'Object'].includes(tag)) return decode(v[1])
        if (tag.startsWith('Empty')) return undefined
        return v
      }
      const out = []
      cache.set(i, out)
      for (const x of v) out.push(decode(x))
      return out
    }
    const out = {}
    cache.set(i, out)
    for (const [k, x] of Object.entries(v)) out[k] = decode(x)
    return out
  }
  return decode(1)
}
