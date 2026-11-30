# webrtc-mcp-poc

An AI agent reads and controls a web page over a WebRTC DataChannel, through MCP tools.
One process, one dependency (`werift`), no cloud account, no database.

```
agent (Claude Code) --MCP over HTTP--> poc.mjs --WebRTC DataChannel (P2P, DTLS)--> display page (any browser tab)
                                         |  also serves the page and the one-shot signaling POST
```

## Quick start

```bash
npm install
npm start          # prints the MCP endpoint and a one-time display URL
claude mcp add --transport http display http://127.0.0.1:7788/mcp
```

Open the printed `Display URL` in a browser. The bar turns green ("agent connected").
Then ask the agent to call `display_state`, `display_act`, `display_image`.

`npm test` runs an end-to-end check with no browser (token rules, WebRTC act/state).

## Tools

| Tool | What it does |
|---|---|
| `display_open` | new room, returns a one-time URL (5 min) |
| `display_list` | rooms and connection state |
| `display_state` | page state as JSON plus the actions the page declares |
| `display_snapshot` | accessibility-style tree with refs |
| `display_image` | one JPEG frame of the canvas, in 16 KB chunks |
| `display_act` | run a page-declared action (no eval, no raw clicks) |

## Security model

- The token in the URL is single-use and expires in 5 minutes; the page strips it from the address bar after use.
- The page declares its own actions. Anything else is refused (`undeclared action`).
- The display shows "agent connected" and a Stop button.
- Server binds `127.0.0.1` by default. For other devices set `HOST` to a tailnet address.
  There is no auth beyond the room token, so do not bind a public address.

## Where to host the signaling (free, no Cloudflare)

Signaling is one `POST /signal`, so any host that runs Node works:

- **Your own box on the tailnet (default choice):** `HOST=<tailscale-ip> npm start`, or `tailscale serve 7788`. Phones and TVs on the tailnet open the URL. Free, private.
- **Any free Node host** (Fly.io, Render, a spare VM). Same code, no changes.
- **No server at all:** swap `/signal` for copy-paste or QR of the SDP blobs. Not built here.

Without TURN, a display and the agent must reach each other directly (same LAN or tailnet).
Add `iceServers` in `poc.mjs` and `display.html` for STUN/TURN.

## Limits (it is a POC)

- Non-trickle ICE, one DataChannel, JSON only.
- Image is a canvas capture of the demo page, not a full-page screenshot.
- Rooms live in memory and vanish on restart.
