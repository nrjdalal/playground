# A write from Yard counts only when the paired key signs it

Replaced by [ADR 0054](0054-yard-leaves-playground.md): Yard leaves Playground.

The Yard relay carried the owner's reads alone, so sending from Yard needed a way for this Mac to tell the owner's own click from anything else the hosted side could send. The owner chose a paired key in Inbox #i353: the owner's browser makes an ECDSA P-256 key with WebCrypto, non-extractable and kept in IndexedDB, and the Mac takes a write only when that key signed it. The hosted server forwards each write and holds no key, so trusting the Mac's writes never means trusting the hosted deploy.

## Decision

- **Pairing is a click on the Mac.** The browser sends its public key up the relay as a pair request, which waits in the Mac's memory alone. The Mac's local Settings (Remote) shows it with the key's fingerprint, which the browser shows too, and only the owner's Approve there, a loopback write behind `guardWrites` and the owner rung, pairs it (`api/hono/src/routers/remote.ts`).
- **One key at a time.** The Mac keeps the paired key in its data folder at mode 600 (`api/hono/src/lib/relay/key.ts`). A new pairing replaces the old key, so rotation is a re-pair, and Revoke on the same section removes it.
- **The pairing carries a box key.** Beside its signing key the browser makes an ECDH P-256 key, non-extractable and kept in the same IndexedDB record, for the Mac to seal answers to, and its pair request carries the box key's public half with the signing key's signature over it (`boxBytes` in `@packages/message`). The Mac refuses a pair request whose signature does not verify before the Remote section shows it, so the owner's fingerprint check at Approve covers the box key too, and Approve keeps the box key beside the paired key. A pair request with no box key, from a browser or a hosted hub made before it, pairs as before.
- **The Mac checks before any route runs.** `requireSignedWrite` (`api/hono/src/lib/relay/mac.ts`), beside `requireRelay` and sharing its seen ids, refuses in this order: a frame 30 s old or ahead (`RELAY_MAX_AGE_MS`); an id seen before; a login other than this Mac's token's or the paired key's; a path off the write list; a `keyId` other than the paired key's; a signature that does not verify over the frame's id, time, login, method, path and its body's SHA-256 (`signedBytes` in `@packages/message`). A write that passes keeps its id in the data folder until its frame expires, so a frame sent before a restart is refused after it, and a write whose id cannot be kept runs nothing.
- **The fingerprint is the pairing's control.** The browser shows the fingerprint of its own key, never one the hosted side passed back, and refuses a Mac that received another; the owner approves on the Mac only when the two match. It is the first 64 bits of the key's RFC 7638 thumbprint: a hosted side that swaps in its own key would need one matching those 64 bits, a second-preimage search of about 2^64 hashes, which it can run offline with no time limit, since the browser keeps its key and sends the same one again. 64 bits is accepted because a compromised hosted side can already ask the paired key to sign through its script (the residual row below) at far less cost.
- **The write list is short, and so are the cards it answers.** `RELAY_WRITES` (`api/hono/src/lib/relay/protocol.ts`) holds the composer's send, an Inbox card's answer, Later's schedule and Done's dismiss. An answer, a schedule, a dismiss and a message's reply (`re #iN`) reach only a card whose kind is on `RELAY_ANSWER_KINDS` (`packages/message`, which the hosted web reads too, to offer those answers alone), an allowlist, so an Approve the Mac carries out itself (an extension accept, an apps change, a grant), a delete, a secret and any kind added later stay on the Mac. The Mac reads each card's kind itself before any route runs (`cardsOf`: the path's card, every id a dismiss lists, or every `#iN` a message names), and refuses a card it cannot read and a dismiss that lists no ids.
- **A checked write runs as the owner's own click.** `answerRelay` runs it in process as the one local owner's POST, so the route's owner rung and limits run, and marks that request in memory (`markRelayed`), which `requireTrustedOrigin` and `requireLoopback` take in place of an Origin and a loopback peer. Nothing a network request carries can claim the mark.
- **Every signed write is audited.** For each write whose signature verified, the Mac appends its time, path, the paired key's fingerprint and status, a refused card kind's included and never its body, to the data folder's `remote-audit.jsonl`, which keeps its last 200, and the Remote section shows the last 20. A frame the paired key did not sign leaves no line, so a hosted side cannot crowd the writes that ran out of that list. The hub keeps no body and logs a write's id, path, status and time alone.

## Threat model

| Threat | What stops it |
| --- | --- |
| A network attacker replays a captured write | The id is seen once, kept on disk across a restart, and the 30 s window refuses an old frame. |
| The hosted server forges a write | It holds no private key, and the Mac verifies every signature. |
| The hosted server replays or reorders frames | The id is seen once, kept on disk across a restart, and the 30 s window holds; a drop or a delay shows in the browser as a failed send. |
| The hosted server pairs a key of its own | Pairing takes the owner's Approve on the Mac's loopback dashboard. |
| A stolen or lost device | Revoke on the Mac refuses its next frame; the key is non-extractable, so a copied browser profile carries no usable key. |
| A different GitHub login signs in on Yard | The frame's login must match both the Mac's token's login and the paired key's login. |
| A write aims at a route outside the list | The write list is checked before any route runs, and the route's own rung and limits run after. |
| A relayed answer, Later, Done or reply reaches what the Mac carries out itself | The Mac reads each card's kind and refuses any kind off `RELAY_ANSWER_KINDS`, a new kind included, before any route runs. |
| A network request claims the relay's mark | The mark is a request object `answerRelay` built, held in memory; no header, query or body sets it. |
| **Residual: the hosted web's script is compromised** | The script that holds the key is served by the hosted deploy, so a compromised deploy can ask the key to sign writes on the list while the owner's tab is open, which means messages to sessions in the owner's voice. The short list, the rate limits, the Mac's audit list and Revoke bound it, and nothing here prevents it. The owner accepted this risk in Inbox #i354. |

## Considered options

- **The hosted session as the proof.** A write signed by nothing but the owner's Yard cookie would let any compromise of the hosted server write to the Mac. The key keeps that server out of the trust path.
- **Pairing from the browser alone.** A pair request the browser could complete by itself would let the hosted server pair its own key. The click on the Mac is what makes a pairing the owner's.
