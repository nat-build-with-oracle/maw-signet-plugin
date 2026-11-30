// authorized displays: like ssh authorized_keys. Read on every check, so `maw signet authorize` needs no restart.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { isHex64 } from './sign.mjs'

export const defaultAuthFile = () => process.env.SIGNET_AUTH_FILE || join(homedir(), '.config', 'signet', 'authorized.json')

export function listAuthorized(path = defaultAuthFile()) {
  if (!existsSync(path)) return []
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return [] }
}
export const authorizedSet = (path) => new Set(listAuthorized(path).map((e) => e.pubkey))

function save(path, list) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(list, null, 2), { mode: 0o600 })
  chmodSync(path, 0o600)
}
export function authorize(pubkey, label = '', path = defaultAuthFile()) {
  if (!isHex64(pubkey)) throw new Error('pubkey must be 64 hex chars (raw ed25519)')
  const list = listAuthorized(path)
  if (list.some((e) => e.pubkey === pubkey)) return { added: false }
  list.push({ pubkey, label, addedAt: new Date().toISOString() })
  save(path, list)
  return { added: true }
}
export function revoke(pubkeyOrPrefix, path = defaultAuthFile()) {
  const list = listAuthorized(path)
  const keep = list.filter((e) => !(e.pubkey === pubkeyOrPrefix || (pubkeyOrPrefix.length >= 8 && e.pubkey.startsWith(pubkeyOrPrefix))))
  save(path, keep)
  return { removed: list.length - keep.length }
}
