// Drive real Chrome over CDP. Incognito: keys and tokens live in memory only, nothing is written to disk.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const CHROME = process.env.CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function launch(port) {
  const proc = spawn(CHROME, ['--headless=new', '--disable-gpu', '--incognito', '--window-size=1280,900', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'signet-chrome-'))}`, `--remote-debugging-port=${port}`, 'about:blank'], { stdio: 'ignore' })
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/json`); break } catch { await sleep(200) } }
  const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page')
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r))
  const pend = new Map(); let id = 0
  ws.onmessage = (e) => { const m = JSON.parse(e.data); pend.get(m.id)?.(m) }
  const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })) })
  const evalJs = async (expr) => (await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.result.value
  const status = () => evalJs(`document.querySelector('.text-white .font-medium')?.textContent || ''`)
  return {
    evalJs, status,
    goto: async (url) => { await cdp('Page.navigate', { url }); await sleep(800) },
    /** wait until the status bar matches re (or ms elapse); returns the last status text */
    waitStatus: async (re, ms = 12000) => { let s = ''; for (let t = 0; t < ms; t += 300) { s = await status(); if (re.test(s)) return s; await sleep(300) } return s },
    shot: async (path) => { const r = await cdp('Page.captureScreenshot', { format: 'png' }); (await import('node:fs')).writeFileSync(path, Buffer.from(r.result.data, 'base64')) },
    close: () => { try { ws.close() } catch {} proc.kill() },
  }
}
export { sleep }
