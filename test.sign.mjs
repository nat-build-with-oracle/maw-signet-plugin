import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pairCode, fmtCode, normCode, NonceCache, WINDOW_MS, SignError, answerMessage, offerMessage, openIdentity, sign, verify, verifyOffer, fingerprint, newNonce } from './lib/sign.mjs'

let pass = 0, fail = 0
const t = (name, fn) => { try { fn(); console.log('PASS', name); pass++ } catch (e) { console.log('FAIL', name, '-', e.message); fail++ } }
const dir = mkdtempSync(join(tmpdir(), 'signet-'))
const A = openIdentity(join(dir, 'a.json')), B = openIdentity(join(dir, 'b.json')), M = openIdentity(join(dir, 'mallory.json'))
const room = 'r1', sdp = 'v=0\r\na=fingerprint:sha-256 AA:BB\r\n'
const mk = (id, over = {}) => { const e = { sdp, nonce: newNonce(), at: new Date().toISOString(), pubkey: id.pubkey, ...over }; e.sig = sign(id, offerMessage({ room, ...e })); return e }
const ctx = (extra = {}) => ({ room, authorized: new Set([B.pubkey]), nonces: new NonceCache(), ...extra })
const code = (fn) => { try { fn(); return 'ok' } catch (e) { return e instanceof SignError ? e.code : 'other:' + e.message } }

t('key file is created once and reloaded identical', () => { const again = openIdentity(join(dir, 'a.json')); assert.equal(again.pubkey, A.pubkey); assert.equal(again.created, false) })
t('pubkey is 64 hex and fingerprint is 16', () => { assert.match(A.pubkey, /^[0-9a-f]{64}$/); assert.equal(fingerprint(A.pubkey).length, 16) })
t('sign/verify roundtrip', () => assert.ok(verify('hello', sign(A, 'hello'), A.pubkey)))
t('wrong key does not verify', () => assert.equal(verify('hello', sign(A, 'hello'), B.pubkey), false))
t('tampered message does not verify', () => assert.equal(verify('hellO', sign(A, 'hello'), A.pubkey), false))
t('malformed key/signature never throws', () => { assert.equal(verify('x', 'zzz', 'nothex'), false); assert.equal(verify('x', '', A.pubkey), false) })
t('valid offer from authorized key accepted', () => assert.equal(verifyOffer(mk(B), ctx()), B.pubkey))
t('forged offer (signed by mallory, claims B) rejected', () => { const e = mk(M, { pubkey: B.pubkey }); assert.equal(code(() => verifyOffer(e, ctx())), 'bad_signature') })
t('stranger with a valid signature is unauthorized', () => assert.equal(code(() => verifyOffer(mk(M), ctx())), 'unauthorized'))
t('enrollment mode lets a new key in', () => assert.equal(verifyOffer(mk(M), ctx({ allowEnroll: true })), M.pubkey))
t('swapped SDP (MITM fingerprint) rejected', () => { const e = mk(B); e.sdp = sdp.replace('AA:BB', 'EV:IL'); assert.equal(code(() => verifyOffer(e, ctx())), 'bad_signature') })
t('replayed offer rejected', () => { const c = ctx(), e = mk(B); verifyOffer(e, c); assert.equal(code(() => verifyOffer(e, c)), 'replay') })
t('expired offer rejected', () => { const e = mk(B, { at: new Date(Date.now() - WINDOW_MS - 1000).toISOString() }); assert.equal(code(() => verifyOffer(e, ctx())), 'stale') })
t('future-dated offer rejected', () => { const e = mk(B, { at: new Date(Date.now() + WINDOW_MS + 1000).toISOString() }); assert.equal(code(() => verifyOffer(e, ctx())), 'stale') })
t('offer for another room rejected', () => assert.equal(code(() => verifyOffer(mk(B), ctx({ room: 'r2' }))), 'bad_signature'))
t('offer signature cannot be replayed as an answer', () => { const e = mk(B); assert.equal(verify(answerMessage({ room, sdp, offerNonce: e.nonce, at: e.at }), e.sig, B.pubkey), false) })
t('bad shape rejected', () => assert.equal(code(() => verifyOffer({ sdp: 1 }, ctx())), 'bad_shape'))
t('nonce cache forgets after 2 windows', () => { const n = new NonceCache(); assert.ok(n.use('x', 0)); assert.ok(!n.use('x', 1000)); assert.ok(n.use('x', 2 * WINDOW_MS + 1)) })
const pc = { room: 'r1', agentPub: A.pubkey, displayPub: B.pubkey, nonce: 'n1' }
t('pairing code: 6 digits, deterministic', () => { assert.match(pairCode(pc), /^\d{6}$/); assert.equal(pairCode(pc), pairCode({ ...pc })) })
t('pairing code changes if ANY input changes (room, either key, nonce)', () => { const c = pairCode(pc); for (const k of [{ room: 'r2' }, { agentPub: M.pubkey }, { displayPub: M.pubkey }, { nonce: 'n2' }]) assert.notEqual(pairCode({ ...pc, ...k }), c, JSON.stringify(Object.keys(k))) })
t('pairing code: a swapped agent key (man in the middle) gives a different code', () => assert.notEqual(pairCode({ ...pc, agentPub: M.pubkey }), pairCode(pc)))
t('pairing code spreads over the range (no obvious bias)', () => { const seen = new Set(); for (let i = 0; i < 400; i++) seen.add(pairCode({ ...pc, nonce: 'x' + i })); assert.ok(seen.size > 380) })
t('fmtCode / normCode round trip', () => { assert.equal(fmtCode('482913'), '482 913'); assert.equal(normCode(' 482-913 '), '482913') })
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
