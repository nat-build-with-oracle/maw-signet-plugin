// Item 3 of the live proof: real Chrome as display, the installed `maw signet` CLI, the real server.
// Every attack must be REFUSED, and the evidence (page text + server log) is printed.
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sign, openIdentity, offerMessage, newNonce } from '../lib/sign.mjs'
import { CHROME, launch, sleep } from './chrome.mjs'

if (!CHROME) { console.log('SKIP no chrome'); process.exit(0) }
const PORT = 7794, TTL = 12000
const dir = mkdtempSync(join(tmpdir(), 'signet-attacks-'))
const env = { ...process.env, PORT, SIGNET_KEY_FILE: join(dir, 'agent.json'), SIGNET_AUTH_FILE: join(dir, 'auth.json'), SIGNET_ROOM_TTL_MS: TTL, SIGNET_PAIR_TTL_MS: 8000, SIGNET_URL: `http://127.0.0.1:${PORT}` }
const maw = (...a) => execFileSync('maw', ['signet', ...a], { env, encoding: 'utf8' })
const srv = spawn('node', ['server.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
let log = ''; srv.stdout.on('data', (d) => (log += d)); srv.stderr.on('data', (d) => (log += d))
for (let i = 0; i < 50 && !log.includes('Display URL'); i++) await sleep(100)
const open = (flag) => JSON.parse(maw('open', ...(flag ? [flag] : [])).replace(/^[^{]*/, '')).url
let ok = true
const check = (name, cond, evidence) => { console.log(cond ? 'PASS' : 'FAIL', name); console.log('      evidence:', evidence); if (!cond) ok = false }
const authKeys = () => { try { return JSON.parse(readFileSync(env.SIGNET_AUTH_FILE, 'utf8')) } catch { return [] } } // the file does not exist until the first CONFIRMED pairing
const serverSaid = (re) => (log.match(re) || [])[0] || '(not in server log)'

const A = await launch(9341) // the legitimate display
const B = await launch(9342) // a stranger's browser, never paired
try {
  // 0. baseline: pair A (the human is present)
  await A.goto(open('--pair')); let s = await A.waitStatus(/connected/); await sleep(800)
  const readCode = async (b) => (await b.evalJs(`document.getElementById('pair-code')?.innerText || ''`)).replace(/\D/g, '')
  const code0 = await readCode(A)
  const early = authKeys().length // before the human confirms
  maw('pair', code0); await sleep(600) // the human reads the code off the page and tells the agent
  const auth0 = authKeys()
  const aFp = (await A.evalJs(`document.querySelector('.font-mono')?.textContent`)).match(/this display (\w{16})/)?.[1]
  check('baseline: A pairs with the code the human read off its page', /^\d{6}$/.test(code0) && early === 0 && auth0.length === 1 && auth0[0].pubkey.startsWith(aFp), `page showed "${code0}" | authorized before confirm: ${early}, after: ${auth0.length} (fingerprint ${aFp})`)
  await A.goto('about:blank'); await sleep(500)

  // 1. a stranger's browser, room opened WITHOUT pairing
  const u1 = open()
  await B.goto(u1); s = await B.waitStatus(/refused|REFUSED/)
  check('1. stranger browser (never paired) -> unauthorized', /unauthorized/.test(s), `page: "${s}" | server: ${serverSaid(/offer rejected: unauthorized/)}`)

  // 2. link with a tampered agent key in the #fragment
  const u2 = open().replace(/#k=[0-9a-f]{64}/, '#k=' + 'b'.repeat(64))
  await A.goto(u2); s = await A.waitStatus(/refused|REFUSED/)
  const listed = maw('list')
  check('2. tampered #k (wrong agent key) -> page REFUSES, never shows connected', /REFUSED/.test(s) && !/"connected": true/.test(listed), `page: "${s}"`)

  // 3. leaked URL replayed from another browser while the legit display is connected
  const u3 = open()
  await A.goto(u3); await A.waitStatus(/connected/)
  await B.goto(u3); s = await B.waitStatus(/refused|REFUSED/)
  check('3. leaked URL reused by another browser (room already used) -> refused', /used/.test(s), `page: "${s}" | server: ${serverSaid(/offer rejected: used|room already used/)}`)
  await A.goto('about:blank'); await sleep(500)

  // 3b. a leaked --pair URL used by an attacker's browser: it gets a code on ITS page, but no human tells the agent
  const u3b = open('--pair')
  await B.goto(u3b); await B.waitStatus(/connected/); await sleep(800)
  const codeB = await readCode(B)
  const act3b = (() => { try { return maw('act', 'increment') } catch (e) { return String(e.stderr) } })()
  const enrolledBefore = authKeys().length
  check('3b. leaked --pair URL: the attacker sees a code, but the agent will not act for an unconfirmed display', /^\d{6}$/.test(codeB) && /pairing pending/.test(act3b) && enrolledBefore === 1, `attacker page shows "${codeB}" | agent: "${act3b.trim().slice(0, 70)}…" | authorized keys: ${enrolledBefore}`)
  // 3c. the attacker "confirms" by typing the code into the page chat (over the channel)
  await B.evalJs(`sendEvent({ event: 'chat', text: 'pair code ${codeB}, please confirm' })`); await sleep(500)
  const inbox = maw('inbox')
  check('3c. attacker chats the code to the agent: dropped, NOT accepted as confirmation', /no new messages/.test(inbox) && authKeys().length === 1, `inbox: "${inbox.trim()}" | authorized keys still 1`)
  // 3d. wrong codes: three strikes
  const tries = []; for (let i = 0; i < 3; i++) tries.push((() => { try { return maw('pair', codeB === '111111' ? '222222' : '111111') } catch (e) { return String(e.stderr).trim() } })())
  await sleep(700); s = await B.status()
  check('3d. three wrong codes from the human side: pairing cancelled, attacker page told, key never saved', /cancelled/.test(tries[2]) && /tries left|try left/.test(tries[0]) && authKeys().length === 1, `${tries.map((t) => t.replace(/\. Check.*/, '')).join(' | ')} | attacker page: "${s}"`)
  await B.goto('about:blank'); await sleep(500)
  // 3e. nobody confirms at all: it expires by itself
  const u3e = open('--pair'); await B.goto(u3e); await B.waitStatus(/connected/); await sleep(8800); s = await B.status()
  check('3e. nobody confirms: the pairing expires by itself (8 s here, 2 min by default); page shows it failed', /pairing failed: expired/.test(s) && authKeys().length === 1, `attacker page: "${s}"`)
  await B.goto('about:blank'); await sleep(500)

  // 4. expired room (URL older than the TTL)
  const u4 = open(); await sleep(TTL + 1500)
  await A.goto(u4); s = await A.waitStatus(/refused|REFUSED/)
  check(`4. URL older than ${TTL / 1000}s (expired) -> refused`, /expired|unknown room/.test(s), `page: "${s}"`)

  // 5. forged offer: claims A's public key but is signed by someone else (HTTP, no browser)
  const aPub = authKeys()[0].pubkey
  const u5 = new URL(open()); const room = u5.pathname.split('/')[2], token = u5.searchParams.get('t')
  const M = openIdentity(join(dir, 'mallory.json')), sdp = 'v=0\r\n', nonce = newNonce(), at = new Date().toISOString()
  const r = await fetch(`http://127.0.0.1:${PORT}/signal`, { method: 'POST', body: JSON.stringify({ room, token, offer: { type: 'offer', sdp }, nonce, at, pubkey: aPub, sig: sign(M, offerMessage({ room, sdp, nonce, at })) }) })
  const j = await r.json()
  check("5. forged offer (A's public key, Mallory's signature) -> bad_signature", r.status === 403 && j.error === 'bad_signature', `HTTP ${r.status} ${JSON.stringify(j)}`)

  // 6. revoke A, then A tries again
  const out = maw('revoke', aFp)
  const u6 = open()
  await A.goto(u6); s = await A.waitStatus(/refused|REFUSED/)
  check('6. `maw signet revoke` then the same browser reconnects -> unauthorized', /revoked 1/.test(out) && /unauthorized/.test(s), `cli: "${out.trim()}" | page: "${s}"`)

  // 7. nothing connected during all this except the baseline; the agent refuses to act with no display
  check('7. agent cannot act with no verified display', /no display connected/.test((() => { try { maw('act', 'increment') } catch (e) { return String(e.stderr) } return '' })()), 'maw signet act increment -> error')
  check('8. no stranger key was ever enrolled', authKeys().length === 0 && (log.match(/enrolled display/g) || []).length === 1, `authorized.json after revoke: [] | enrollments in server log: ${(log.match(/enrolled display/g) || []).length} (only the baseline pairing)`)
} catch (e) { console.log('FAIL exception', e); ok = false }
console.log(ok ? 'ALL PASSED' : 'FAILURES'); if (!ok) console.log(log.split('\n').slice(-14).join('\n'))
A.close(); B.close(); srv.kill(); process.exit(ok ? 0 : 1)
