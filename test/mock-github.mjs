// Minimal GitHub issues API (create issue, list/post comments, patch) so the GitHub transport is tested offline.
import http from 'node:http'
export function startMockGithub(port) {
  const issues = new Map() // number -> {state, comments:[{id,body}]}
  let nextIssue = 1, nextComment = 1000
  const srv = http.createServer(async (req, res) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end() }
    let b = ''; for await (const c of req) b += c
    const body = b ? JSON.parse(b) : {}
    const m = req.url.match(/^\/repos\/([^/]+\/[^/]+)\/issues(?:\/(\d+))?(\/comments)?/)
    const send = (code, o, extra = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...cors, ...extra }); res.end(JSON.stringify(o)) }
    if (!m) return send(404, {})
    const [, , num, comments] = m
    if (req.method === 'POST' && !num) { const n = nextIssue++; issues.set(n, { state: 'open', title: body.title, comments: [] }); return send(201, { number: n }) }
    const issue = issues.get(Number(num)); if (!issue) return send(404, {})
    if (req.method === 'PATCH') { issue.state = body.state; return send(200, { number: Number(num), state: issue.state }) }
    if (comments && req.method === 'POST') { const c = { id: nextComment++, body: body.body }; issue.comments.push(c); return send(201, c) }
    if (comments && req.method === 'GET') { const etag = `"${issue.comments.length}"`; if (req.headers['if-none-match'] === etag) { res.writeHead(304, cors); return res.end() } return send(200, issue.comments, { etag }) }
    send(404, {})
  })
  return new Promise((r) => srv.listen(port, '127.0.0.1', () => r({ issues, close: () => srv.close() })))
}
