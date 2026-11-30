# Trace of a real first pairing (2026-11-30)

A brand-new agent key and a brand-new browser key (real Chrome 158, incognito), `SIGNET_TRACE=1`. Nothing edited
except long hex shortened by the viewer. Reproduce: `SIGNET_TRACE=1 maw signet start`, open the printed URL.

## Server side
```
━━ OFFER   room 6e322d2d   display -> agent   (HTTP POST /signal)
   signed text : signet:offer:6e322d2d:fb550a4c2880a87aff3b8411f5dca4255db62912f8f4c7bfa1eb4ecbad9aad39:W-J7I-jWnBhhbgYz:2026-11-30T05:04:46.474Z
   signature   : xZH-_nMogmpE_vfHz8Cq0xI-JJ-CNZyEx4taabRD6Shvzx_-ZRv46qfzA_nKaJOBGuGLiQbd3VlOOT2Qpf4-Aw
   claims key  : 03a8c9c7ef55fd775be2f09d04d3673db1a32e0fdfa715731bb74378b0d53589
   sdp         : 587 bytes | a=fingerprint:sha-256 D8:FA:F7:39:E1:D0:16… | 1 ICE candidates
   verify
     1 ✓ shape       sdp, nonce, at, pubkey, sig present
     2 ✓ fresh       signed 0s ago (window 300s)
     3 ✓ signature   ed25519 over the signed text, with the claimed key
     4 ✓ authorized  not listed, but this room was opened with --pair: it will be enrolled
     5 ✓ nonce       never seen before (replay check)
05:04:46 room 6e322d2d enrolled display 03a8c9c7ef55fd77
05:04:46 room 6e322d2d pc connecting
   room marked used (single-use)
━━ ANSWER  room 6e322d2d   agent -> display
   signed text : signet:answer:6e322d2d:52ee2ac1b6168a9cbe4ea71f13fb5a0c48ab667625ef749019c8dd141965d714:W-J7I-jWnBhhbgYz:2026-11-30T05:04:46.550Z
   signature   : ed98Xw4hbriLuma8w6IW0CZn__HltLfDH1WB0zjrAmiGcSio4bOLxKzz1sNkeRVghB6cc7Reppw4fAP05XnRAw
   agent key   : f72f0e309e418dfe0cf710e665388569226166d1713ea078016e6b5b9bef53ea   (the display must match this to the key pinned in its URL #fragment)
   sdp         : 1121 bytes | a=fingerprint:sha-256 C4:13:5B:E7:C0:B3:F6… | 6 ICE candidates
05:04:46 room 6e322d2d pc connected
05:04:46 room 6e322d2d datachannel open
━━ P2P     room 6e322d2d   WebRTC DataChannel open: signaling is finished, the server is no longer in the data path
   [datachannel] display -> agent   {"event":"chat","text":"hello agent, can you hear me?"}
   [datachannel] agent -> display   {"id":"fa43a1de","method":"act","params":{"action":"say","args":{"text":"I hear you. Pairing worked and this is the signed channel."}}}
   [datachannel] display -> agent   {"id":"fa43a1de","result":{"count":0,"theme":"day","note":"","color":"#e5484d","chat":[{"from":"you","text":"hello agent, can you hear me?","at":"2026… (+393)
   [datachannel] agent -> display   {"id":"0b884b72","method":"act","params":{"action":"increment","args":{}}}
   [datachannel] display -> agent   {"id":"0b884b72","result":{"count":1,"theme":"day","note":"","color":"#e5484d","chat":[{"from":"you","text":"hello agent, can you hear me?","at":"2026… (+393)
```

## Browser side (the page's Protocol log card)
```
12:04:46 PM i keys
this display key 03a8c9c7ef55fd775be2f09d04d3673db1a32e0fdfa715731bb74378b0d53589
agent key pinned from the URL #fragment f72f0e309e418dfe0cf710e665388569226166d1713ea078016e6b5b9bef53ea
pairing link: this display key will be enrolled by the agent
12:04:46 PM → OFFER signed by this display
signed text: signet:offer:6e322d2d:fb550a4c2880a87aff3b8411f5dca4255db62912f8f4c7bfa1eb4ecbad9aad39:W-J7I-jWnBhhbgYz:2026-11-30T05:04:46.474Z
signature:   xZH-_nMogmpE_vfHz8Cq0xI-JJ-CNZyEx4taabRD6Shvzx_-ZRv46qfzA_nKaJOBGuGLiQbd3VlOOT2Qpf4-Aw
sdp: 587 bytes, carries the DTLS fingerprint; its sha256 is inside the signed text
12:04:46 PM → POST /signal
room token + the signed offer above
12:04:46 PM ← ANSWER signed by the agent
signed text: signet:answer:6e322d2d:52ee2ac1b616…:W-J7I-jWnBhhbgYz:2026-11-30T05:04:46.550Z
signature:   ed98Xw4hbriLuma8w6IW0CZn__HltLfDH1WB0zjrAmiGcSio4bOLxKzz1sNkeRVghB6cc7Reppw4fAP05XnRAw
agent key:   f72f0e309e418dfe0cf710e665388569226166d1713ea078016e6b5b9bef53ea
12:04:46 PM ✓ answer verified
agent key matches the pinned key, answers THIS offer's nonce, signature valid
12:04:46 PM ✓ P2P DataChannel open
signaling is finished; from here the data goes peer to peer, encrypted by DTLS (the fingerprint we signed)
12:04:47 PM → chat -> agent
hello agent, can you hear me?
12:04:48 PM ← agent asks: act
{"action":"say","args":{"text":"I hear you. Pairing worked and this is the signed channel."}}
12:04:48 PM ← agent asks: act
{"action":"increment","args":{}}```

## What the agent's inbox received
```
[
  {
    "at": "2026-11-30T05:04:47.585Z",
    "from": "03a8c9c7ef55fd77",
    "room": "6e322d2d",
    "text": "hello agent, can you hear me?"
  }
]
```
