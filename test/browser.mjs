// Real Chrome as the display (React + Tailwind page, WebCrypto Ed25519), both transports. Skips if Chrome is absent.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startMockGithub } from './mock-github.mjs'

const CHROME = process.env.CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync)
if (!CHROME) { console.log('SKIP no chrome found (set CHROME=...)'); process.exit(0) }
const PORT = 7797, GH = 7796, DBG = 9340, B = `http://127.0.0.1:${PORT}`
const dir = mkdtempSync(join(tmpdir(), 'signet-br-'))
const env = { ...process.env, PORT, SIGNET_KEY_FILE: join(dir, 'agent.json'), SIGNET_AUTH_FILE: join(dir, 'auth.json'), SIGNET_GH_API: `http://127.0.0.1:${GH}`, GITHUB_TOKEN: 'test', SIGNET_POLL_MS: '300' }
const mock = await startMockGithub(GH)
const srv = spawn('node', ['server.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
let out = ''; srv.stdout.on('data', (d) => (out += d)); srv.stderr.on('data', (d) => (out += d))
await new Promise((r) => { const t = setInterval(() => out.includes('Display URL') && (clearInterval(t), r()), 50) })
const first = out.match(/Display URL\s*:\s*(\S+)/)[1]
const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', `--user-data-dir=${join(dir, 'prof')}`, `--remote-debugging-port=${DBG}`, 'about:blank'], { stdio: 'ignore' })

let ok = true, n = 0
const check = (name, cond, x = '') => { console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : x); if (!cond) ok = false }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tool = async (name, args) => (await (await fetch(B + '/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }) })).json()).result
const txt = (r) => r.content[0].text
for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${DBG}/json`); break } catch { await sleep(200) } }

const target = (await (await fetch(`http://127.0.0.1:${DBG}/json`)).json()).find((x) => x.type === 'page')
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r))
const pend = new Map(); let id = 0
ws.onmessage = (e) => { const m = JSON.parse(e.data); pend.get(m.id)?.(m); }
const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })) })
const evalJs = async (expr) => (await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.result.value
const goto = async (url) => { await cdp('Page.navigate', { url }); await sleep(2500) }
const status = () => evalJs(`document.querySelector('.text-white .font-medium')?.textContent || document.body.innerText.slice(0,120)`)

try {
  // --- HTTP transport, pairing a brand-new browser key
  await goto(first); await sleep(3000)
  check('browser: React page renders and pairs (HTTP)', /connected/.test(await status()), await status())
  const list = JSON.parse(txt(await tool('signet_list', {})))
  check('browser: server sees a verified display', list.some((r) => r.connected && r.pairing))
  check('browser: agent act changes the React page', JSON.parse(txt(await tool('signet_act', { action: 'increment' }))).count === 1 && (await evalJs(`document.getElementById('count').textContent`)) === '1')
  const snap = JSON.parse(txt(await tool('signet_snapshot', {})))
  check('browser: snapshot has labelled refs', snap.some((e) => e.text === 'increment'))
  const img = await tool('signet_image', {}); check('browser: canvas JPEG returned', img.content[0].type === 'image' && img.content[0].data.length > 500)
  check('browser: undeclared action refused', (await tool('signet_act', { action: 'eval' })).isError === true)

  // --- protocol overlay: translucent black glass docked right, with history kept across page loads
  const ov = JSON.parse(await evalJs(`JSON.stringify((() => { const el = document.getElementById('proto-overlay'), cs = getComputedStyle(el), r = el.getBoundingClientRect(); return { position: cs.position, bg: cs.backgroundColor, rightEdge: Math.round(document.documentElement.clientWidth - r.right), full: Math.round(r.height) === innerHeight, entries: document.querySelectorAll('#proto-log > div').length, hasOffer: /OFFER signed/.test(document.getElementById('proto-log').innerText), hasVerified: /answer verified/.test(document.getElementById('proto-log').innerText) } })())`))
  const alpha = Number((ov.bg.match(/rgba\(.*,\s*([\d.]+)\)$/) || [])[1])
  check('browser: overlay is fixed, docked right, full height, translucent black (alpha < 1)', ov.position === 'fixed' && ov.rightEdge === 0 && ov.full && alpha > 0 && alpha < 1 && /rgba\(0, 0, 0/.test(ov.bg), JSON.stringify(ov))
  check('browser: overlay shows the signed offer and the verified answer during signaling', ov.hasOffer && ov.hasVerified, JSON.stringify(ov))
  await evalJs(`document.querySelector('[aria-label="dock left"]').click()`); await sleep(300)
  check('browser: dock-left moves it to the left edge', (await evalJs(`Math.round(document.getElementById('proto-overlay').getBoundingClientRect().left)`)) === 0)
  await evalJs(`document.querySelector('[aria-label="hide protocol log"]').click()`); await sleep(300)
  check('browser: hide collapses it to a small tab with the entry count', (await evalJs(`!!document.querySelector('[aria-label="show protocol log"]')`)) && !(await evalJs(`!!document.getElementById('proto-overlay')`)))
  await evalJs(`document.querySelector('[aria-label="show protocol log"]').click()`); await sleep(300)
  const before = await evalJs(`document.querySelectorAll('#proto-log > div').length`)
  const r0 = JSON.parse(txt(await tool('signet_open', {}))); await goto(r0.url); await sleep(3500) // a brand-new page load / session
  const after = JSON.parse(await evalJs(`JSON.stringify({ n: document.querySelectorAll('#proto-log > div').length, sep: /new page load/.test(document.getElementById('proto-log').innerText), old: (document.getElementById('proto-log').innerText.match(/OFFER signed by this display/g) || []).length, side: Math.round(document.getElementById('proto-overlay').getBoundingClientRect().left) === 0 })`))
  check('browser: history survives a new page load (old entries kept, separator added, dock side remembered)', after.n > before && after.sep && after.old >= 2 && after.side, JSON.stringify({ before, ...after }))
  await evalJs(`document.querySelector('[aria-label="dock right"]').click()`)

  // --- chat in the real page: type in the box, click Send; then the agent answers with signet_say
  await evalJs(`(() => { const i = document.querySelector('[aria-label="chat input"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'hello from the browser'); i.dispatchEvent(new Event('input', { bubbles: true })) })()`); await sleep(200)
  await evalJs(`document.querySelector('[aria-label="send"]').click()`); await sleep(600)
  const inbox = JSON.parse(txt(await tool('signet_inbox', { wait_ms: 3000 })))
  check('browser: a message typed in the chat box reaches the agent inbox', inbox[0]?.text === 'hello from the browser' && /^[0-9a-f]{16}$/.test(inbox[0].from), JSON.stringify(inbox))
  await tool('signet_say', { text: 'hi, the agent here' }); await sleep(400)
  check('browser: agent signet_say shows in the chat box', /hi, the agent here/.test(await evalJs(`document.getElementById('chat-log').innerText`)), await evalJs(`document.getElementById('chat-log').innerText`))

  // --- scrollbar follows the theme (Nat 2026-11-29): dark page -> dark bar, light page -> light bar
  for (let i = 0; i < 12; i++) await tool('signet_say', { text: `line ${i} to make the chat log overflow so it has its own scrollbar` })
  const bar = async (theme) => { await tool('signet_act', { action: 'setTheme', args: { theme } }); await sleep(400); return JSON.parse(await evalJs(`JSON.stringify((() => { const el = document.getElementById('chat-log'), c = getComputedStyle(el).scrollbarColor.match(/\\d+/g).slice(0, 3).map(Number); return { overflows: el.scrollHeight > el.clientHeight, lum: Math.round((c[0] + c[1] + c[2]) / 3), scheme: getComputedStyle(document.documentElement).colorScheme } })())`)) }
  const night = await bar('night'), day = await bar('day')
  check('browser: night theme -> dark scrollbar + color-scheme dark (inner chat log overflows)', night.overflows && night.lum < 90 && night.scheme === 'dark', JSON.stringify(night))
  check('browser: day theme -> light scrollbar + color-scheme light', day.lum > 150 && day.scheme === 'light', JSON.stringify(day))

  // --- GitHub transport: the paired browser key is already authorized, so no pairing
  const r = JSON.parse(txt(await tool('signet_open', { transport: 'github', repo: 'o/r' })))
  await goto(`${B}/d/none#k=${'a'.repeat(64)}`) // same origin: seed localStorage, then load the real room URL
  await evalJs(`localStorage.setItem('signet.gh','test'); localStorage.setItem('signet.gh.api','http://127.0.0.1:${GH}')`)
  await goto(r.url); await sleep(4000)
  check('browser: connects through GitHub issue signaling', /connected/.test(await status()), await status())
  check('browser: act over GitHub-signaled channel', JSON.parse(txt(await tool('signet_act', { action: 'increment', room: r.room }))).count >= 1)
  const cs = mock.issues.get(1).comments
  check('browser: issue comments are sealed', cs.length === 2 && cs.every((c) => c.body.startsWith('signet:v1:') && !c.body.includes('v=0')))

  // --- a link with the wrong agent key must be refused by the page itself
  const r2 = JSON.parse(txt(await tool('signet_open', {})))
  await goto(r2.url.replace(/#k=[0-9a-f]{64}/, '#k=' + 'b'.repeat(64))); await sleep(2500)
  check('browser: page refuses an answer not signed by the pinned key', /REFUSED/.test(await status()), await status())
} catch (e) { console.log('FAIL exception', e); ok = false }
console.log(ok ? 'ALL PASSED' : 'FAILURES'); if (!ok) console.log(out.split('\n').slice(-12).join('\n'))
chrome.kill(); srv.kill(); mock.close(); process.exit(ok ? 0 : 1)
