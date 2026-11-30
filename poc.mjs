// webrtc-mcp-poc: one process = HTTP (display page + signaling + MCP) + werift WebRTC peer.
// Agent <-MCP over HTTP-> this process <-WebRTC DataChannel (P2P, DTLS)-> display page (any browser tab).
// No Cloudflare, no Durable Object, no state outside this process's memory.
import http from 'node:http'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { RTCPeerConnection } from 'werift'

const HOST = process.env.HOST || '127.0.0.1'
const PORT = Number(process.env.PORT || 7788)
const TOKEN_TTL_MS = 5 * 60 * 1000
const CALL_TIMEOUT_MS = 8000
const PAGE = readFileSync(new URL('./display.html', import.meta.url), 'utf8')

/** rooms: id -> { token, expires, used, pc, dc, pending: Map<id,{resolve,reject,chunks,total}>, log: [] } */
const rooms = new Map()
const origin = () => `http://${HOST}:${PORT}`
const log = (...a) => console.error(new Date().toISOString().slice(11, 19), ...a)

function newRoom() {
  const id = crypto.randomBytes(4).toString('hex')
  const token = crypto.randomBytes(16).toString('hex')
  rooms.set(id, { id, token, expires: Date.now() + TOKEN_TTL_MS, used: false, pc: null, dc: null, pending: new Map(), log: [] })
  return { room: id, url: `${origin()}/d/${id}?t=${token}` }
}

function closeRoom(room, why) {
  log('room', room.id, 'closed:', why)
  try { room.pc?.close() } catch {}
  for (const p of room.pending.values()) p.reject(new Error('room closed'))
  rooms.delete(room.id)
}

// ---- WebRTC: the display is the offerer; we answer. Non-trickle (candidates in the SDP), so one POST = one answer.
async function answerOffer(room, offer) {
  const pc = new RTCPeerConnection({ iceServers: [] }) // loopback / LAN / tailnet host candidates only; add STUN/TURN here
  room.pc = pc
  pc.onDataChannel.subscribe((dc) => {
    room.dc = dc
    log('room', room.id, 'datachannel open')
    dc.onMessage.subscribe((raw) => onDisplayMessage(room, String(raw)))
    dc.stateChanged.subscribe((s) => s === "closed" && closeRoom(room, "datachannel closed"))
  })
  pc.connectionStateChange.subscribe((s) => {
    log('room', room.id, 'pc', s)
    if (s === 'failed' || s === 'closed' || s === 'disconnected') closeRoom(room, `pc ${s}`)
  })
  await pc.setRemoteDescription(offer)
  const answer = await pc.createAnswer()
  await pc.setLocalDescription(answer)
  return pc.localDescription
}

function onDisplayMessage(room, text) {
  let m
  try { m = JSON.parse(text) } catch { return }
  const p = room.pending.get(m.id)
  if (!p) return
  if (m.error) { room.pending.delete(m.id); return p.reject(new Error(m.error)) }
  if (m.total != null) { // chunked payload (images)
    p.chunks[m.chunk] = m.data
    if (p.chunks.filter(Boolean).length < m.total) return
    room.pending.delete(m.id)
    return p.resolve({ ...m.meta, dataUrl: p.chunks.join('') })
  }
  room.pending.delete(m.id)
  p.resolve(m.result)
}

function call(room, method, params = {}) {
  if (!room.dc || room.dc.readyState !== 'open') return Promise.reject(new Error('display not connected (open the URL from display_open first)'))
  const id = crypto.randomBytes(4).toString('hex')
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { room.pending.delete(id); reject(new Error(`display did not answer ${method} in ${CALL_TIMEOUT_MS} ms`)) }, CALL_TIMEOUT_MS)
    room.pending.set(id, { chunks: [], resolve: (v) => { clearTimeout(t); resolve(v) }, reject: (e) => { clearTimeout(t); reject(e) } })
    room.dc.send(JSON.stringify({ id, method, params }))
    room.log.push({ ts: Date.now(), method, params })
  })
}

// ---- MCP (streamable HTTP, JSON responses only). Hand-rolled so the POC needs no SDK.
const roomProp = { room: { type: 'string', description: 'room id; optional when exactly one display is connected' } }
const TOOLS = [
  { name: 'display_open', description: 'Create a display room. Returns a one-time URL (valid 5 min). Open it in any browser tab (phone, TV, laptop); that tab becomes this session\'s display.', inputSchema: { type: 'object', properties: {} } },
  { name: 'display_list', description: 'List rooms and whether a display is connected.', inputSchema: { type: 'object', properties: {} } },
  { name: 'display_state', description: 'App state as JSON, cheapest and most accurate view of the page. Includes the list of actions the page declares.', inputSchema: { type: 'object', properties: roomProp } },
  { name: 'display_snapshot', description: 'Accessibility-style tree of the page with refs (e.g. @e3), for pages without a state API.', inputSchema: { type: 'object', properties: roomProp } },
  { name: 'display_image', description: 'One JPEG frame of the page canvas, returned as an image.', inputSchema: { type: 'object', properties: roomProp } },
  { name: 'display_act', description: 'Run an action the page declared (see display_state.actions), e.g. {action:"increment"} or {action:"setTheme", args:{theme:"night"}}. No eval, no raw clicks.', inputSchema: { type: 'object', properties: { ...roomProp, action: { type: 'string' }, args: { type: 'object' } }, required: ['action'] } },
]

function pickRoom(id) {
  if (id) { const r = rooms.get(id); if (!r) throw new Error(`no room ${id}`); return r }
  const live = [...rooms.values()].filter((r) => r.dc?.readyState === 'open')
  if (live.length === 1) return live[0]
  throw new Error(live.length ? `${live.length} displays connected, pass room` : 'no display connected: call display_open and open the URL')
}

async function runTool(name, a = {}) {
  const text = (v) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] })
  if (name === 'display_open') { const r = newRoom(); return text({ ...r, note: 'open the url in a browser; token is single-use and expires in 5 minutes' }) }
  if (name === 'display_list') return text([...rooms.values()].map((r) => ({ room: r.id, connected: r.dc?.readyState === 'open', tokenUsed: r.used })))
  const room = pickRoom(a.room)
  if (name === 'display_state') return text(await call(room, 'state'))
  if (name === 'display_snapshot') return text(await call(room, 'snapshot'))
  if (name === 'display_act') return text(await call(room, 'act', { action: a.action, args: a.args || {} }))
  if (name === 'display_image') {
    const r = await call(room, 'image')
    const b64 = r.dataUrl.replace(/^data:image\/jpeg;base64,/, '')
    return { content: [{ type: 'image', data: b64, mimeType: 'image/jpeg' }, { type: 'text', text: `${r.width}x${r.height} jpeg, ${b64.length} base64 chars` }] }
  }
  throw new Error(`unknown tool ${name}`)
}

async function handleRpc(msg) {
  const { id, method, params } = msg
  if (id === undefined) return null // notification
  try {
    if (method === 'initialize') return { jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion || '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'webrtc-mcp-poc', version: '0.1.0' } } }
    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} }
    if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } }
    if (method === 'tools/call') {
      try { return { jsonrpc: '2.0', id, result: await runTool(params.name, params.arguments) } }
      catch (e) { return { jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: String(e.message) }] } } }
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } }
  } catch (e) { return { jsonrpc: '2.0', id, error: { code: -32603, message: String(e.message) } } }
}

// ---- HTTP
const readBody = (req) => new Promise((res, rej) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 2e6) req.destroy() }); req.on('end', () => res(b)); req.on('error', rej) })
const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)) }

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin())
    const p = url.pathname
    if (req.method === 'GET' && p.startsWith('/d/')) { // display page; token checked at signaling time
      return send(res, 200, PAGE, 'text/html; charset=utf-8')
    }
    if (req.method === 'POST' && p === '/signal') { // body {room, token, offer:{type,sdp}} -> {answer}
      const { room: id, token, offer } = JSON.parse(await readBody(req))
      const room = rooms.get(id)
      if (!room) return send(res, 404, { error: 'unknown room' })
      if (room.used || Date.now() > room.expires || !crypto.timingSafeEqual(Buffer.from(String(token).padEnd(32)), Buffer.from(room.token.padEnd(32))))
        return send(res, 403, { error: 'token invalid, used or expired' })
      room.used = true // single-use
      const answer = await answerOffer(room, offer)
      return send(res, 200, { answer: { type: answer.type, sdp: answer.sdp } })
    }
    if (p === '/mcp') {
      if (req.method === 'GET') return send(res, 405, { error: 'POST only' })
      const body = JSON.parse(await readBody(req))
      const batch = Array.isArray(body)
      const out = (await Promise.all((batch ? body : [body]).map(handleRpc))).filter(Boolean)
      if (!out.length) { res.writeHead(202); return res.end() }
      return send(res, 200, batch ? out : out[0])
    }
    if (p === '/new' && req.method === 'GET') return send(res, 200, newRoom()) // convenience for humans / tests
    send(res, 404, { error: 'not found' })
  } catch (e) { log('http error', e); send(res, 500, { error: String(e.message) }) }
})

setInterval(() => { for (const r of rooms.values()) if (!r.used && Date.now() > r.expires) rooms.delete(r.id) }, 30000).unref()

server.listen(PORT, HOST, () => {
  const r = newRoom()
  console.log(`webrtc-mcp-poc listening on ${origin()}`)
  console.log(`MCP endpoint : ${origin()}/mcp   (claude mcp add --transport http display ${origin()}/mcp)`)
  console.log(`Display URL  : ${r.url}   (one-time, 5 min)`)
})
