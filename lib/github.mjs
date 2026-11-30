// GitHub issues as the signaling backend. One issue = one room. Offer and answer travel as
// issue comments, AES-GCM encrypted with a key that lives only in the URL fragment, so a
// public repo shows nothing readable and strangers' comments simply fail to decrypt.
// Free, serverless, no Cloudflare. The DataChannel carries everything after signaling.
import { execFileSync } from 'node:child_process'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

export const PREFIX = 'signet:v1:'
export const API = () => (process.env.SIGNET_GH_API || 'https://api.github.com').replace(/\/$/, '')

export function ghToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN
  try { return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim() } catch { return '' }
}

const b64u = (b) => Buffer.from(b).toString('base64url')
/** AES-256-GCM. Output = b64url(iv(12) | ciphertext | tag(16)) — same layout WebCrypto produces (tag appended). */
export function seal(obj, keyB64u) {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', Buffer.from(keyB64u, 'base64url'), iv)
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()])
  return PREFIX + b64u(Buffer.concat([iv, ct, c.getAuthTag()]))
}
/** returns the object, or null when the body is not ours / not for this key / tampered */
export function open(body, keyB64u) {
  try {
    if (typeof body !== 'string' || !body.startsWith(PREFIX)) return null
    const raw = Buffer.from(body.slice(PREFIX.length).trim(), 'base64url')
    const d = createDecipheriv('aes-256-gcm', Buffer.from(keyB64u, 'base64url'), raw.subarray(0, 12))
    d.setAuthTag(raw.subarray(raw.length - 16))
    return JSON.parse(Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString('utf8'))
  } catch { return null }
}
export const newRoomKey = () => b64u(randomBytes(32))

async function gh(method, path, body, headers = {}) {
  const r = await fetch(API() + path, {
    method,
    headers: { accept: 'application/vnd.github+json', 'content-type': 'application/json', 'x-github-api-version': '2022-11-28', authorization: `Bearer ${ghToken()}`, ...headers },
    body: body ? JSON.stringify(body) : undefined,
  })
  return r
}
export async function createIssue(repo, title, body) {
  const r = await gh('POST', `/repos/${repo}/issues`, { title, body })
  if (!r.ok) throw new Error(`create issue ${repo}: ${r.status} ${await r.text()}`)
  const j = await r.json(); return j.number
}
export async function postComment(repo, issue, text) {
  const r = await gh('POST', `/repos/${repo}/issues/${issue}/comments`, { body: text })
  if (!r.ok) throw new Error(`post comment: ${r.status}`)
}
export async function closeIssue(repo, issue) {
  await gh('PATCH', `/repos/${repo}/issues/${issue}`, { state: 'closed', state_reason: 'completed' }).catch(() => {})
}

/** Poll an issue's comments. ETag makes unchanged polls free (304 does not count against the quota). */
export function pollComments(repo, issue, onComment, { every = 2000 } = {}) {
  let etag = '', seen = new Set(), stopped = false, timer
  const tick = async () => {
    if (stopped) return
    try {
      const r = await gh('GET', `/repos/${repo}/issues/${issue}/comments?per_page=100`, null, etag ? { 'if-none-match': etag } : {})
      if (r.status === 200) {
        etag = r.headers.get('etag') || ''
        for (const c of await r.json()) if (!seen.has(c.id)) { seen.add(c.id); await onComment(c) }
      }
    } catch (e) { console.error('poll error', e.message) }
    if (!stopped) timer = setTimeout(tick, every)
  }
  tick()
  return () => { stopped = true; clearTimeout(timer) }
}
