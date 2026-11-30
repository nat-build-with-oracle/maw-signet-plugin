// Item 4 of the live proof: REAL api.github.com issues as the signaling backend, real Chrome as the display.
// Opt-in (it creates and closes real issues): SIGNET_LIVE_REPO=owner/repo node test/github-live.mjs
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectDisplay } from '../lib/client.mjs'
import * as github from '../lib/github.mjs'
import { openIdentity } from '../lib/sign.mjs'
import { CHROME, launch, sleep } from './chrome.mjs'

const REPO = process.env.SIGNET_LIVE_REPO
if (!REPO || !CHROME) { console.log('SKIP set SIGNET_LIVE_REPO=owner/repo (and have Chrome)'); process.exit(0) }
const TOKEN = github.ghToken(); if (!TOKEN) { console.log('SKIP no GitHub token'); process.exit(0) }
process.env.GITHUB_TOKEN = TOKEN
const PORT = 7793, dir = mkdtempSync(join(tmpdir(), 'signet-live-'))
const env = { ...process.env, PORT, SIGNET_KEY_FILE: join(dir, 'agent.json'), SIGNET_AUTH_FILE: join(dir, 'auth.json'), SIGNET_URL: `http://127.0.0.1:${PORT}`, SIGNET_POLL_MS: '1500' }
const maw = (...a) => execFileSync('maw', ['signet', ...a], { env, encoding: 'utf8' })
const srv = spawn('node', ['server.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
let log = ''; srv.stdout.on('data', (d) => (log += d)); srv.stderr.on('data', (d) => (log += d))
for (let i = 0; i < 50 && !log.includes('Display URL'); i++) await sleep(100)
const open = (...a) => JSON.parse(maw('open', ...a).replace(/^[^{]*/, '')).url
const api = async (path) => (await fetch(`https://api.github.com${path}`, { headers: { authorization: `Bearer ${TOKEN}`, accept: 'application/vnd.github+json' } })).json()
const roomOf = (url) => new URL(url).pathname.split('/')[2]
const issueOf = (url) => new URLSearchParams(new URL(url).hash.slice(1)).get('i')
let ok = true; const issues = []
const check = (name, cond, evidence) => { console.log(cond ? 'PASS' : 'FAIL', name); console.log('      evidence:', evidence); if (!cond) ok = false }

const A = await launch(9343)
const seed = async (b) => { await b.goto(`http://127.0.0.1:${PORT}/d/none#k=${'a'.repeat(64)}`); await sleep(1500); await b.evalJs(`localStorage.setItem('signet.gh', ${JSON.stringify(TOKEN)})`) } // injected over CDP, in memory (incognito), never in a URL
try {
  await seed(A)
  // 1. pair + connect through a REAL GitHub issue
  const u1 = open('--pair', '--github', REPO); issues.push(issueOf(u1))
  await A.goto(u1); let s = await A.waitStatus(/connected|refused/, 40000); await sleep(1200)
  const code = (await A.evalJs(`document.getElementById('pair-code')?.innerText || ''`)).replace(/\D/g, '') // the human reads it off the page
  const blocked = (() => { try { return maw('act', 'increment', '--room', roomOf(u1)) } catch (e) { return String(e.stderr) } })()
  const paired = maw('pair', code, '--room', roomOf(u1))
  check('1. a new browser pairs through a real GitHub issue: untrusted until the human confirms the 6-digit code', /connected/.test(s) && /^\d{6}$/.test(code) && /pairing pending/.test(blocked) && /paired/.test(paired), `page: "${s}" | code on page "${code}" | before confirm: "${blocked.trim().slice(0, 40)}…" | after: "${paired.trim().slice(0, 36)}…" | issue ${REPO}#${issueOf(u1)}`)
  const act = JSON.parse(maw('act', 'increment', '--room', roomOf(u1)).replace(/^[^{]*/, ''))
  check('2. agent act changes the real page over the P2P channel', act.count === 1 && (await A.evalJs(`document.getElementById('count').textContent`)) === '1', `maw signet act -> count ${act.count}; page shows ${await A.evalJs(`document.getElementById('count').textContent`)}`)

  // 3. what a stranger reading the PUBLIC issue sees
  const cs = await api(`/repos/${REPO}/issues/${issueOf(u1)}/comments`), issue = await api(`/repos/${REPO}/issues/${issueOf(u1)}`)
  const key = new URLSearchParams(new URL(u1).hash.slice(1)).get('e'), all = JSON.stringify([cs, issue])
  check('3. public issue shows only sealed text: no SDP, no room key, no IP, no GitHub token', cs.length === 2 && cs.every((c) => c.body.startsWith('signet:v1:')) && !/v=0|a=fingerprint|candidate|127\.0\.0\.1/.test(all) && !all.includes(key) && !all.includes(TOKEN), `${cs.length} comments, ${cs.map((c) => c.body.length + ' chars').join(' + ')}, prefix ${cs[0].body.slice(0, 20)}…; issue body: "${issue.body.slice(0, 40)}…"`)
  check('4. the GitHub token never reached the server log or any URL', !log.includes(TOKEN) && !u1.includes(TOKEN), 'grep token in server log: 0 hits')

  // 5. stranger + junk on a second live room; the legit browser must still get in afterwards
  await A.goto('about:blank'); await sleep(1000)
  const u2 = open('--github', REPO); issues.push(issueOf(u2)); const i2 = issueOf(u2), key2 = new URLSearchParams(new URL(u2).hash.slice(1)).get('e')
  await github.postComment(REPO, i2, 'hello, I am a stranger posting plain text')
  await github.postComment(REPO, i2, github.seal({ t: 'offer', junk: true }, github.newRoomKey())) // sealed with the wrong key
  const M = openIdentity(join(dir, 'mallory.json'))
  let err; try { await connectDisplay(u2, M, { state() {}, snapshot() {}, act() {}, image() {} }, { timeoutMs: 9000 }) } catch (e) { err = e }
  check("5. a stranger's signed offer on the live issue gets no answer", /timed out/.test(err?.message || ''), `stranger client: "${err?.message}" | server: ${(log.match(/room \w+ offer rejected: unauthorized/) || ['(missing)'])[0]}`)
  await seed(A); await A.goto(u2); s = await A.waitStatus(/connected|refused/, 90000) // the page itself polls GitHub for up to 90 s
  check('6. junk + stranger did not block the legit display on the same room', /connected/.test(s), `page: "${s}" | issue ${REPO}#${i2} now has ${(await api(`/repos/${REPO}/issues/${i2}/comments`)).length} comments`)

  // 7. closing: Stop button closes issue 2; SIGTERM closes any other open one
  const u3 = open('--github', REPO); issues.push(issueOf(u3))
  await A.evalJs(`document.querySelector('[aria-label="Stop agent"]')?.click()`); await sleep(3500)
  check('7. pressing Stop in the page closes that room and its GitHub issue', (await api(`/repos/${REPO}/issues/${i2}`)).state === 'closed', `issue #${i2} state: ${(await api(`/repos/${REPO}/issues/${i2}`)).state}`)
  srv.kill('SIGTERM'); await new Promise((r) => srv.once('exit', r)); await sleep(1500)
  const states = await Promise.all(issues.map(async (n) => `#${n}=${(await api(`/repos/${REPO}/issues/${n}`)).state}`))
  check('8. SIGTERM closes every issue the server opened', states.every((x) => x.endsWith('closed')), states.join(' '))
} catch (e) { console.log('FAIL exception', e); ok = false }
console.log(ok ? 'ALL PASSED' : 'FAILURES'); if (!ok) console.log(log.split('\n').slice(-14).join('\n'))
A.close(); srv.kill(); process.exit(ok ? 0 : 1)
