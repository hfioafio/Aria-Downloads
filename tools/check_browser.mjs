// Isolated public-site checks. Node 22 and the runner's Chrome; no dependencies or user profile.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { readFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, extname, sep } from 'node:path'
import { EVENTS, parisDay, summarize } from '../docs/stats-data.mjs'

const root = resolve(import.meta.dirname, '..')
const output = resolve(root, 'work/browser-check')
await mkdir(output, { recursive: true })
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.mjs': 'text/javascript; charset=utf-8' }
const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
    const path = resolve(root, '.' + (pathname.endsWith('/') ? pathname + 'index.html' : pathname))
    if (!path.startsWith(root + sep)) throw Error('Invalid path')
    response.setHeader('Content-Type', types[extname(path)] || 'application/octet-stream')
    response.end(await readFile(path))
  } catch { response.writeHead(404).end() }
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${server.address().port}`
const profile = await mkdtemp(resolve(tmpdir(), 'aria-site-browser-'))
const chrome = spawn(process.env.CHROME_BIN || 'google-chrome', [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--disable-background-networking',
  '--mute-audio', '--no-first-run', '--no-default-browser-check',
  `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'
], { stdio: ['ignore', 'ignore', 'pipe'] })
let socket
const report = { cases: [], errors: [], externalRequests: [] }
try {
  const endpoint = await new Promise((done, reject) => {
    let startup = ''
    const timeout = setTimeout(() => reject(Error(`Chrome startup timeout: ${startup.slice(-3000)}`)), 60000)
    chrome.once('error', reject)
    chrome.once('exit', (code, signal) => { clearTimeout(timeout); reject(Error(`Chrome exited (${code}/${signal}): ${startup.slice(-3000)}`)) })
    chrome.stderr.on('data', chunk => {
      startup = (startup + String(chunk)).slice(-12000)
      const match = startup.match(/DevTools listening on (ws:\/\/\S+)/)
      if (match) { clearTimeout(timeout); done(match[1]) }
    })
  })
  socket = new WebSocket(endpoint)
  await new Promise((done, reject) => { socket.onopen = done; socket.onerror = reject })
  let id = 0
  const pending = new Map()
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (message.id) {
      const entry = pending.get(message.id)
      if (!entry) return
      clearTimeout(entry.timeout); pending.delete(message.id)
      message.error ? entry.reject(Error(message.error.message)) : entry.done(message.result)
    }
    if (message.method === 'Runtime.exceptionThrown') report.errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text)
    if (message.method === 'Network.requestWillBeSent') {
      const url = message.params.request.url
      if (/^https?:/.test(url) && !url.startsWith(base)) report.externalRequests.push(url)
    }
  }
  const send = (method, params = {}, sessionId) => new Promise((done, reject) => {
    const key = ++id
    const timeout = setTimeout(() => { pending.delete(key); reject(Error(`Timeout: ${method}`)) }, 20000)
    pending.set(key, { done, reject, timeout })
    socket.send(JSON.stringify({ id: key, method, params, ...(sessionId ? { sessionId } : {}) }))
  })
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
  const call = (method, params) => send(method, params, sessionId)
  await call('Page.enable'); await call('Runtime.enable'); await call('Network.enable')
  // Never request an installer, even if the download-click interception were to fail.
  await call('Network.setBlockedURLs', { urls: ['*://github.com/*', '*://www.youtube.com/*'] })
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw Error(result.exceptionDetails.text)
    return result.result.value
  }
  const wait = async expression => {
    for (let retry = 0; retry < 60; retry++) {
      if (await evaluate(expression)) return
      await new Promise(done => setTimeout(done, 100))
    }
    throw Error(`Condition not met: ${expression}`)
  }
  const click = async selector => {
    const point = await evaluate(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({behavior:'instant',block:'center'}); const r=el.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`)
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 })
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 })
  }
  const capture = async name => {
    const { data } = await call('Page.captureScreenshot', { format: 'jpeg', quality: 84 })
    await writeFile(resolve(output, name + '.jpg'), Buffer.from(data, 'base64'))
  }
  for (const lang of ['fr', 'en']) for (const width of [390, 1440]) for (const theme of ['light', 'dark']) {
    const name = `${lang}-${width}-${theme}`
    await call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
    await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }] })
    const page = lang === 'fr' ? 'index.html' : 'en.html'
    await call('Page.navigate', { url: `${base}/docs/${page}?check=${name}` })
    await wait(`document.readyState==='complete' && !!document.querySelector('.hero-offer')`)
    await evaluate(`localStorage.removeItem('aria-site-theme');document.querySelector('[data-theme-choice="auto"]').click()`)
    assert.equal(await evaluate(`document.documentElement.dataset.theme`), theme)
    assert.ok(await evaluate(`document.documentElement.scrollWidth<=innerWidth+1`), `${name}: horizontal overflow`)
    assert.match(await evaluate(`document.querySelector('.hero-offer').innerText`), lang === 'fr' ? /2\s*000/ : /2,000/)
    await capture(name + '-home')
    await click('label[for="case-note"]')
    assert.ok(await evaluate(`document.querySelector('#case-note').checked && document.querySelector('#sample-note').checkVisibility()`))
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 })
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 })
    assert.ok(await evaluate(`document.querySelector('#case-shortcut').checked && document.querySelector('#sample-shortcut').checkVisibility() && !document.querySelector('#sample-note').checkVisibility()`))
    assert.equal(await evaluate(`document.querySelector('#sample-shortcut .sample-result p').innerText`), lang === 'fr' ? 'Merci pour votre retour.\nÀ bientôt,' : 'Thank you for getting back to me.\nBest wishes,')
    await click('.hero-actions .button-primary')
    await wait(`location.hash===${JSON.stringify(lang === 'fr' ? '#telecharger' : '#download')}`)
    await click('.download-help summary')
    assert.equal(await evaluate(`document.querySelector('.download-help').open`), true)
    await capture(name + '-choose-mac')
    const links = await evaluate(`Array.from(document.querySelectorAll('a[data-download]'),a=>a.href)`)
    assert.equal(links.length, 2)
    assert.ok(links.some(url => url.endsWith('-Apple-Silicon.dmg')) && links.some(url => url.endsWith('-Intel.dmg')))
    // Suppress only the network navigation; the site's real installation helper must still open.
    await evaluate(`document.addEventListener('click',event=>{if(event.target.closest('a[data-download]'))event.preventDefault()},true)`)
    await evaluate(`document.querySelector('a[data-download="arm64"]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }))`)
    await new Promise(done => setTimeout(done, 200))
    assert.ok(await evaluate("!document.getElementById('install-dialog').open"), 'Command-click keeps the page unobstructed')
    for (const [architecture, model] of [['arm64', 'Apple Silicon'], ['x64', 'Intel']]) {
      await click(`a[data-download="${architecture}"]`)
      await wait(`document.getElementById('install-dialog').open`)
      assert.equal(await evaluate("document.querySelector('[data-installer-model]')?.textContent"), model)
      const checksum = await evaluate("document.querySelector('[data-installer-checksum]')?.href")
      const installer = await evaluate(`document.querySelector('a[data-download="${architecture}"]').href`)
      assert.equal(checksum, installer + '.sha256')
      assert.equal(await evaluate("document.querySelector('.install-dialog-resources a:last-child').getAttribute('href')"),
        lang === 'fr' ? 'installer-aria-mac.html' : 'install-aria-mac.html')
      assert.ok(await evaluate("document.getElementById('install-dialog').getBoundingClientRect().width <= innerWidth"))
      if (width === 390 || (lang === 'en' && theme === 'light')) await capture(name + '-install-' + architecture)
      await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await wait(`!document.getElementById('install-dialog').open`)
    }
    await click(lang === 'fr' ? '[data-theme-choice="dark"]' : '[data-theme-choice="light"]')
    assert.equal(await evaluate(`document.documentElement.dataset.theme`), lang === 'fr' ? 'dark' : 'light')
    report.cases.push({ name, links, overflow: false, dialog: 'opened and closed with Escape', theme: 'system and manual verified' })
  }
  for (const [width, platform, architecture, expected] of [[320, 'macOS', 'arm', 'arm64'], [850, 'macOS', 'x86', 'x64'], [851, 'macOS', '', null], [1024, 'Windows', 'x86', null]]) {
    await call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
    const { identifier } = await call('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(navigator,'userAgentData',{value:{getHighEntropyValues:async()=>(${JSON.stringify({platform, architecture})})}})` })
    await call('Page.navigate', { url: `${base}/docs/index.html?width=${width}` })
    await wait("document.readyState==='complete' && document.querySelector('.hero-offer')")
    const selection = await evaluate(`Array.from(document.querySelectorAll('.download-badge:not([hidden])'),badge=>badge.closest('article').dataset.downloadCard)`)
    assert.deepEqual(selection, expected ? [expected] : [])
    assert.ok(await evaluate(`document.documentElement.scrollWidth <= innerWidth+1 && document.querySelector('.nav .button').checkVisibility()`), `Layout or download button at ${width}px`)
    await call('Page.removeScriptToEvaluateOnNewDocument', { identifier })
    report.cases.push({ width, platform, architecture, recommendedInstaller: expected })
  }
  for (const [width, theme] of [[390, 'dark'], [1440, 'light']]) {
    for (const [lang, referrer, article, otherArticle, downloadHash] of [
      ['fr', 'alternative-macwhisper.html', 'alternative-voiceink.html', 'voiceink-alternative.html', '#telecharger'],
      ['en', 'macwhisper-alternative.html', 'voiceink-alternative.html', 'alternative-voiceink.html', '#download'],
    ]) {
      const name = `${lang}-${width}-voiceink`
      await call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
      await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }] })
      await call('Page.navigate', { url: `${base}/docs/${referrer}` })
      await wait(`document.readyState === 'complete' && !!document.querySelector('.related')`)
      await evaluate("localStorage.removeItem('aria-site-theme')")
      await click(`.related a[href="${article}"]`)
      await wait(`document.readyState === 'complete' && location.pathname.endsWith('/${article}')`)
      assert.equal(await evaluate('document.documentElement.lang'), lang)
      assert.equal(await evaluate('document.documentElement.dataset.theme'), theme)
      assert.match(await evaluate("document.querySelector('h1').innerText"), /VoiceInk/)
      assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), `${name}: horizontal overflow`)
      await capture(name)
      await click('details summary')
      assert.ok(await evaluate("document.querySelector('details').open"), `${name}: FAQ opens`)
      await click(`.nav a[href="${otherArticle}"]`)
      await wait(`document.readyState === 'complete' && location.pathname.endsWith('/${otherArticle}')`)
      await click(`.nav a[href="${article}"]`)
      await wait(`document.readyState === 'complete' && location.pathname.endsWith('/${article}')`)
      await click('.cta .button')
      await wait(`document.readyState === 'complete' && location.hash === '${downloadHash}' && !!document.querySelector('${downloadHash}')`)
      report.cases.push({ name, theme, overflow: false, faq: 'opened', navigation: 'comparison, language, download' })
    }
  }
  assert.deepEqual(report.errors, [], 'JavaScript errors')
  assert.deepEqual(report.externalRequests, [], 'Unexpected external requests')
  for (const lang of ['fr', 'en']) {
    const article = lang === 'fr' ? 'installer-aria-mac.html' : 'install-aria-mac.html'
    await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 900, deviceScaleFactor: 1, mobile: false })
    await call('Page.navigate', { url: `${base}/docs/${article}` })
    await wait(`document.readyState==='complete' && !!document.querySelector('.site-guide')`)
    await click('.site-guide summary')
    const guide = await evaluate(`(() => {const v=document.querySelector('.site-guide video');return {open:document.querySelector('.site-guide').open,paused:v.paused,preload:v.preload,width:v.getBoundingClientRect().width,caption:v.querySelector('track').srclang,overflow:document.documentElement.scrollWidth>innerWidth+1}})()`)
    assert.ok(guide.open && guide.paused && guide.preload === 'none' && guide.width <= 390 && !guide.overflow)
    assert.equal(guide.caption, lang)
    await capture(`${lang}-390-install-guide`)
    report.cases.push({ name: `${lang}-390-install-guide`, ...guide })
  }
  const now = new Date()
  const prior = new Date(now.getTime() - 86400000)
  const asset = (name, download_count) => ({ name, download_count })
  const published = { tag_name: 'v3.0.0', published_at: '2026-01-01', assets: [
    asset('Aria-Installer-3.0.0-Apple-Silicon.dmg', 8), asset('Aria-Installer-3.0.0-Intel.dmg', 3),
    asset('Aria-3.0.0-Intel.dmg', 15), asset('Aria-3.0.0-Intel.dmg.sha256', 900)
  ] }
  const signals = { tag_name: 'adoption-counter', assets: [
    asset('install.txt', 183), asset('owner-update.txt', 100), asset('owner-download.txt', 90),
    asset('external-install.txt', 11), asset('first-use.txt', 7), asset('external-week.txt', 12),
    asset('external-day.txt', 17), asset('active-5.txt', 3), asset('active-25.txt', 2)
  ] }
  const preview = { tag_name: 'v2.9.9-beta', prerelease: true, assets: [asset('Aria-2.9.9-beta-Apple-Silicon.dmg', 7)] }
  const historical = { tag_name: 'v2.9.8', assets: [asset('Aria-2.9.8-Apple-Silicon.dmg', 2)] }
  const draft = { ...published, tag_name: 'v3.0.1', draft: true }
  const pageOne = [published, draft, ...Array.from({ length: 98 }, (_, i) => ({ tag_name: `notes-${i}`, assets: [] }))]
  const latest = summarize([published, signals, preview, historical], now)
  const previous = { ...latest, at: prior.toISOString(), day: parisDay(prior),
    signals: { ...latest.signals, 'external-install': 9, 'external-day': 14, 'first-use': 6 } }
  const legacy = { tag_name: 'v2.62.2', assets: [asset('Aria-Installer-2.62.2-Intel.dmg', 3)] }
  const legacySignals = { ...signals, assets: signals.assets.map(a =>
    EVENTS.includes(a.name.replace(/\.txt$/, '')) ? { ...a, download_count: 0 } : a) }
  const legacyPrevious = summarize([legacy, legacySignals], prior)
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const request = fetch;
    const uncovered = new URL(location.href).searchParams.get('check') === 'uncovered';
    window.statsRequestCount = 0;
    window.fetch = async (...args) => {
      const address = new URL(args[0], location.href);
      if (address.hostname === 'api.github.com') {
        window.statsRequestCount++;
        if (window.statsFail) return new Response(null, {status: 429});
        if (uncovered) return Response.json(${JSON.stringify([legacy, legacySignals])});
        return Response.json(address.searchParams.get('page') === '1' ? ${JSON.stringify(pageOne)} : ${JSON.stringify([signals, preview, historical])});
      }
      if (address.pathname.endsWith('/history.json')) return Response.json({snapshots:[uncovered ? ${JSON.stringify(legacyPrevious)} : ${JSON.stringify(previous)}]});
      if (address.pathname.endsWith('/discussion.json')) {
        return Response.json({count: 3, at: new Date().toISOString(), url: 'https://github.com/hfioafio/Aria-Downloads/discussions/2'});
      }
      if (address.pathname.endsWith('/latest.json')) return Response.json(${JSON.stringify(latest)});
      return request(...args);
    };
  })();` })
  for (const [width, theme] of [[1440, 'light'], [390, 'dark']]) {
    await call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
    await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }] })
    await call('Page.navigate', { url: `${base}/docs/stats.html?check=${width}` })
    await wait(`document.querySelector('.card strong')?.textContent === '7'`)
    await wait(`document.querySelector('#github-response-count')?.textContent === '3'`)
    assert.equal(await evaluate(`document.querySelector('#github-response a').href`), 'https://github.com/hfioafio/Aria-Downloads/discussions/2')
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.card strong')].map(e=>e.textContent)`), ['7','11','17','12'])
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('#levels strong')].map(e=>e.textContent)`), ['12','3','2'])
    assert.equal(await evaluate(`document.querySelector('#owner-update,#owner-download,#updates,#historical') === null`), true)
    assert.equal(await evaluate('window.statsRequestCount'), 2)
    assert.equal(await evaluate(`document.querySelector('#daily tr td').textContent`), '2')
    assert.equal(await evaluate(`document.querySelector('#daily tr:nth-child(2) td').textContent`), '—')
    assert.equal(await evaluate(`document.querySelectorAll('#daily tr').length`), 7)
    assert.ok(await evaluate(`document.documentElement.scrollWidth <= innerWidth + 1`))
    await capture(`stats-${width}-${theme}`)
    await click('.period button:last-child')
    await click('.daily-detail summary')
    assert.equal(await evaluate(`document.querySelectorAll('#daily tr').length`), 30)
    assert.ok(await evaluate(`document.querySelector('.daily-detail').open && document.documentElement.scrollWidth <= innerWidth + 1`))
    await evaluate('window.statsFail = true')
    await click('#refresh')
    await wait(`document.getElementById('status').textContent.includes('indisponible')`)
    assert.equal(await evaluate(`document.querySelector('.card strong').textContent`), '7')
    report.cases.push({ name: `stats-${width}-${theme}`, pagination:2, firstUse:7, excludedInternal:true, daily:'7 and 30 days', fallback:'dated snapshot' })
  }
  await evaluate("localStorage.removeItem('aria-external-signals-v2')")
  await call('Page.navigate', { url: `${base}/docs/stats.html?check=uncovered` })
  await wait(`document.getElementById('status').textContent === 'Données GitHub actualisées'`)
  assert.equal(await evaluate("document.getElementById('answer').textContent"), 'Usage extérieur non mesuré')
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.card strong, #levels strong')].map(e=>e.textContent)`),
    ['—','—','—','—','—','—','—'])
  assert.equal(await evaluate(`[...document.querySelectorAll('#daily td')].every(e=>e.textContent === '—')`), true)
  await wait(`document.getElementById('github-response-count').textContent === '3'`)
  const csvRows = await evaluate(String.raw`(async () => {
    let csv;
    const createObjectURL = URL.createObjectURL;
    const click = HTMLAnchorElement.prototype.click;
    try {
      URL.createObjectURL = blob => { csv = blob.text(); return 'blob:stats-test'; };
      HTMLAnchorElement.prototype.click = () => {};
      document.getElementById('csv').click();
      return (await csv).split('\r\n').slice(1);
    } finally {
      URL.createObjectURL = createObjectURL;
      HTMLAnchorElement.prototype.click = click;
    }
  })()`)
  assert.equal(csvRows.length, 7)
  assert.ok(csvRows.every(row => /^\d{4}-\d{2}-\d{2};;;$/.test(row)))
  await capture('stats-390-dark-uncovered')
  report.cases.push({ name: 'stats-uncovered', totals: 'unmeasured', csv: 'blank metrics', externalResponses: 3 })
  assert.deepEqual(report.errors, [], 'JavaScript errors')
  assert.deepEqual(report.externalRequests, [], 'Unexpected external requests')
  if (process.argv.includes('--render-share')) {
    await call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 630, deviceScaleFactor: 1, mobile: false })
    for (const lang of ['fr', 'en']) {
      await call('Page.navigate', { url: `${base}/tools/og/share.html?lang=${lang}` })
      await wait(`document.readyState === 'complete' && document.querySelector('figure img')?.naturalWidth > 0`)
      assert.equal(await evaluate('document.documentElement.lang'), lang)
      assert.ok(await evaluate(`document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight`))
      await capture(`aria-share-${lang}`)
    }
  }
  if (process.argv.includes('--render-guides')) {
    await call('Emulation.setDeviceMetricsOverride', { width: 1080, height: 1920, deviceScaleFactor: 1, mobile: false })
    const stamp = seconds => {
      const ms = Math.round(seconds * 1000)
      return `00:${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`
    }
    for (const lang of ['fr', 'en']) {
      const concat = [], captions = []
      let duration = 0
      for (let scene = 0; scene < 5; scene++) {
        await call('Page.navigate', { url: `${base}/tools/installation-guide.html?lang=${lang}&scene=${scene}` })
        await wait(`document.readyState==='complete' && !!window.installGuide`)
        await evaluate(`document.fonts.ready`)
        const { scenes } = await evaluate(`window.installGuide`)
        const data = scenes[scene], name = `guide-${lang}-${scene}`
        assert.ok(await evaluate(`document.getElementById('steps').getBoundingClientRect().bottom < document.querySelector('footer').getBoundingClientRect().top`), `${name}: overlapping text`)
        await capture(name)
        concat.push(`file '${name}.jpg'\nduration ${data.seconds}`)
        captions.push(`${scene + 1}\n${stamp(duration)} --> ${stamp(duration + data.seconds)}\n${data.title.replaceAll('\n', ' ')}\n${data.body.replaceAll('\n', ' ')}`)
        duration += data.seconds
      }
      concat.push(`file 'guide-${lang}-4.jpg'`)
      const list = resolve(output, `guide-${lang}.txt`)
      await writeFile(list, concat.join('\n') + '\n')
      await writeFile(resolve(output, `aria-installation-${lang}.srt`), captions.join('\n\n') + '\n')
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-threads', '1', '-filter_threads', '1', '-f', 'concat', '-safe', '0', '-i', list, '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', String(duration), '-r', '24', '-c:v', 'libx264', '-preset', 'fast', '-crf', '25', '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', resolve(output, `aria-installation-${lang}.mp4`)], { timeout: 90000, stdio: 'pipe' })
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-threads', '1', '-i', resolve(output, `aria-installation-${lang}.mp4`), '-f', 'null', '-'], { timeout: 30000, stdio: 'pipe' })
      report.guides ??= []
      report.guides.push({ lang, duration, width: 1080, height: 1920, silent: true, disclosure: 'Illustrated installation guide, no simulated product screen or performance claim', fullDecode: 'passed' })
    }
  }
  await send('Browser.close')
  console.log(`${report.cases.length} browser scenarios passed; no installer or third-party request.`)
} finally {
  await writeFile(resolve(output, 'report.json'), JSON.stringify(report, null, 2))
  socket?.close()
  // This process belongs only to the isolated CI test, never to a user browser session.
  if (chrome.exitCode === null) chrome.kill('SIGTERM')
  server.close()
  await rm(profile, { recursive: true, force: true }).catch(() => {})
}
