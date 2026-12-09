// Device QA for www.ldtaxi.at — every page × a device matrix × DE/EN/SR/RU, in Chromium and WebKit.
// Ported from VanillaCherryCakesWeb/qa. See .claude/skills/device-qa/SKILL.md.
//
//   npm run qa                                  serves the repo on :4180 and checks everything (~2–4 min)
//   QA_URL=http://127.0.0.1:8000 npm run qa     check a server that is already running
//   QA_PAGES=home,stockerau QA_ENGINES=webkit QA_DEVICES=320,390 npm run qa   narrow a run
//
// Fails the run: axe WCAG 2.2 AA serious/critical, horizontal overflow, text clipped by its box, tap targets
// under 44 × 44 (inline links in running text exempt), broken images, console/page errors, same-origin HTTP
// errors, wrong language, and the Über-uns cut-out (loaded, inside the screen, undistorted, not covered).
// Output: qa-report/SUMMARY.md, qa-report/findings.json, qa-report/shots/<engine>/<device>-<lang>-<page>-*.jpg
const { chromium, webkit } = require('playwright')
const AxeBuilder = require('@axe-core/playwright').default
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const OUT = path.join(ROOT, 'qa-report')
const PORT = Number(process.env.QA_PORT ?? 4180)
const BASE = (process.env.QA_URL ?? `http://127.0.0.1:${PORT}`).replace(/\/$/, '')
const WORKERS = Number(process.env.QA_WORKERS ?? (process.env.CI ? 2 : 4))

const DEVICES = [
  { id: '320', w: 320, h: 640, mobile: true, webkit: true, langs: ['de', 'en', 'sr', 'ru'] },
  { id: '360', w: 360, h: 780, mobile: true },
  { id: '375-safari', w: 375, h: 553, mobile: true, webkit: true }, // iPhone SE, Safari bars visible
  { id: '390', w: 390, h: 844, mobile: true, webkit: true, langs: ['de', 'en', 'sr', 'ru'] },
  { id: '430', w: 430, h: 932, mobile: true },
  { id: '844-landscape', w: 844, h: 390, mobile: true },
  { id: '768', w: 768, h: 1024, mobile: true, webkit: true },
  { id: '1024', w: 1024, h: 768 },
  { id: '1280', w: 1280, h: 800 },
  { id: '1366-browser', w: 1366, h: 657 },
  { id: '1440', w: 1440, h: 900, webkit: true, langs: ['de', 'en'] },
  { id: '1440-browser', w: 1440, h: 760, webkit: true },
  { id: '1920', w: 1920, h: 1080 },
]
// Town pages are found on disk, so a new /taxi-<ort>/ is checked without touching this file.
const towns = fs.readdirSync(ROOT).filter((d) => d.startsWith('taxi-') && fs.existsSync(path.join(ROOT, d, 'index.html'))).sort()
const PAGES = [
  { id: 'home', path: '/', home: true },
  { id: 'impressum', path: '/impressum.html' },
  ...towns.map((d) => ({ id: d.replace(/^taxi-/, ''), path: `/${d}/` })),
]
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

// In-page checks. Passed to page.evaluate, so it must be self-contained.
function runChecks(opts) {
  const out = []
  const W = document.documentElement.clientWidth
  const H = innerHeight
  const sel = (el) => {
    const id = el.id ? `#${el.id}` : ''
    const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''
    const txt = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40)
    return `${el.tagName.toLowerCase()}${id}${cls}${txt ? ` "${txt}"` : ''}`
  }
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) return false
    const cs = getComputedStyle(el)
    if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) return false
    if (el.closest('dialog:not([open])') || el.matches('.skip-link')) return false
    return r.right >= -50
  }
  const inScroller = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const ox = getComputedStyle(p).overflowX
      if (ox === 'auto' || ox === 'scroll' || (ox === 'hidden' && p.scrollWidth > p.clientWidth + 1)) return true
    }
    return false
  }

  // 1. Horizontal overflow of the page.
  const sw = document.scrollingElement.scrollWidth
  if (sw > W + 1) {
    const culprits = [...document.querySelectorAll('body *')]
      .filter((e) => visible(e) && e.getBoundingClientRect().right > W + 1 && !inScroller(e)).slice(0, 5).map(sel)
    out.push({ rule: 'horizontal-overflow', level: 'fail', detail: `page is ${sw}px wide in a ${W}px viewport`, where: culprits.join(' | ') || '(a pseudo-element or shadow)' })
  }
  // 2. Text clipped by its own box (long town names, nowrap buttons, Cyrillic copy).
  for (const el of document.querySelectorAll('h1, h2, h3, button, a, .button, .eyebrow, .region, .availability, .stat')) {
    if (!visible(el) || inScroller(el)) continue
    const b = el.getBoundingClientRect()
    if (b.width <= 1 && b.height <= 1) continue
    if ((el.clientWidth > 0 && el.scrollWidth - el.clientWidth > 2) || b.right > W + 1) {
      out.push({ rule: 'text-clipped', level: 'fail', detail: `content ${el.scrollWidth}px in a ${el.clientWidth}px box (right edge ${Math.round(b.right)} / ${W})`, where: sel(el) })
    }
  }
  // 3. Tap targets ≥ 44 × 44 (inline links inside running text are exempt, as in WCAG 2.5.8).
  for (const el of document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, [role=button], [tabindex="0"]')) {
    if (!visible(el)) continue
    const r = el.getBoundingClientRect()
    if (r.width >= 44 && r.height >= 44) continue
    const cs = getComputedStyle(el)
    if (cs.display === 'inline' && el.parentElement && (el.parentElement.textContent ?? '').trim().length > (el.textContent ?? '').trim().length + 20) continue
    out.push({ rule: 'tap-target', level: 'fail', detail: `${Math.round(r.width)}×${Math.round(r.height)} px`, where: sel(el) })
  }
  // 4. Images: broken = fail; no width/height (layout shift) = warn.
  for (const img of document.querySelectorAll('img')) {
    if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) out.push({ rule: 'broken-image', level: 'fail', detail: img.currentSrc || img.src, where: sel(img) })
    else if (!img.getAttribute('width') || !img.getAttribute('height')) out.push({ rule: 'image-no-size', level: 'warn', detail: img.currentSrc || img.src, where: sel(img) })
  }
  // 5. Home: the Über-uns cut-out of Lazar and the Passat.
  if (opts.home) {
    const img = document.querySelector('#ueber-uns .about-car img')
    if (!img) out.push({ rule: 'about-car', level: 'fail', detail: 'cut-out image missing' })
    else {
      img.scrollIntoView({ block: 'center' })
      const r = img.getBoundingClientRect()
      if (!img.complete || img.naturalWidth === 0) out.push({ rule: 'about-car', level: 'fail', detail: 'not loaded', where: sel(img) })
      else {
        const want = img.naturalWidth / img.naturalHeight
        if (Math.abs(r.width / r.height - want) > 0.02) out.push({ rule: 'about-car', level: 'fail', detail: `distorted: ${(r.width / r.height).toFixed(3)} vs ${want.toFixed(3)}`, where: sel(img) })
      }
      if (r.left < -1 || r.right > W + 1) out.push({ rule: 'about-car', level: 'fail', detail: `sticks out of the screen (${Math.round(r.left)}–${Math.round(r.right)} of ${W})`, where: sel(img) })
      if (r.width < Math.min(260, W * 0.6)) out.push({ rule: 'about-car', level: 'fail', detail: `only ${Math.round(r.width)}px wide`, where: sel(img) })
      const pts = [[0.1, 0.6], [0.65, 0.1], [0.5, 0.5], [0.75, 0.75]].map(([fx, fy]) => [r.left + r.width * fx, r.top + r.height * fy])
      const covered = pts.filter(([x, y]) => y >= 0 && y <= H && x >= 0 && x <= W)
        .filter(([x, y]) => { const t = document.elementFromPoint(x, y); return !t || (t !== img && !img.contains(t) && !t.contains(img)) })
      if (covered.length) {
        const t = document.elementFromPoint(covered[0][0], covered[0][1])
        out.push({ rule: 'about-car', level: 'fail', detail: `covered at ${covered.length} of 4 points when centred`, where: t ? sel(t) : 'nothing' })
      }
      scrollTo(0, 0)
    }
  }
  return out
}

async function settle(page) {
  await page.waitForLoadState('load')
  // Walk the page once so lazy images load, then back to the top.
  const h = await page.evaluate(() => document.scrollingElement.scrollHeight)
  for (let y = 0; y < h; y += 600) { await page.evaluate((v) => scrollTo(0, v), y); await page.waitForTimeout(60) }
  await page.evaluate(async () => { const i = document.querySelector('.about-car img'); if (i) { i.scrollIntoView({ block: 'center' }); await i.decode().catch(() => {}) } })
  await page.evaluate(() => scrollTo(0, 0))
  await page.waitForFunction(() => [...document.images].every((i) => i.complete), null, { timeout: 15000 }).catch(() => {})
  await page.evaluate(() => document.fonts.ready)
}

async function runOne(browser, engine, d, lang, p) {
  const ctx = await browser.newContext({
    viewport: { width: d.w, height: d.h }, isMobile: engine === 'chromium' ? !!d.mobile : undefined,
    hasTouch: !!d.mobile, deviceScaleFactor: d.mobile ? 2 : 1, reducedMotion: 'reduce',
  })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  // "Failed to load resource" console lines carry no URL; network problems are judged by URL below instead.
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`) })
  page.on('response', (r) => { if (r.status() >= 400 && r.url().startsWith(BASE)) errors.push(`HTTP ${r.status()} ${r.url()}`) })
  page.on('requestfailed', (r) => { if (r.url().startsWith(BASE)) errors.push(`request failed ${r.url()} (${r.failure()?.errorText})`) })
  // The site starts in German; other languages come from the footer switch, stored under ldtaxi.language.
  await page.addInitScript((l) => { try { if (l === 'de') localStorage.removeItem('ldtaxi.language'); else localStorage.setItem('ldtaxi.language', l) } catch {} }, lang)
  const findings = []
  try {
    await page.goto(BASE + p.path, { waitUntil: 'load', timeout: 45000 })
    await settle(page)
    const htmlLang = await page.evaluate(() => document.documentElement.lang)
    if (!htmlLang.startsWith(lang)) findings.push({ rule: 'language', level: 'fail', detail: `asked for ${lang}, page says lang="${htmlLang}"` })
    findings.push(...await page.evaluate(runChecks, { home: !!p.home }))
    const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze()
    for (const v of axe.violations) {
      const level = v.impact === 'serious' || v.impact === 'critical' ? 'fail' : 'warn'
      findings.push({ rule: `axe:${v.id}`, level, detail: `${v.impact}: ${v.help} (${v.nodes.length}×)`, where: v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ') })
    }
    for (const e of errors) findings.push({ rule: 'runtime-error', level: 'fail', detail: e })
    const shots = path.join(OUT, 'shots', engine)
    fs.mkdirSync(shots, { recursive: true })
    const tag = `${d.id}-${lang}-${p.id}`
    if (p.home) {
      const sec = page.locator('#ueber-uns')
      await sec.scrollIntoViewIfNeeded()
      await page.waitForTimeout(150)
      await sec.screenshot({ path: path.join(shots, `${tag}-about.jpg`), type: 'jpeg', quality: 80 })
    }
    if (['320', '390', '1440'].includes(d.id) && lang === 'de') await page.screenshot({ path: path.join(shots, `${tag}-full.jpg`), type: 'jpeg', quality: 70, fullPage: true })
  } catch (e) {
    findings.push({ rule: 'run-error', level: 'fail', detail: String(e.message ?? e).split('\n')[0] })
  }
  await ctx.close()
  return { engine, device: d.id, lang, page: p.id, findings }
}

async function startServer() {
  if (process.env.QA_URL) return null
  const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' })
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(BASE + '/')).ok) return server } catch {}
    await new Promise((r) => setTimeout(r, 200))
  }
  server.kill()
  throw new Error(`static server did not start on ${BASE} (port ${PORT} busy? set QA_PORT)`)
}

;(async () => {
  const onlyP = process.env.QA_PAGES?.split(','), onlyE = process.env.QA_ENGINES?.split(','), onlyD = process.env.QA_DEVICES?.split(',')
  const jobs = []
  for (const engine of ['chromium', 'webkit']) for (const d of DEVICES) {
    if (engine === 'webkit' && !d.webkit) continue
    if ((onlyE && !onlyE.includes(engine)) || (onlyD && !onlyD.includes(d.id))) continue
    for (const lang of d.langs ?? ['de']) {
      if (engine === 'webkit' && !['de', 'en'].includes(lang)) continue
      for (const p of PAGES) if (!onlyP || onlyP.includes(p.id)) jobs.push({ engine, d, lang, p })
    }
  }
  fs.rmSync(OUT, { recursive: true, force: true })
  fs.mkdirSync(OUT, { recursive: true })
  const server = await startServer()
  const engines = [...new Set(jobs.map((j) => j.engine))]
  const browsers = {}
  for (const e of engines) browsers[e] = await (e === 'chromium' ? chromium : webkit).launch()
  const results = []
  let next = 0
  const worker = async () => {
    while (next < jobs.length) {
      const j = jobs[next++]
      let r = await runOne(browsers[j.engine], j.engine, j.d, j.lang, j.p)
      // A timeout under load is not a page fault: retry once before reporting it.
      if (r.findings.some((f) => f.rule === 'run-error')) r = await runOne(browsers[j.engine], j.engine, j.d, j.lang, j.p)
      results.push(r)
      if (results.length % 25 === 0) console.log(`  ${results.length}/${jobs.length} runs`)
    }
  }
  try {
    await Promise.all(Array.from({ length: WORKERS }, worker))
  } finally {
    for (const b of Object.values(browsers)) await b.close()
    server?.kill()
  }

  fs.writeFileSync(path.join(OUT, 'findings.json'), JSON.stringify(results, null, 1))
  const groups = new Map()
  for (const r of results) for (const f of r.findings) {
    const detail = f.rule === 'tap-target' ? 'under 44 × 44' : f.rule.startsWith('axe') ? f.detail.replace(/\s*\(\d+×\)$/, '') : f.detail
    const k = `${f.level} | ${f.rule} | ${f.where ?? ''} | ${detail}`
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(`${r.engine}/${r.device}/${r.lang}/${r.page}`)
  }
  const fails = [...groups].filter(([k]) => k.startsWith('fail'))
  const warns = [...groups].filter(([k]) => k.startsWith('warn'))
  const failedRuns = results.filter((r) => r.findings.some((f) => f.level === 'fail')).length
  const count = (e) => jobs.filter((j) => j.engine === e).length
  const lines = [
    '# LD Taxi device QA', '',
    `${results.length} page runs (${count('chromium')} Chromium, ${count('webkit')} WebKit) against ${BASE}`,
    `Pages: ${PAGES.filter((p) => !onlyP || onlyP.includes(p.id)).map((p) => p.id).join(', ')}`, '',
    `**${failedRuns === 0 ? 'PASS' : 'FAIL'}**: ${failedRuns} runs with a fail`, '',
    `## Fails (${fails.length} distinct)`,
    ...fails.map(([k, w]) => `- ${k}\n  - ${w.length} runs: ${w.slice(0, 6).join(', ')}${w.length > 6 ? ', …' : ''}`),
    '', `## Warnings (${warns.length} distinct)`,
    ...warns.map(([k, w]) => `- ${k} (${w.length} runs)`),
  ]
  fs.writeFileSync(path.join(OUT, 'SUMMARY.md'), lines.join('\n') + '\n')
  console.log(lines.join('\n'))
  process.exitCode = failedRuns ? 1 : 0
})().catch((e) => { console.error(e); process.exitCode = 1 })
