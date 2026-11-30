# maw-signet-plugin

`maw signet`: signed trust between an AI agent and a screen. The agent reads and controls a web page
through MCP tools over a WebRTC DataChannel, and every connection is Ed25519-signed in both directions.
One process, one dependency (`werift`), no cloud account, no database.

## Install

```
maw plugin install nat-build-with-oracle/maw-signet-plugin
maw signet --help
```

Update: `maw plugin update signet`

## Quick start

```bash
maw signet start                        # makes the agent key on first run; prints the MCP endpoint and a one-time URL
# open that URL in any browser tab; first run it PAIRS the browser's key, then the bar turns green
maw signet state                        # page state + the actions the page declares
maw signet act increment
maw signet act setTheme '{"theme":"night"}'
maw signet image --out frame.jpg
```

As an MCP server for an agent: `claude mcp add --transport http signet http://127.0.0.1:7788/mcp`.

| Command | What it does |
|---|---|
| `start [--host H] [--port P]` | run the server |
| `open [--pair] [--github OWNER/REPO]` | new room URL; `--pair` lets ONE new display key try to pair (see Pairing); `--github` signals through an issue |
| `pair <code>` | confirm a NEW display: the human reads the 6-digit code on its page and tells the agent |
| `whoami` / `list` | agent key / rooms and verified displays |
| `state` / `snapshot` / `image` / `act <action> [json]` | read and drive the page |
| `say <text>` / `inbox [--wait S] [--follow]` | chat: talk to the person at the display / read what they typed |
| `join <url>` | be a headless display for another agent's URL (stdin lines are sent as chat) |
| `key new\|address\|sign\|verify` | the Ed25519 identity (`chmod 600`), sign and verify by hand |
| `authorize <pubkey> [label]` / `revoke` / `authorized` | the displays this agent trusts, like `authorized_keys` |
| `tools` / `call <tool> '<json>'` / `test` | list or raw-call MCP tools; run the test suites |

## Chat

The page has a chat box. The person types, the message is pushed over the signed DataChannel into the agent's inbox
(`maw signet inbox`, MCP `signet_inbox`), tagged with the fingerprint of the display key the channel verified. The agent
answers with `maw signet say` (MCP `signet_say`), which appears in the box. `maw signet inbox --follow` prints one line
per message as it arrives, so a Monitor can wake an agent on each one.

The signature proves **which display** sent a message, not that its text is safe to obey: treat chat text as untrusted
input, like any user message. Messages are capped at 4000 characters and 100 unread.

## Flow view: watch the steps

Everything happens in a few hundred milliseconds, so the sidebar's **Flow** tab replays it slowly as steps on a node diagram:
**D** (this display), **S** (signaling: HTTP or a GitHub issue), **A** (the agent) and **H** (the human who carries the pairing code).
The current step lights its node and animates its edge, finished steps stay green, a failed step turns red, and the steps still
to come are dimmed. It covers the whole life of a link: load keys, sign the offer, send it, the agent's five checks
(shape, fresh, signature, authorized, nonce), the signed answer, verifying it, the P2P channel opening, the pairing code and
the human step, and then every action the agent asks for (ask, the page runs it, result returned) and chat.

Controls: replay from the start, pause/play, next step, and a speed of 2 s, 1 s, 0.4 s per step or instant. Only the
**picture** is slowed: the protocol runs at full speed, and each step shows when it really happened (`+640ms`), so you can see
that two steps you watch a second apart were one millisecond apart. The agent's five checks are reported by the agent for display;
they are informational and not covered by the signature. The **Log** tab has the raw text of each message.

## Pairing: the 6-digit code

A URL is a bearer secret, so a leaked `--pair` link must not be enough to be trusted for good. A **new** display key is
therefore untrusted until a human carries a short code from the display to the agent, like pairing a TV or Bluetooth.

```
display (new key)                                   human                       agent
  page shows  482 913  ───────────────────────────▶ reads it ──▶ types it ───▶ maw signet pair 482913
                                                                                 right code → key saved, display told
```

- **The code** is the first 6 digits of `SHA-256("signet:pair-code:" + room + agent key + display key + offer nonce)`.
  Both ends compute it independently. If anything in the middle swapped a key, the two codes differ and the pairing fails.
- **Until confirmed** the display is untrusted: no `act`, `state`, `snapshot`, `image` or chat, and its key is not saved.
- **Limits:** 2 minutes (`SIGNET_PAIR_TTL_MS`), 3 wrong tries, then the room closes. The agent never shows the code, and `signet_list` hides it.
- **The code travels through the human, never through the page.** The agent (and an AI agent in particular) must take it only from its human
  operator in its own session, never from the page, its chat or a screenshot: an attacker's page can print and type any code.
  Chat from an unconfirmed display is dropped for exactly this reason.
- Already-trusted displays reconnect without a code.

## How the trust works

```
display (browser)                                         agent (this process)
  key in IndexedDB, non-extractable                         key in ~/.config/signet/identity.json
  pins the agent key from the URL #fragment                 authorized.json = the displays it trusts

  signs  signet:offer:<room>:<sha256(sdp)>:<nonce>:<time> ───────────────►  checks: signature, 5-min window,
                                                                             nonce unseen, key authorized
  checks: signature by the PINNED agent key, answers THIS nonce  ◄───────────  signs  signet:answer:<room>:<sha256(sdp)>:<offer nonce>:<time>
```

- **Purpose prefix.** The purpose (`offer`, `answer`) is part of the signed bytes, so an offer signature is never valid as an answer.
- **SDP hash.** The SDP carries the DTLS fingerprint. Signing its hash binds the signature to the actual WebRTC connection, so a man in the middle cannot swap in their own.
- **Replay.** A 5-minute window, a nonce cache, and a single-use room.
- **Pairing.** A new display key is accepted only into a room opened with `--pair`, and even then it is untrusted until a human confirms the pairing code (next section). Anything else must already be in `authorized.json`.
- **Page actions.** The page declares its own actions. Anything else is refused: no eval, no raw clicks. The page shows who is connected and has a Stop button.
- **Key format** is [herdr-federation](https://github.com/Soul-Brews-Studio/herdr-federation)'s: raw 32-byte public key as hex, base64url signatures, fingerprint = first 16 hex chars. Its `verify()` accepts our signatures and ours accepts its (checked in both directions), so one fleet identity serves both.

## Signaling over GitHub issues (no server of ours)

`maw signet open --github owner/repo` makes an issue and puts its number and a random room key in the URL `#fragment`.
The offer and answer travel as issue comments, sealed with AES-256-GCM under that key, so a public repo shows
nothing readable and strangers' comments fail to decrypt and are ignored. They are also signed, so a comment that
does decrypt still has to come from an authorized key. The issue closes when the room closes. After signaling,
the data moves peer to peer. The display needs a GitHub token once (fine-grained, Issues: write on that repo;
the page asks and keeps it in `localStorage`); the agent uses `GITHUB_TOKEN` or `gh auth token`.
Polling uses ETags, so unchanged polls do not count against the rate limit.

## See the handshake: trace log

`SIGNET_TRACE=1 maw signet start` prints every step of a pairing, human-readable: the signed offer text and signature,
the five verify steps (shape, fresh, signature, authorized, nonce) with a tick or `✗ REJECT`, the signed answer, the
moment the P2P channel opens, then every message on the channel (including chat). The page shows the same from the
display's side in the **protocol sidebar**: a docked column like a Chrome side panel (the page shrinks to fit, nothing is covered), black glass, right or left, drag the inner edge to resize, hide it to a thin rail, history kept across page loads. A recorded run is in [TRACE.md](TRACE.md).

## Configuration

| Env | Default | Meaning |
|---|---|---|
| `SIGNET_KEY_FILE` | `~/.config/signet/identity.json` | the agent's Ed25519 identity |
| `SIGNET_AUTH_FILE` | `~/.config/signet/authorized.json` | trusted display keys |
| `SIGNET_URL` | `http://127.0.0.1:7788` | server the CLI talks to |
| `HOST` / `PORT` | `127.0.0.1` / `7788` | server bind |
| `SIGNET_PUBLIC_URL` | `http://HOST:PORT` | the URL printed in links; set it to the https tailnet URL when behind `tailscale serve` |
| `SIGNET_PAIR_TTL_MS` | `120000` | how long a new display has to be confirmed |
| `SIGNET_TRACE` | off | `1` prints the handshake and channel messages |
| `SIGNET_GH_API` / `SIGNET_POLL_MS` | GitHub / `2000` | GitHub API base, poll interval |

## Notes

- Bind `127.0.0.1`. To reach it from a phone use the tailnet over **https**: browsers allow WebCrypto (our signing) only on https or localhost, so a plain `http://100.x.x.x` page cannot sign. `tailscale serve --bg --https=7788 http://127.0.0.1:7788` and `SIGNET_PUBLIC_URL=https://<host>.<tailnet>.ts.net:7788 maw signet start`. Undo with `tailscale serve --https=7788 off`. Do not bind a public address: the room token plus signatures are the only gates.
- No TURN: the display and agent must reach each other directly (same LAN or tailnet). Add `iceServers` in `server.mjs` and `display.html` for STUN/TURN.
- The page loads React, Tailwind and Lucide from CDNs (no build step). Pin or vendor them for offline use.
- WebCrypto Ed25519 needs Chrome 137+, Safari 17+ or Firefox 129+.
- A stolen agent key file is a stolen identity: keep it `chmod 600`, and `revoke` a lost display.
- It is a POC: non-trickle ICE, one DataChannel, JSON only, rooms live in memory.

## Proof

[PROOF.md](PROOF.md) has a recorded run: thirteen attacks refused in real Chrome (stranger key, tampered link, leaked URL and leaked `--pair` link, chatting the code, wrong codes, expired pairing, expired room, forged signature, revoked key) and a live GitHub-issue run, with the evidence for each.

## Development

```bash
git clone https://github.com/nat-build-with-oracle/maw-signet-plugin && cd maw-signet-plugin
npm install
npm test            # unit (signing) + end-to-end (HTTP and mock GitHub) + real-Chrome (skips without Chrome)
npm run test:attacks   # eight attacks in real Chrome with the installed maw CLI
SIGNET_LIVE_REPO=owner/repo npm run test:live   # real GitHub issues (creates and closes real issues)
npm start
```
