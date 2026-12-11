import {
  base64url,
  boxBytes,
  type BoxKey,
  boxKeySchema,
  keyIdOf,
  type PairKey,
  pairKeySchema,
} from "@packages/message"

// This browser's key for writes from Yard: an ECDSA P-256 pair made with WebCrypto, its private half non-extractable, so it signs here and nowhere else, kept in IndexedDB with its public half, which pairing sends to the Mac.
// Beside it, its box key: an ECDH P-256 pair, its private half non-extractable too, whose public half the signing key signs, so the Mac can seal answers to it; a record kept before the box key has none.

type Box = { key: BoxKey; sig: string }

type Stored = {
  box?: Box & { privateKey: CryptoKey }
  privateKey: CryptoKey
  publicKey: PairKey
}

export type BrowserKey = { box?: Box; fingerprint: string; id: string; publicKey: PairKey }

// What a pair request sends the Mac: the signing key's public half, and its box key with the signing key's signature over it.
export type PairBody = { box: BoxKey; boxSig: string; key: PairKey }

const DB = "playground-remote"
const STORE = "keys"
const SLOT = "browser"

const request = <T>(run: (store: IDBObjectStore) => IDBRequest<T>, mode: IDBTransactionMode) =>
  new Promise<T>((resolve, reject) => {
    const open = indexedDB.open(DB, 1)
    open.onupgradeneeded = () => open.result.createObjectStore(STORE)
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const done = run(db.transaction(STORE, mode).objectStore(STORE))
      done.onsuccess = () => {
        db.close()
        resolve(done.result)
      }
      done.onerror = () => {
        db.close()
        reject(done.error)
      }
    }
  })

const named = async (stored: Stored): Promise<BrowserKey> => ({
  ...(await keyIdOf(stored.publicKey)),
  ...(stored.box && { box: { key: stored.box.key, sig: stored.box.sig } }),
  publicKey: stored.publicKey,
})

// The query that reads this browser's key, shared by Settings' Remote and the writes a hosted page offers, so a Pair shows the composer at once.
export const BROWSER_KEY = ["remote", "browser"] as const

// The key this browser keeps, or null before one is made.
export async function readBrowserKey(): Promise<BrowserKey | null> {
  const stored = await request<Stored | undefined>((store) => store.get(SLOT), "readonly")
  return stored ? named(stored) : null
}

// What signs this browser's writes from Yard: the kept key's id and its private half, which signs here alone, or null before one is made.
export async function readBrowserSigner(): Promise<{ id: string; privateKey: CryptoKey } | null> {
  const stored = await request<Stored | undefined>((store) => store.get(SLOT), "readonly")
  return stored ? { id: (await keyIdOf(stored.publicKey)).id, privateKey: stored.privateKey } : null
}

// The private half of this browser's box key, which opens the answers the Mac sealed to it, or null with none kept.
export async function readBrowserBox(): Promise<CryptoKey | null> {
  const stored = await request<Stored | undefined>((store) => store.get(SLOT), "readonly")
  return stored?.box?.privateKey ?? null
}

// Sends this browser's key and its box key to the Mac as a pair request, making a fresh pair only while it keeps none or one with no box key, so a request sent again carries the same keys and one Pair upgrades an old record. The fingerprint it gives is this browser's own, never the one the hosted hub passed back, and a Mac that received another key is refused, so a key the hosted side swapped in never reads as this one.
export async function pairBrowser({
  make = makeBrowserKey,
  read = readBrowserKey,
  send,
}: {
  make?: () => Promise<BrowserKey & { box: Box }>
  read?: () => Promise<BrowserKey | null>
  send: (body: PairBody) => Promise<string>
}): Promise<BrowserKey> {
  const kept = await read()
  const key = kept?.box ? { ...kept, box: kept.box } : await make()
  const received = await send({ box: key.box.key, boxSig: key.box.sig, key: key.publicKey })
  if (received !== key.fingerprint)
    throw new Error(
      `Your Mac received another key (${received}, not this browser's ${key.fingerprint}). Approve nothing, and pair again.`,
    )
  return key
}

// Makes this browser's key and its box key, the box key signed by the key, in place of any it kept, and keeps them.
export async function makeBrowserKey(): Promise<BrowserKey & { box: Box }> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ])
  const boxPair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits",
  ])
  const publicKey = pairKeySchema.parse(await crypto.subtle.exportKey("jwk", pair.publicKey))
  const box = boxKeySchema.parse(await crypto.subtle.exportKey("jwk", boxPair.publicKey))
  const sig = base64url(
    await crypto.subtle.sign({ hash: "SHA-256", name: "ECDSA" }, pair.privateKey, boxBytes(box)),
  )
  const stored: Stored = {
    box: { key: box, privateKey: boxPair.privateKey, sig },
    privateKey: pair.privateKey,
    publicKey,
  }
  await request((store) => store.put(stored, SLOT), "readwrite")
  return { ...(await named(stored)), box: { key: box, sig } }
}
