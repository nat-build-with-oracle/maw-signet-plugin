// signet core: Ed25519 identity + purpose-prefixed signed messages.
// Key format is herdr-federation's (src/identity.ts): raw 32-byte public key as hex,
// signatures base64url, fingerprint = first 16 hex chars. One fleet identity serves both.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign as edSign, verify as edVerify } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const WINDOW_MS = 5 * 60 * 1000
const SPKI_PREFIX = Buffer.from('302a300506032b6570', 'hex') // ed25519 SPKI header; + 0x03 0x21 0x00 + 32 raw bytes
const rawFromSpki = (der) => der.subarray(der.length - 32)
const publicKeyFromRaw = (raw) => createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from([0x03, 0x21, 0x00]), raw]), format: 'der', type: 'spki' })

export const fingerprint = (pubkeyHex) => pubkeyHex.slice(0, 16)
export const sha256hex = (s) => createHash('sha256').update(s).digest('hex')
export const newNonce = () => randomBytes(12).toString('base64url')
export const isHex64 = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)

export const defaultKeyFile = () => process.env.SIGNET_KEY_FILE || join(homedir(), '.config', 'signet', 'identity.json')

/** Load the keypair, or create one (chmod 600) on first use. */
export function openIdentity(path = defaultKeyFile(), { create = true } = {}) {
  if (existsSync(path)) {
    const s = JSON.parse(readFileSync(path, 'utf8'))
    return { pubkey: s.pubkey, privatePem: s.privateKey, path, created: false }
  }
  if (!create) throw new Error(`no identity at ${path} (run: maw signet key new)`)
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pubkey = rawFromSpki(publicKey.export({ type: 'spki', format: 'der' })).toString('hex')
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify({ pubkey, privateKey: privatePem, createdAt: new Date().toISOString() }, null, 2), { mode: 0o600 })
  chmodSync(path, 0o600)
  return { pubkey, privatePem, path, created: true }
}

export const sign = (identity, message) => edSign(null, Buffer.from(message), createPrivateKey(identity.privatePem)).toString('base64url')

/** Never throws: a malformed key or signature is just false. */
export function verify(message, signature, pubkeyHex) {
  try {
    if (!isHex64(pubkeyHex)) return false
    return edVerify(null, Buffer.from(message), publicKeyFromRaw(Buffer.from(pubkeyHex, 'hex')), Buffer.from(signature, 'base64url'))
  } catch { return false }
}

// ---- purpose-prefixed messages. The purpose is part of the signed bytes, so an offer
// signature can never be replayed as an answer, an action, or anything else.
export const offerMessage = ({ room, sdp, nonce, at }) => `signet:offer:${room}:${sha256hex(sdp)}:${nonce}:${at}`
export const answerMessage = ({ room, sdp, offerNonce, at }) => `signet:answer:${room}:${sha256hex(sdp)}:${offerNonce}:${at}`
export const pairMessage = ({ room, pubkey, nonce, at }) => `signet:pair:${room}:${pubkey}:${nonce}:${at}`

// ---- pairing code (short authentication string). Both ends compute it independently from the two public keys
// and the offer nonce; the human carries it from the display to the agent. If anything in the middle swapped a key,
// the two codes differ and the pairing fails.
export function pairCode({ room, agentPub, displayPub, nonce }) {
  const h = createHash('sha256').update(`signet:pair-code:${room}:${agentPub}:${displayPub}:${nonce}`).digest()
  return String(h.readUInt32BE(0) % 1_000_000).padStart(6, '0')
}
export const fmtCode = (c) => `${c.slice(0, 3)} ${c.slice(3)}`
export const normCode = (s) => String(s ?? '').replace(/\D/g, '')

/** Remembers nonces for twice the window, so a replay inside the window is caught. */
export class NonceCache {
  #seen = new Map()
  /** returns false if the nonce was already used */
  use(nonce, now = Date.now()) {
    for (const [n, t] of this.#seen) if (now - t > 2 * WINDOW_MS) this.#seen.delete(n)
    if (this.#seen.has(nonce)) return false
    this.#seen.set(nonce, now)
    return true
  }
}

export class SignError extends Error { constructor(code, msg) { super(msg || code); this.code = code } }

/**
 * Verify a signed offer. Throws SignError(code) with one of:
 * bad_shape, stale, replay, unauthorized, bad_signature. Returns the verified pubkey.
 */
export function verifyOffer(env, { room, authorized, nonces, allowEnroll = false, now = Date.now(), steps = [] }) {
  const step = (label, ok, detail) => { steps.push({ n: steps.length + 1, label, ok, detail }); return ok }
  const { sdp, nonce, at, pubkey, sig } = env || {}
  if (!step('shape', typeof sdp === 'string' && typeof nonce === 'string' && typeof at === 'string' && typeof sig === 'string' && isHex64(pubkey), 'sdp, nonce, at, pubkey, sig present'))
    throw new SignError('bad_shape', 'offer needs sdp, nonce, at, pubkey, sig')
  const age = Math.abs(now - Date.parse(at))
  if (!step('fresh', Number.isFinite(age) && age <= WINDOW_MS, `signed ${Math.round(age / 100) / 10}s ago (window ${WINDOW_MS / 1000}s)`))
    throw new SignError('stale', `signed ${Math.round(age / 1000)}s ago, window is ${WINDOW_MS / 1000}s`)
  if (!step('signature', verify(offerMessage({ room, sdp, nonce, at }), sig, pubkey), 'ed25519 over the signed text, with the claimed key'))
    throw new SignError('bad_signature', 'signature does not match the offered key and sdp')
  const known = authorized.has(pubkey)
  if (!step('authorized', known || allowEnroll, known ? 'key is in authorized.json' : allowEnroll ? 'not listed, but this room was opened with --pair: it will be enrolled' : `key ${fingerprint(pubkey)} is not authorized (pair it first)`))
    throw new SignError('unauthorized', `key ${fingerprint(pubkey)} is not authorized (pair it first)`)
  if (!step('nonce', nonces.use(nonce, now), 'never seen before (replay check)')) throw new SignError('replay', 'nonce already used')
  return pubkey
}
