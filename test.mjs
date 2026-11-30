// End-to-end proof without a browser: werift plays the display (offerer), real MCP calls go over HTTP.
import { spawn } from 'node:child_process'
import { RTCPeerConnection } from 'werift'
const PORT = 7799, B = `http://127.0.0.1:${PORT}`
const srv = spawn('node', ['poc.mjs'], { env: { ...process.env, PORT }, stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise((r) => srv.stdout.on('data', (d) => String(d).includes('Display URL') && r()))
let n = 0, ok = true
const rpc = async (method, params) => (await (await fetch(B + '/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }) })).json())
const tool = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result
const check = (name, cond) => { console.log(cond ? 'PASS' : 'FAIL', name); if (!cond) ok = false }
try {
  check('tools/list has 6 tools', (await rpc('tools/list')).result.tools.length === 6)
  const open = JSON.parse((await tool('display_open')).content[0].text)
  const token = new URL(open.url).searchParams.get('t')
  const state = { count: 0 }
  const pc = new RTCPeerConnection({ iceServers: [] }), dc = pc.createDataChannel('mcp')
  dc.onMessage.subscribe((raw) => { const { id, method, params } = JSON.parse(String(raw))
    const result = method === 'act' ? (params.action === 'increment' ? { count: ++state.count } : (() => { throw 0 })()) : method === 'state' ? { ...state } : null
    dc.send(JSON.stringify({ id, result })) })
  await pc.setLocalDescription(await pc.createOffer())
  const sig = (t) => fetch(B + '/signal', { method: 'POST', body: JSON.stringify({ room: open.room, token: t, offer: pc.localDescription }) })
  const bad = await sig('wrong'); check('wrong token refused (403)', bad.status === 403)
  const r = await sig(token); check('good token accepted', r.ok)
  await pc.setRemoteDescription((await r.json()).answer)
  await new Promise((res) => dc.stateChanged.subscribe((s) => s === 'open' && res()))
  check('second use of token refused', (await sig(token)).status === 403)
  check('act over WebRTC', JSON.parse((await tool('display_act', { action: 'increment' })).content[0].text).count === 1)
  check('state over WebRTC', JSON.parse((await tool('display_state')).content[0].text).count === 1)
  pc.close()
} catch (e) { console.log('FAIL exception', e); ok = false }
srv.kill(); process.exit(ok ? 0 : 1)
