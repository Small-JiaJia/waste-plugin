import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { legacyRoot } from './paths.js'

export function evalGlobals(file, expression) {
  const code = fs.readFileSync(file, 'utf8')
  const ctx = { _computer_: { SpiralAbyssGenerationConfig: [] } }
  vm.createContext(ctx)
  vm.runInContext(`${code}\nglobalThis.__out = ${expression};`, ctx, { timeout: 10000 })
  return ctx.__out
}

export function loadVendorData(file, expression) {
  return evalGlobals(path.join(legacyRoot, 'gi/CH', file), expression)
}

export function loadVendorComputer() {
  return evalGlobals(path.join(legacyRoot, 'javascripts/monsterJson.js'), '_computer_')
}

export function writeVars(file, headerComment, vars, prelude = '') {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  let out = `// ${headerComment}\n${prelude}`
  for (const [name, value] of Object.entries(vars)) {
    out += `var ${name} = ${JSON.stringify(value)};\n`
  }
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, out)
  fs.renameSync(tmp, file)
}

export function oldHtml(text = '') {
  return String(text)
    .replace(/<b class='text-\(--alioth-highlight-color\)'>/g, '<b>')
    .replace(/<b class="text-\(--alioth-highlight-color\)">/g, '<b>')
    .replace(/<color style='color:var\(--alioth-highlight-color\)'>/g, "<color style='color:#0000FF'>")
    .replace(/<color style="color:var\(--alioth-highlight-color\)">/g, '<color style="color:#0000FF">')
}

export function oldBossHtml(text = '') {
  return String(text)
    .replace(/<color style='color:var\(--alioth-highlight-color\)'>/g, "<color style='color:#FFD780;'>")
    .replace(/<color style="color:var\(--alioth-highlight-color\)">/g, '<color style="color:#FFD780;">')
    .replace(/<color style='color:var\(--alioth-highlight-color\)'>/g, "<color style='color:#FFD780;'>")
}
