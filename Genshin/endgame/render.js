import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createRequire } from 'node:module'
import { assetsRoot, generatedRoot, legacyRoot, yunzaiRoot } from './paths.js'

const require = createRequire(path.join(yunzaiRoot, 'package.json'))
const standalonePuppeteer = require('puppeteer')
const CHROME = process.env.ENDGAME_CHROME || 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2',
}

let server = null
let port = 0
let active = { mode: 'abyss', phase: '7.2A', isNew: true, headerVersion: '7.2' }
let browser = null

function fileFor(rel) {
  const clean = decodeURIComponent(rel).replace(/^\/+/, '')
  const a = path.resolve(assetsRoot, clean)
  if (a.startsWith(assetsRoot) && fs.existsSync(a) && fs.statSync(a).isFile()) return a
  const l = path.resolve(legacyRoot, clean)
  if (l.startsWith(legacyRoot) && fs.existsSync(l) && fs.statSync(l).isFile()) return l
  return null
}

function sendFile(res, file) {
  res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' })
  fs.createReadStream(file).pipe(res)
}

function renderHtml(mode, phase) {
  if (mode === 'abyss') {
    const html = fs.readFileSync(path.join(legacyRoot, 'gi/abyss/index.html'), 'utf8')
    return html.replace(/id="_H_" value="[^"]*"/, `id="_H_" value="${phase}"`)
  }
  if (mode === 'theater') {
    const html = fs.readFileSync(path.join(legacyRoot, 'gi/maze/index.html'), 'utf8')
    return html.replace(/id="AVID" value="[^"]*"/, `id="AVID" value="${phase}"`)
  }
  const html = fs.readFileSync(path.join(legacyRoot, 'gi/3boss/index.html'), 'utf8')
  return html.replace(/<input type="hidden" id="AVID"[^>]*>/, `<input type="hidden" id="AVID" value="${phase}">`)
}

async function ensureServer() {
  if (server) return
  server = http.createServer((req, res) => {
    try {
      const u = new URL(req.url, 'http://127.0.0.1')
      if (u.pathname === '/render') {
        const html = renderHtml(u.searchParams.get('mode') || active.mode, u.searchParams.get('phase') || active.phase)
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(html)
        return
      }
      if (u.pathname === '/javascripts/ver.js') {
        const src = fs.readFileSync(path.join(legacyRoot, 'javascripts/ver.js'), 'utf8')
        const out = src.replace(/VER_GI\s*=\s*"[^"]*"/, `VER_GI = "${active.headerVersion}"`)
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' }).end(out)
        return
      }
      const ch = u.pathname.match(/^\/gi\/CH\/(database|database_extra|maze|bosschallenge)\.js$/)
      if (ch) {
        const file = ch[1]
        const fileName = file === 'bosschallenge' ? 'bosschallenge.js' : file === 'maze' ? 'maze.js' : `${file}.js`
        const generated = path.join(generatedRoot, active.mode, fileName)
        return sendFile(res, fs.existsSync(generated) ? generated : path.join(legacyRoot, 'gi/CH', fileName))
      }
      const file = fileFor(u.pathname)
      if (file) return sendFile(res, file)
      res.writeHead(404, { 'content-type': 'text/plain' }).end(`404 ${u.pathname}`)
    } catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain' }).end(String(err))
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port
}

async function saveAsset(pathname, buffer) {
  const clean = decodeURIComponent(pathname).replace(/^\/+/, '')
  const file = path.resolve(assetsRoot, clean)
  if (!file.startsWith(assetsRoot)) return false
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, buffer)
  fs.renameSync(tmp, file)
  return true
}

async function tryDownload(url) {
  try {
    const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20000) })
    if (!res.ok) return false
    const buf = Buffer.from(await res.arrayBuffer())
    if (!buf.length) return false
    return buf
  } catch { return false }
}

const LEGACY_ICON_ALIASES = {
  'homdgcat-res/monster/csc.png': 'UI_MonsterIcon_Shaman_Ice_01',
  'homdgcat-res/monster/esc.png': 'UI_MonsterIcon_Shaman_Electric_01',
}

export async function ensureAsset(pathname) {
  if (fileFor(pathname)) return true
  const clean = pathname.replace(/^\/+/, '')
  const ext = path.extname(clean).toLowerCase()
  if (!['.png', '.jpg', '.jpeg', '.webp', '.ico', '.gif', '.woff', '.ttf'].includes(ext)) return false
  const urls = []
  const base = path.basename(clean)
  if (clean.startsWith('homdgcat-res/monster/')) {
    if (LEGACY_ICON_ALIASES[clean]) {
      urls.push(`https://transform.alioth.wiki/i/gi/MonsterIcon/${LEGACY_ICON_ALIASES[clean]}.png?w=256&f=auto`)
    }
    urls.push(`https://transform.alioth.wiki/i/gi/MonsterIcon/${base}?w=256&f=auto`)
  } else if (clean.startsWith('homdgcat-res/Avatar/')) {
    urls.push(`https://transform.alioth.wiki/i/gi/AvatarIcon/${base}?w=256&f=auto`)
  } else if (clean.startsWith('images/LeyLineChallenge/')) {
    urls.push(`https://transform.alioth.wiki/i/gi/LeyLineChallenge/${base}?w=640&f=auto`)
  } else if (clean.startsWith('homdgcat-res/UI/') && /^\d+\.png$/i.test(base)) {
    urls.push(`https://img.alioth.wiki/gi/Sprite/${base}`)
  }
  urls.push(`https://cdn.jsdelivr.net/gh/Quaternijkon/HomDGCat@main/${clean}`)
  urls.push(`https://cdn.jsdelivr.net/gh/izhengnan/Genshin-W@master/${clean}`)
  for (const u of urls) {
    const buf = await tryDownload(u)
    if (buf) {
      await saveAsset(pathname, buf)
      return true
    }
  }
  return false
}

async function getBrowser() {
  if (browser?.connected) return browser
  browser = null
  if (!process.env.ENDGAME_STANDALONE && globalThis.logger) {
    try {
      const mod = await import('../../../../lib/puppeteer/puppeteer.js')
      let b = await mod.default.browserInit()
      if (b && !b.connected) b = await mod.default.restart(true)
      if (b?.connected) { browser = b; return browser }
    } catch (err) {
      globalThis.logger?.warn?.(`[waste-plugin][endgame] 复用 Yunzai 渲染器失败，降级独立浏览器：${err.message}`)
    }
  }
  browser = await standalonePuppeteer.launch({
    headless: true,
    executablePath: CHROME,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  })
  return browser
}

export async function renderPhase({ mode, phaseName, selector, isNew, headerVersion, outputPath }) {
  await ensureServer()
  active = { mode, phase: selector, isNew, headerVersion }
  for (let attempt = 0; attempt < 4; attempt++) {
    let page
    let b = null
    try {
      b = await getBrowser()
      page = await b.newPage()
    } catch (err) {
      browser = null
      await new Promise(r => setTimeout(r, 400))
      if (attempt === 3) throw err
      continue
    }
    const failed = new Set()
    const pageErrors = []
    const consoleLogs = []
    page.on('pageerror', err => pageErrors.push(err.message))
    if (process.env.ENDGAME_DEBUG) {
      page.on('error', err => console.log(`[endgame debug] PAGE CRASH ${mode} ${phaseName}: ${err.message}`))
      page.on('close', () => console.log(`[endgame debug] PAGE CLOSED ${mode} ${phaseName}`))
    }
    page.on('console', msg => {
      if (msg.type() === 'error') pageErrors.push(msg.text())
      if (process.env.ENDGAME_DEBUG) consoleLogs.push(`${msg.type()}: ${msg.text()}`)
    })
    page.on('response', r => {
      if (r.status() >= 400) {
        try {
          const u = new URL(r.url())
          if (u.hostname === '127.0.0.1') failed.add(u.pathname)
        } catch {}
      }
    })
    try {
      await page.setViewport({ width: 1706, height: 1600, deviceScaleFactor: 1.5 })
      await page.goto(`http://127.0.0.1:${port}/render?mode=${mode}&phase=${encodeURIComponent(selector)}&new=${isNew ? 1 : 0}`, {
        waitUntil: 'networkidle0', timeout: 120000,
      })
      await page.evaluate(async () => {
        await document.fonts.ready
        await Promise.all([...document.images].map(img => img.complete ? null : new Promise(r => {
          img.addEventListener('load', r, { once: true })
          img.addEventListener('error', r, { once: true })
        })))
      })
      await new Promise(r => setTimeout(r, 1200))
      if (process.env.ENDGAME_DEBUG) {
        const dbg = await page.evaluate(() => ({
          height: Math.max(document.querySelector('.scroller')?.scrollHeight || 0, document.body.scrollHeight, document.documentElement.scrollHeight),
          textLen: document.body.innerText.length,
          text: document.body.innerText.slice(0, 3000),
          cards: [...document.querySelectorAll('.blessing_card_area')].map(el => ({ children: el.children.length, display: getComputedStyle(el).display, htmlLen: el.innerHTML.length, kids: [...el.children].map(c => ({ display: getComputedStyle(c).display, cls: c.className, style: c.getAttribute('style'), textLen: c.innerText.length, h: c.getBoundingClientRect().height })) })),
          overallChambers: (typeof _overall !== 'undefined' && typeof phase_i !== 'undefined' && _overall[phase_i]) ? { len: _overall[phase_i].Chambers?.length, first: _overall[phase_i].Chambers?.[0]?.length } : null,
        }))
        console.log(`[endgame debug] ${mode} ${phaseName} height=${dbg.height} textLen=${dbg.textLen} cards=${JSON.stringify(dbg.cards)} overallChambers=${JSON.stringify(dbg.overallChambers)} errors=${JSON.stringify(pageErrors)} logs=${JSON.stringify(consoleLogs.slice(-10))} text=${JSON.stringify(dbg.text)}`)
      }
      const pending = [...failed].filter(p => /\.(png|jpe?g|webp|ico|gif|woff2?|ttf)$/i.test(p))
      if (pending.length) {
        let got = 0
        for (const p of pending) if (await ensureAsset(p)) got++
        if (process.env.ENDGAME_DEBUG) console.log(`[endgame debug] pending assets ${JSON.stringify(pending)} downloaded=${got}`)
        if (got > 0) {
          await page.close()
          continue
        }
      }
      await page.addStyleTag({ content: 'body.bg{background-size:1706px auto !important;background-position:50% -19.33px !important;} ::-webkit-scrollbar{display:none !important;width:0 !important;height:0 !important;} *{scrollbar-width:none !important;}' + (mode === 'theater' ? ' .card_toggle{display:block !important;}' : '') })
      await new Promise(r => setTimeout(r, 300))
      const height = await page.evaluate(() => Math.max(document.querySelector('.scroller')?.scrollHeight || 0, document.body.scrollHeight, document.documentElement.scrollHeight))
      await page.setViewport({ width: 1706, height: Math.max(height, 800), deviceScaleFactor: 1.5 })
      await new Promise(r => setTimeout(r, 500))
      const buf = await page.screenshot({ type: 'png', fullPage: true })
      await page.close()
      fs.mkdirSync(path.dirname(outputPath), { recursive: true })
      const tmp = `${outputPath}.${process.pid}.tmp`
      fs.writeFileSync(tmp, buf)
      fs.renameSync(tmp, outputPath)
      return { outputPath, bytes: buf.length }
    } catch (err) {
      await page?.close().catch(() => {})
      if (!b?.connected) browser = null
      if (process.env.ENDGAME_DEBUG) console.error(`[endgame debug] render retry ${mode} ${phaseName}: ${err.message}`)
      await new Promise(r => setTimeout(r, 400))
      if (attempt === 3) throw err
    }
  }
  throw new Error(`render failed: ${mode} ${phaseName}`)
}
