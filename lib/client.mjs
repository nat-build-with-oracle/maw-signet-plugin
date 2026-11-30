// A headless signet display: speaks the same signed protocol as display.html, from Node.
// Used by the tests, and by `maw signet join` so one agent can be another agent's display.
import { RTCPeerConnection } from 'werift'
import { answerMessage, newNonce, offerMessage, pairCode, sha256hex, sign, verify } from './sign.mjs'
import * as github from './github.mjs'

export function parseUrl(url) {
  const u = new URL(url)
  const h = new URLSearchParams(u.hash.slice(1))
  return { base: u.origin, room: u.pathname.split('/')[2], token: u.searchParams.get('t'), agentKey: h.get('k'), pair: h.get('pair') === '1', gh: h.get('gh'), issue: h.get('i'), roomKey: h.get('e') }
}

/** handlers: { state(), snapshot(), act({action,args}), image() -> {dataUrl,width,height} } */
export async function connectDisplay(url, identity, handlers, { agentKey: pinOverride, timeoutMs = 15000 } = {}) {
  const p = parseUrl(url)
  const agentKey = pinOverride ?? p.agentKey
  const pc = new RTCPeerConnection({ iceServers: [] })
  const dc = pc.createDataChannel('mcp')
  const pair = { state: null } // set by the agent's pair events: pending / confirmed / failed
  dc.onMessage.subscribe(async (raw) => {
    const msg = JSON.parse(String(raw))
    if (msg.event === 'pair') { pair.state = msg.state; pair.reason = msg.reason; return }
    const { id, method, params } = msg
    try {
      if (method === 'image') {
        const r = await handlers.image(), size = 16000, total = Math.ceil(r.dataUrl.length / size)
        for (let i = 0; i < total; i++) dc.send(JSON.stringify({ id, chunk: i, total, data: r.dataUrl.slice(i * size, (i + 1) * size), meta: { width: r.width, height: r.height } }))
        return
      }
      dc.send(JSON.stringify({ id, result: await handlers[method](params) }))
    } catch (e) { dc.send(JSON.stringify({ id, error: String(e.message) })) }
  })
  await pc.setLocalDescription(await pc.createOffer())
  const sdp = pc.localDescription.sdp, nonce = newNonce(), at = new Date().toISOString()
  const offer = { sdp, nonce, at, pubkey: identity.pubkey, sig: sign(identity, offerMessage({ room: p.room, sdp, nonce, at })) }

  let ans
  if (p.gh) {
    await github.postComment(p.gh, p.issue, github.seal({ t: 'offer', ...offer }, p.roomKey))
    const stop = { v: false }; const t0 = Date.now()
    ans = await new Promise((resolve, reject) => {
      const off = github.pollComments(p.gh, p.issue, (c) => { const o = github.open(c.body, p.roomKey); if (o?.t === 'answer' && o.for === nonce) { off(); resolve(o) } }, { every: 300 })
      setTimeout(() => { off(); reject(new Error('no answer from the agent (timed out)')) }, timeoutMs)
    })
  } else {
    const r = await fetch(`${p.base}/signal`, { method: 'POST', body: JSON.stringify({ room: p.room, token: p.token, offer: { type: 'offer', sdp }, nonce, at, pubkey: identity.pubkey, sig: offer.sig }) })
    const j = await r.json()
    if (!r.ok) { pc.close(); throw Object.assign(new Error(`refused: ${j.error}${j.detail ? ` (${j.detail})` : ''}`), { code: j.error, status: r.status }) }
    ans = j
  }
  const ok = ans.pubkey === agentKey && ans.for === nonce && Math.abs(Date.now() - Date.parse(ans.at)) < 300000 &&
    verify(answerMessage({ room: p.room, sdp: ans.sdp, offerNonce: nonce, at: ans.at }), ans.sig, agentKey)
  if (!ok) { pc.close(); throw Object.assign(new Error('REFUSED: answer is not signed by the agent in the link'), { code: 'agent_mismatch' }) }
  await pc.setRemoteDescription({ type: 'answer', sdp: ans.sdp })
  await new Promise((res, rej) => { if (dc.readyState === 'open') return res(); dc.stateChanged.subscribe((s) => s === 'open' && res()); setTimeout(() => rej(new Error('datachannel did not open')), timeoutMs) })
  // the code the human would read off this display, computed like the page does (from the key PINNED in the link)
  const code = pairCode({ room: p.room, agentPub: agentKey, displayPub: identity.pubkey, nonce })
  return { pc, dc, pair, code, close: () => pc.close() }
}
