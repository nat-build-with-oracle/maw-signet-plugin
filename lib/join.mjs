// maw signet join <url>: be a headless display for another agent. Holds the link open and answers its calls
// with a small demo page model, so two agents can talk through a signed, P2P channel.
import { connectDisplay } from './client.mjs'
import { fingerprint, openIdentity } from './sign.mjs'

const url = process.argv[2]
if (!url) { console.error('usage: join.mjs <url>'); process.exit(2) }
const id = openIdentity() // created on first use, chmod 600
const S = { count: 0, note: '' }
const handlers = {
  state: () => ({ ...S, actions: { increment: 'count += 1', setNote: 'args {text}', say: 'args {text}' } }),
  snapshot: () => [{ ref: '@e1', tag: 'span', text: `count ${S.count}` }],
  act: ({ action, args }) => { if (action === 'increment') S.count++; else if (action === 'setNote') S.note = String(args?.text ?? '').slice(0, 200); else if (action === 'say') console.log(`agent> ${String(args?.text ?? '').slice(0, 2000)}`); else throw new Error('undeclared action: ' + action); console.log('act', action, JSON.stringify(args || {})); return { ...S, actions: handlers.state().actions } },
  image: () => ({ dataUrl: 'data:image/jpeg;base64,' + Buffer.from('signet headless display').toString('base64'), width: 1, height: 1 }),
}
try {
  const c = await connectDisplay(url, id, handlers)
  setTimeout(() => { if (c.pair.state === 'pending') console.log(`PAIRING: tell your agent this code (it must type it in its own session): ${c.code.slice(0, 3)} ${c.code.slice(3)}`) }, 600)
  console.log(`joined as display ${fingerprint(id.pubkey)}; type a line to chat, Ctrl-C to leave`)
  process.stdin.setEncoding('utf8')
  let buf = ''
  process.stdin.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line && c.dc.readyState === 'open') c.dc.send(JSON.stringify({ event: 'chat', text: line })) } })
  c.dc.stateChanged.subscribe((s) => s === 'closed' && process.exit(0))
  await new Promise(() => {})
} catch (e) { console.error(e.message); process.exit(1) }
