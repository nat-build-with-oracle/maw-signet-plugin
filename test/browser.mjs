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
  await goto(first); await sleep(3500)
  check('browser: React page renders and the channel opens (HTTP)', /connected/.test(await status()), await status())
  const shown = (await evalJs(`document.getElementById('pair-code')?.innerText || ''`)).replace(/\D/g, '') // what the human reads off the screen
  check('browser: a NEW display key shows a 6-digit pairing code and is not trusted yet', /^\d{6}$/.test(shown) && !(await tool('signet_act', { action: 'increment' })).content[0].text.startsWith('{'), `page shows "${shown}"`)
  check('browser: chat is locked while pairing', (await evalJs(`document.querySelector('[aria-label="chat input"]').disabled`)) === true)
  check('browser: signet_state/snapshot/image cannot read the code off the page (it is untrusted until confirmed)', [(await tool('signet_state', {})), (await tool('signet_snapshot', {})), (await tool('signet_image', {}))].every((r) => r.isError === true && /pairing pending/.test(r.content[0].text)))
  const wrong = await tool('signet_pair', { code: shown === '123456' ? '654321' : '123456' }); check('browser: a wrong code is refused', wrong.isError === true, wrong.content[0].text)
  const paired = await tool('signet_pair', { code: shown }); await sleep(600)
  check('browser: the code the human read confirms the pairing; the page says so', !paired.isError && /Paired/.test(await evalJs(`document.getElementById('pair-card')?.innerText || ''`)), paired.content[0].text)
  const list = JSON.parse(txt(await tool('signet_list', {})))
  check('browser: server sees a verified display', list.some((r) => r.connected))
  check('browser: agent act changes the React page', JSON.parse(txt(await tool('signet_act', { action: 'increment' }))).count === 1 && (await evalJs(`document.getElementById('count').textContent`)) === '1')
  const snap = JSON.parse(txt(await tool('signet_snapshot', {})))
  check('browser: snapshot has labelled refs', snap.some((e) => e.text === 'increment'))
  const img = await tool('signet_image', {}); check('browser: canvas JPEG returned', img.content[0].type === 'image' && img.content[0].data.length > 500)
  check('browser: undeclared action refused', (await tool('signet_act', { action: 'eval' })).isError === true)

  // --- Flow tab: the handshake as steps on a node diagram, played back slowly (the protocol itself is not slowed)
  const flowInfo = async () => JSON.parse(await evalJs(`JSON.stringify((() => { const v = document.getElementById('flow-view'), rows = [...document.querySelectorAll('#flow-steps [data-step]')]; return { has: !!v, titles: rows.map((r) => r.querySelector('b').innerText), shown: v ? Number(v.dataset.shown) : -1, total: v ? Number(v.dataset.total) : -1, states: Object.fromEntries([...document.querySelectorAll('#flow-view [data-edge]')].map((e) => [e.dataset.edge, e.dataset.state])), nodes: Object.fromEntries([...document.querySelectorAll('#flow-view [data-node]')].map((e) => [e.dataset.node, e.dataset.state])), tab: (document.querySelector('[data-tab][data-active="true"]') || {}).dataset?.tab } })())`))
  let fi = await flowInfo()
  check('browser: the Flow tab is the default and lists the steps', fi.has && fi.tab === 'flow' && fi.total >= 10, JSON.stringify({ tab: fi.tab, total: fi.total }))
  const want = ['load keys', 'sign the OFFER', 'send the OFFER', 'agent checks the offer: shape', 'agent checks the offer: fresh', 'agent checks the offer: signature', 'agent checks the offer: authorized', 'agent checks the offer: nonce', 'ANSWER signed by the agent arrives', 'verify the ANSWER', 'P2P DataChannel open', 'the display shows a 6-digit code']
  let pos = 0; const order = fi.titles.map((t) => want.findIndex((w) => t.startsWith(w)))
  const inOrder = want.every((w) => { const i = fi.titles.findIndex((t, k) => k >= pos && t.startsWith(w)); if (i < 0) return false; pos = i + 1; return true })
  check('browser: the steps are in handshake order (keys, sign, send, 5 agent checks, answer, verify, P2P, code)', inOrder, fi.titles.join(' | '))
  check('browser: the human steps appear: code shown, then trusted', fi.titles.some((t) => t.startsWith('the display shows a 6-digit code')) && fi.titles.some((t) => t.startsWith('the human told the agent the code')), fi.titles.slice(-6).join(' | '))
  await evalJs(`document.querySelector('[data-speed="0"]').click()`); await sleep(500); fi = await flowInfo()
  check('browser: instant speed shows every step at once; every node and edge used is lit', fi.shown === fi.total && fi.states['D-S'] !== 'idle' && fi.states['S-A'] !== 'idle' && fi.states['D-A'] !== 'idle' && fi.states['D-H'] !== 'idle' && fi.states['H-A'] !== 'idle' && fi.nodes.D !== 'idle' && fi.nodes.A !== 'idle' && fi.nodes.H !== 'idle', JSON.stringify({ shown: fi.shown, total: fi.total, states: fi.states, nodes: fi.nodes }))
  await evalJs(`document.querySelector('[data-speed="1000"]').click()`); await evalJs(`document.querySelector('[aria-label="replay"]').click()`); await sleep(250); const f0 = await flowInfo(); await sleep(2600); const f1 = await flowInfo()
  check('browser: replay at 1 s/step starts from step 0 and advances one step at a time (slow motion)', f0.shown <= 1 && f1.shown >= 2 && f1.shown <= 4 && f1.shown < f1.total, JSON.stringify({ after250ms: f0.shown, after2800ms: f1.shown, total: f1.total }))
  await evalJs(`document.querySelector('[aria-label="pause"]').click()`); await sleep(200); const p0 = await flowInfo(); await sleep(1500); const p1 = await flowInfo()
  await evalJs(`document.querySelector('[aria-label="next step"]').click()`); await sleep(200); const p2 = await flowInfo()
  check('browser: pause holds the playback; next step advances exactly one', p0.shown === p1.shown && p2.shown === p1.shown + 1, JSON.stringify({ paused: [p0.shown, p1.shown], afterNext: p2.shown }))
  const cur = await evalJs(`document.querySelector('#flow-steps [data-current]')?.innerText.slice(0, 60) || ''`); check('browser: the current step is highlighted and its edges/nodes are lit while the next steps are dimmed', cur.length > 0 && (await evalJs(`!!document.querySelector('#flow-steps [data-state="next"]')`)), cur)
  await evalJs(`document.querySelector('[data-speed="0"]').click()`); await sleep(300)

  // --- protocol sidebar: a docked column like a Chrome side panel. The page shrinks to fit; nothing is covered.
  await evalJs(`document.querySelector('[data-tab="log"]').click()`); await sleep(300)
  const geo = async () => JSON.parse(await evalJs(`JSON.stringify((() => { const sb = document.getElementById('proto-sidebar'), pg = document.getElementById('page'), rail = document.getElementById('proto-rail'), r = (e) => e && e.getBoundingClientRect(); const s = r(sb), p = r(pg), l = r(rail); return { vh: innerHeight, vw: document.documentElement.clientWidth, position: sb && getComputedStyle(sb).position, bg: sb && getComputedStyle(sb).backgroundColor, sbL: s && Math.round(s.left), sbR: s && Math.round(s.right), sbW: s && Math.round(s.width), sbH: s && Math.round(s.height), pgL: Math.round(p.left), pgR: Math.round(p.right), pgW: Math.round(p.width), railW: l && Math.round(l.width), text: sb ? document.getElementById('proto-log').innerText : '' } })())`))
  let g = await geo()
  const alpha = Number((g.bg.match(/rgba\(.*,\s*([\d.]+)\)$/) || [])[1])
  check('browser: sidebar is in the layout (not fixed), full height, translucent black', g.position !== 'fixed' && g.sbH === g.vh && alpha > 0 && alpha < 1 && /rgba\(0, 0, 0/.test(g.bg), JSON.stringify({ position: g.position, bg: g.bg, sbH: g.sbH, vh: g.vh }))
  check('browser: docked right, page column ends where the sidebar begins (nothing covered)', g.sbR >= g.vw - 12 && g.pgR <= g.sbL + 1 && g.pgW + g.sbW <= g.vw + 1, JSON.stringify(g))
  check('browser: sidebar shows the signed offer and the verified answer during signaling', /OFFER signed/.test(g.text) && /answer verified/.test(g.text))
  await evalJs(`document.querySelector('[aria-label="dock left"]').click()`); await sleep(300); g = await geo()
  check('browser: dock-left puts it on the left and the page starts after it', g.sbL === 0 && g.pgL >= g.sbR - 1, JSON.stringify({ sbL: g.sbL, sbR: g.sbR, pgL: g.pgL }))
  const w0 = g.sbW
  await evalJs(`(() => { const h = document.querySelector('#proto-sidebar > div[title="drag to resize"]'); h.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: ${w0} })); window.dispatchEvent(new PointerEvent('pointermove', { clientX: 330 })); window.dispatchEvent(new PointerEvent('pointerup')) })()`); await sleep(300); g = await geo()
  check('browser: dragging the inner edge resizes the sidebar and the page follows', Math.abs(g.sbW - 330) <= 2 && g.pgL >= g.sbR - 1, JSON.stringify({ was: w0, now: g.sbW }))
  await evalJs(`document.querySelector('[aria-label="hide protocol log"]').click()`); await sleep(300); g = await geo()
  check('browser: hide collapses it to a thin rail and the page takes the space back', g.railW === 40 && g.sbW === null && g.pgW >= g.vw - 41, JSON.stringify({ railW: g.railW, pgW: g.pgW, vw: g.vw }))
  await evalJs(`document.querySelector('[aria-label="show protocol log"]').click()`); await sleep(300)
  const before = await evalJs(`document.querySelectorAll('#proto-log > div').length`)
  const r0 = JSON.parse(txt(await tool('signet_open', {}))); await goto(r0.url); await sleep(3500) // a brand-new page load / session
  const after = JSON.parse(await evalJs(`JSON.stringify({ n: document.querySelectorAll('#proto-log > div').length, sep: /new page load/.test(document.getElementById('proto-log').innerText), old: (document.getElementById('proto-log').innerText.match(/OFFER signed by this display/g) || []).length, left: Math.round(document.getElementById('proto-sidebar').getBoundingClientRect().left) === 0, w: Math.round(document.getElementById('proto-sidebar').getBoundingClientRect().width) })`))
  check('browser: history, dock side and width survive a new page load (separator added)', after.n > before && after.sep && after.old >= 2 && after.left && Math.abs(after.w - 330) <= 2, JSON.stringify({ before, ...after }))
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
