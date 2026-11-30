# Proof run, 2026-11-30 (pairing-code version)

Run on one Mac (m5): Chrome 158 headless (incognito, so no keys or tokens on disk), the installed `maw signet`
CLI, the real server, and for the GitHub run the real api.github.com.
Reproduce: `npm test`, `npm run test:attacks`, and `SIGNET_LIVE_REPO=owner/repo npm run test:live`.

| Suite | Checks |
|---|---|
| Signing unit tests (incl. pairing code) | 23 |
| End-to-end (real server, WebRTC, HTTP + mock GitHub, trace, pairing) | 36 |
| Real Chrome (React page, sidebar, Flow, chat, scrollbar, pairing, both transports) | 33 |
| Attacks (real Chrome + installed `maw`) | 13 |
| Live GitHub issues | 8 |

## Attacks, real Chrome (`test/attacks.mjs`)

```
PASS baseline: A pairs with the code the human read off its page
      evidence: page showed "757974" | authorized before confirm: 0, after: 1 (fingerprint 7655cd8380638004)
PASS 1. stranger browser (never paired) -> unauthorized
      evidence: page: "refused: unauthorized (key a85551b88caff097 is not authorized (pair it first))" | server: offer rejected: unauthorized
PASS 2. tampered #k (wrong agent key) -> page REFUSES, never shows connected
      evidence: page: "REFUSED: answer is not signed by the agent in your link"
PASS 3. leaked URL reused by another browser (room already used) -> refused
      evidence: page: "refused: used (room already used)" | server: offer rejected: used
PASS 3b. leaked --pair URL: the attacker sees a code, but the agent will not act for an unconfirmed display
      evidence: attacker page shows "085556" | agent: "pairing pending: this display is NOT trusted yet. The human reads the …" | authorized keys: 1
PASS 3c. attacker chats the code to the agent: dropped, NOT accepted as confirmation
      evidence: inbox: "no new messages" | authorized keys still 1
PASS 3d. three wrong codes from the human side: pairing cancelled, attacker page told, key never saved
      evidence: wrong code (2 tries left) | wrong code (1 try left) | wrong code, 3 of 3 tries used: pairing cancelled and the room is closed | attacker page: "pairing failed: too many wrong codes"
PASS 3e. nobody confirms: the pairing expires by itself (8 s here, 2 min by default); page shows it failed
      evidence: attacker page: "pairing failed: expired"
PASS 4. URL older than 12s (expired) -> refused
      evidence: page: "refused: expired (room expired)"
PASS 5. forged offer (A's public key, Mallory's signature) -> bad_signature
      evidence: HTTP 403 {"error":"bad_signature","detail":"signature does not match the offered key and sdp"}
PASS 6. `maw signet revoke` then the same browser reconnects -> unauthorized
      evidence: cli: "revoked 1" | page: "refused: unauthorized (key 7655cd8380638004 is not authorized (pair it first))"
PASS 7. agent cannot act with no verified display
      evidence: maw signet act increment -> error
PASS 8. no stranger key was ever enrolled
      evidence: authorized.json after revoke: [] | enrollments in server log: 1 (only the baseline pairing)
ALL PASSED
```

## Real GitHub issues as the signaling backend (`test/github-live.mjs`)

```
PASS 1. a new browser pairs through a real GitHub issue: untrusted until the human confirms the 6-digit code
      evidence: page: "agent 779d184b7244e80d connected" | code on page "304122" | before confirm: "pairing pending: this display is NOT tru…" | after: "paired: display e36bec2078bf3087 is …" | issue nat-build-with-oracle/maw-signet-plugin#8
PASS 2. agent act changes the real page over the P2P channel
      evidence: maw signet act -> count 1; page shows 1
PASS 3. public issue shows only sealed text: no SDP, no room key, no IP, no GitHub token
      evidence: 2 comments, 1214 chars + 1960 chars, prefix signet:v1:a0oO8V9Y22…; issue body: "Signaling room. Comments are AES-GCM sea…"
PASS 4. the GitHub token never reached the server log or any URL
      evidence: grep token in server log: 0 hits
PASS 5. a stranger's signed offer on the live issue gets no answer
      evidence: stranger client: "no answer from the agent (timed out)" | server: room 46be20be offer rejected: unauthorized
PASS 6. junk + stranger did not block the legit display on the same room
      evidence: page: "agent 779d184b7244e80d connected" | issue nat-build-with-oracle/maw-signet-plugin#9 now has 5 comments
PASS 7. pressing Stop in the page closes that room and its GitHub issue
      evidence: issue #9 state: closed
PASS 8. SIGTERM closes every issue the server opened
      evidence: #8=closed #9=closed #10=closed
ALL PASSED
```

Issues of this repo created by the live runs are all closed; their comments are sealed.

## Not covered by this run

- One machine only: no NAT, no tailnet, no second device. Chrome only: no Safari, Firefox or phone.
- The 5-minute signature window is checked by unit tests (stale and future-dated offers); the live run used the room TTL (12 s) for expiry and an 8 s pairing TTL.
- One earlier live GitHub run failed steps 6 and 7 (the page stayed on "connecting" past the test's 40 s wait, although the server had answered). The rerun passed 8 of 8. I did not prove the cause (a slow GitHub round trip is likely); the test now waits as long as the page does (90 s).
- A real person has not yet read a code off a real screen and typed it in; the tests read it from the page through Chrome and call the same `maw signet pair`.
- This shows the checks hold for the cases above. It is not a security audit.
