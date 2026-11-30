# Proof run, 2026-11-30

Run on one Mac (m5): Chrome 158 headless (incognito, so no keys or tokens on disk), the installed `maw signet`
CLI, the real server, and for the GitHub run the real api.github.com.
Reproduce with `npm run test:attacks` and `SIGNET_LIVE_REPO=owner/repo npm run test:live`.

## Attacks, real Chrome (`test/attacks.mjs`): 8 of 8 refused as expected

```
PASS baseline: A pairs and connects
      page: "agent da21989faf5c2be4 connected" | authorized.json has 1 key, fingerprint 4c0e63ecce18d577
PASS 1. stranger browser (never paired) -> unauthorized
      page: "refused: unauthorized (key b06cbb1dff2f59ad is not authorized (pair it first))" | server: offer rejected: unauthorized
PASS 2. tampered #k (wrong agent key) -> page REFUSES, never shows connected
      page: "REFUSED: answer is not signed by the agent in your link"
PASS 3. leaked URL reused by another browser (room already used) -> refused
      page: "refused: used (room already used)" | server: offer rejected: used
PASS 4. URL older than 12s (expired) -> refused
      page: "refused: expired (room expired)"
PASS 5. forged offer (A's public key, Mallory's signature) -> bad_signature
      HTTP 403 {"error":"bad_signature","detail":"signature does not match the offered key and sdp"}
PASS 6. `maw signet revoke` then the same browser reconnects -> unauthorized
      cli: "revoked 1" | page: "refused: unauthorized (key 4c0e63ecce18d577 is not authorized (pair it first))"
PASS 7. agent cannot act with no verified display
PASS 8. the stranger key was never enrolled
      authorized.json after revoke: [] | enrollments in server log: 1 (only the baseline pairing)
```

## Real GitHub issues as the signaling backend (`test/github-live.mjs`): 8 of 8

```
PASS 1. browser pairs and connects through a real GitHub issue        issue #2
PASS 2. agent act changes the real page over the P2P channel          maw signet act -> count 1; page shows 1
PASS 3. public issue shows only sealed text: no SDP, no room key, no IP, no GitHub token
        2 comments, 1214 chars + 1960 chars, prefix signet:v1:…
PASS 4. the GitHub token never reached the server log or any URL      0 hits
PASS 5. a stranger's signed offer on the live issue gets no answer    server: offer rejected: unauthorized
PASS 6. junk + stranger did not block the legit display on the same room   issue #3, 5 comments
PASS 7. pressing Stop in the page closes that room and its GitHub issue     #3 closed
PASS 8. SIGTERM closes every issue the server opened                  #2=closed #3=closed #4=closed
```

Issues #2, #3 and #4 of this repo are the real runs; all closed, comments sealed.

## Not covered by this run

- One machine only: no NAT, no tailnet, no second device.
- Chrome only: no Safari, Firefox or phone.
- The 5-minute signature window is checked by unit tests (stale and future-dated offers); the live run used the room TTL (12 s) for expiry.
- This shows the checks hold for the cases above. It is not a security audit.
