// End-to-end: real server process, real werift WebRTC, signed signaling over HTTP and over (mock) GitHub issues.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectDisplay } from './lib/client.mjs'
import * as github from './lib/github.mjs'
import { openIdentity, pairCode } from './lib/sign.mjs'
import { startMockGithub } from './test/mock-github.mjs'

const PORT = 7799, GH = 7798, B = `http://127.0.0.1:${PORT}`
const dir = mkdtempSync(join(tmpdir(), 'signet-e2e-'))
const env = { ...process.env, PORT, SIGNET_KEY_FILE: join(dir, 'agent.json'), SIGNET_AUTH_FILE: join(dir, 'authorized.json'), SIGNET_GH_API: `http://127.0.0.1:${GH}`, GITHUB_TOKEN: 'test', SIGNET_POLL_MS: '300', SIGNET_TRACE: '1', SIGNET_PAIR_TTL_MS: '4000' }
process.env.SIGNET_GH_API = env.SIGNET_GH_API; process.env.GITHUB_TOKEN = 'test' // the test client talks to the mock too
const mock = await startMockGithub(GH)
const srv = spawn('node', ['server.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
let serverLog = ''; srv.stderr.on('data', (d) => (serverLog += d)); srv.stdout.on('data', (d) => (serverLog += d))
await new Promise((r) => { const t = setInterval(() => serverLog.includes('Display URL') && (clearInterval(t), r()), 50) })

let n = 0, ok = true
const rpc = async (method, params) => (await (await fetch(B + '/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }) })).json())
const tool = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result
const json = (r) => JSON.parse(r.content[0].text)
const check = (name, cond, extra = '') => { console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : extra); if (!cond) ok = false }
const rejects = async (p) => { try { await p; return null } catch (e) { return e } }

const state = { count: 0 }
const said = []
const page = { state: () => ({ ...state }), snapshot: () => [], act: ({ action, args }) => { if (action === 'say') { said.push(args.text); return { ok: true } } if (action !== 'increment') throw new Error('undeclared action'); state.count++; return { ...state } }, image: () => ({ dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(40000), width: 320, height: 160 }) }
const D = openIdentity(join(dir, 'display.json')), M = openIdentity(join(dir, 'mallory.json'))
const open = async (a = {}) => json(await tool('signet_open', a))

try {
  check('tools/list has 10 tools, all signet_*', (await rpc('tools/list')).result.tools.filter((t) => t.name.startsWith('signet_')).length === 10)
  const who = json(await tool('signet_whoami'))
  check('whoami reports agent key, 0 authorized', /^[0-9a-f]{64}$/.test(who.pubkey) && who.authorizedDisplays === 0)

  // --- HTTP transport
  let r = await open({ pair: true })
  check('URL carries the agent key in the #fragment', new URL(r.url).hash.includes(`k=${who.pubkey}`))
  let c = await connectDisplay(r.url, D, page); await new Promise((r) => setTimeout(r, 400))
  const authKeys = () => { try { return JSON.parse(readFileSync(env.SIGNET_AUTH_FILE, 'utf8')) } catch { return [] } }
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms))
  const other = (code) => (code === '000000' ? '000001' : '000000')
  check('pairing: the channel opens but the NEW display is untrusted (key not saved yet)', authKeys().length === 0 && c.pair.state === 'pending', `pair state ${c.pair.state}, authorized ${authKeys().length}`)
  const pend = await tool('signet_act', { action: 'increment' })
  check('pairing: act is refused while pending', pend.isError === true && /pairing pending/.test(pend.content[0].text), JSON.stringify(pend).slice(0, 120))
  c.dc.send(JSON.stringify({ event: 'chat', text: `my code is ${c.code}` })); await sleepMs(300)
  check('pairing: chat from an unconfirmed display is dropped (the page cannot confirm itself by chatting the code)', (await tool('signet_inbox', {})).content[0].text === 'no new messages')
  const listed = JSON.stringify(json(await tool('signet_list')))
  check('pairing: signet_list shows pending and never contains the code', /pending/.test(listed) && !listed.includes(c.code), listed.slice(0, 160))
  let bad = await tool('signet_pair', { code: other(c.code) }); check('pairing: a wrong code is refused, 2 tries left', bad.isError && /2 tries left/.test(bad.content[0].text), bad.content[0].text)
  const mitm = pairCode({ room: r.room, agentPub: M.pubkey, displayPub: D.pubkey, nonce: 'x' }) // what a man in the middle with another agent key would show
  bad = await tool('signet_pair', { code: mitm }); check('pairing: the code from a swapped agent key does not match', bad.isError && /1 try left/.test(bad.content[0].text), bad.content[0].text)
  const okp = await tool('signet_pair', { code: c.code.slice(0, 3) + ' ' + c.code.slice(3) }); await sleepMs(300)
  check('pairing: the right code (typed with a space) confirms; key saved; the display is told', !okp.isError && authKeys()[0]?.pubkey === D.pubkey && c.pair.state === 'confirmed', JSON.stringify(okp).slice(0, 120))
  check('act over signed WebRTC', json(await tool('signet_act', { action: 'increment' })).count === 1)
  check('state over signed WebRTC', json(await tool('signet_state')).count === 1)
  const img = await tool('signet_image'); check('image reassembled from chunks', img.content[0].type === 'image' && img.content[0].data.length === 40000)
  check('undeclared action refused by the page', (await tool('signet_act', { action: 'eval' })).isError === true)

  // --- chat: display -> agent (pushed, with the verified key fingerprint) and agent -> display (act say)
  const dfp = D.pubkey.slice(0, 16), chatSend = (o) => c.dc.send(JSON.stringify(o))
  chatSend({ event: 'chat', text: 'hello agent' }); await new Promise((r) => setTimeout(r, 300))
  let inbox = json(await tool('signet_inbox', {}))
  check('chat: display message reaches the agent inbox, tagged with the verified display key', inbox.length === 1 && inbox[0].text === 'hello agent' && inbox[0].from === dfp, JSON.stringify(inbox))
  check('chat: inbox is cleared after reading', (await tool('signet_inbox', {})).content[0].text === 'no new messages')
  const t0 = Date.now(); const waiting = tool('signet_inbox', { wait_ms: 8000 }); await new Promise((r) => setTimeout(r, 400)); chatSend({ event: 'chat', text: 'wake up' })
  inbox = json(await waiting); check('chat: inbox wait_ms returns as soon as a message arrives', inbox[0]?.text === 'wake up' && Date.now() - t0 < 3000, `${Date.now() - t0} ms`)
  chatSend({ event: 'chat', text: 7 }); chatSend({ event: 'chat', text: '   ' }); chatSend({ event: 'chat', text: 'x'.repeat(9000) }); await new Promise((r) => setTimeout(r, 300))
  inbox = json(await tool('signet_inbox', {})); check('chat: non-string and blank messages ignored, oversize truncated to 4000', inbox.length === 1 && inbox[0].text.length === 4000, `${inbox.length} msgs, ${inbox[0]?.text.length} chars`)
  await tool('signet_say', { text: 'hello person' }); check('chat: signet_say reaches the display as an act', said.at(-1) === 'hello person', JSON.stringify(said))
  c.close(); await new Promise((r) => setTimeout(r, 300))

  // pairing, three wrong codes: the room is cancelled and the key is never saved
  const M2 = openIdentity(join(dir, 'm2.json')); r = await open({ pair: true }); c = await connectDisplay(r.url, M2, page); await sleepMs(300)
  let last; for (let i = 0; i < 3; i++) last = await tool('signet_pair', { code: other(c.code) }); await sleepMs(700)
  check('pairing: 3 wrong codes cancel the pairing, close the room, and the key is never saved', last.isError && /cancelled/.test(last.content[0].text) && c.pair.state === 'failed' && !authKeys().some((k) => k.pubkey === M2.pubkey) && !json(await tool('signet_list')).some((x) => x.room === r.room), last.content[0].text)
  c.close()
  // pairing, nobody confirms: it expires on its own
  const M3 = openIdentity(join(dir, 'm3.json')); r = await open({ pair: true }); c = await connectDisplay(r.url, M3, page); await sleepMs(4800)
  check('pairing: an unconfirmed pairing expires (4 s here, 2 min by default) and is not saved', c.pair.state === 'failed' && c.pair.reason === 'expired' && !authKeys().some((k) => k.pubkey === M3.pubkey), JSON.stringify(c.pair))
  const late = await tool('signet_pair', { code: c.code }); check('pairing: a late correct code is too late', late.isError === true, late.content[0].text)
  c.close()

  r = await open() // no pairing now
  c = await connectDisplay(r.url, D, page); check('authorized display reconnects without pairing', true); c.close(); await new Promise((r) => setTimeout(r, 300))

  r = await open()
  let e = await rejects(connectDisplay(r.url, M, page)); check('unauthorized key refused', e?.code === 'unauthorized', e?.message)
  r = await open()
  e = await rejects(connectDisplay(r.url.replace(/t=[0-9a-f]+/, 't=' + 'f'.repeat(32)), D, page)); check('wrong room token refused (403)', e?.status === 403)
  r = await open()
  e = await rejects(connectDisplay(r.url, D, page, { agentKey: 'b'.repeat(64) })); check('display refuses an answer not signed by the pinned agent key', e?.code === 'agent_mismatch', e?.message)
  r = await open()
  c = await connectDisplay(r.url, D, page)
  e = await rejects(connectDisplay(r.url, D, page)); check('room is single-use (replay of a spent room refused)', e?.status === 403 && e?.code === 'used', e?.message)
  c.close(); await new Promise((r) => setTimeout(r, 300))

  // --- GitHub issue transport (mock API)
  r = await open({ transport: 'github', repo: 'o/r' })
  check('github room made an issue, URL has sealed key', r.transport === 'github' && mock.issues.size === 1 && new URL(r.url).hash.includes('&e='))
  c = await connectDisplay(r.url, D, page); check('act over GitHub-signaled WebRTC', json(await tool('signet_act', { action: 'increment', room: r.room })).count === 2)
  const comments = mock.issues.get(1).comments
  check('issue comments are sealed (no SDP in the clear)', comments.length === 2 && comments.every((x) => x.body.startsWith('signet:v1:') && !x.body.includes('v=0')))
  c.close(); await new Promise((r) => setTimeout(r, 500))
  check('issue closed when the room closes', mock.issues.get(1).state === 'closed')

  r = await open({ transport: 'github', repo: 'o/r' })
  await github.postComment('o/r', 2, 'hello, I am a stranger'); await github.postComment('o/r', 2, github.seal({ t: 'offer', junk: 1 }, github.newRoomKey()))
  e = await rejects(connectDisplay(r.url, M, page, { timeoutMs: 2500 })); check('github: unauthorized key gets no answer', /timed out/.test(e?.message), e?.message)
  check('github: server survived junk comments', json(await tool('signet_list')).length >= 1)
  // trace: with SIGNET_TRACE=1 the server log shows the signed texts, the verify steps and the channel messages
  check('trace: server log shows the signed offer text, all 5 verify steps, the signed answer and datachannel traffic', /signed text : signet:offer:/.test(serverLog) && /5 ✓ nonce/.test(serverLog) && /signed text : signet:answer:/.test(serverLog) && /\[datachannel\] agent -> display/.test(serverLog) && /✗ REJECT/.test(serverLog))
  // shutdown: SIGTERM must close any GitHub issue that is still open
  r = await open({ transport: 'github', repo: 'o/r' }); const issueNo = [...mock.issues.keys()].pop()
  check('github issue is open while the room is live', mock.issues.get(issueNo).state === 'open')
  srv.kill('SIGTERM'); await new Promise((res) => srv.once('exit', res))
  check('SIGTERM closes the open GitHub issue', mock.issues.get(issueNo).state === 'closed')
} catch (err) { console.log('FAIL exception', err); ok = false }
console.log(ok ? 'ALL PASSED' : 'FAILURES'); if (!ok) console.log(serverLog.split('\n').slice(-15).join('\n'))
srv.kill(); mock.close(); process.exit(ok ? 0 : 1)
