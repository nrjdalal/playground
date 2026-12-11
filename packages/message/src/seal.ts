import type { BoxKey } from "./index"

// A relayed answer sealed on the Mac to the paired browser's box key, so the hub carries bytes it cannot read: HPKE base mode in shape (RFC 9180), a fresh ECDH P-256 key per answer, HKDF-SHA256 to an AES-256-GCM key, the answer's path as associated data.

export const SEALED_TYPE = "application/vnd.playground.sealed"

// An answer's headers on RELAY_HEADERS and its body, as the Mac seals them and the browser opens them.
export type OpenAnswer = { body: Uint8Array<ArrayBuffer>; headers: Record<string, string> }

const EC = { name: "ECDH", namedCurve: "P-256" } as const
const INFO = new TextEncoder().encode("playground relay answer v1")
const KEY_BYTES = 65
const IV_BYTES = 12

const aad = (path: string) => new TextEncoder().encode(JSON.stringify(["answer-v1", path]))

// The AES-GCM key the shared secret gives, salted with the sender's raw public key.
async function answerKey(
  privateKey: CryptoKey,
  publicKey: CryptoKey,
  salt: Uint8Array<ArrayBuffer>,
  usage: "decrypt" | "encrypt",
): Promise<CryptoKey> {
  const shared = await crypto.subtle.deriveBits(
    { name: "ECDH", public: publicKey },
    privateKey,
    256,
  )
  const ikm = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"])
  return crypto.subtle.deriveKey(
    { hash: "SHA-256", info: INFO, name: "HKDF", salt },
    ikm,
    { length: 256, name: "AES-GCM" },
    false,
    [usage],
  )
}

// Seals an answer to box under path: the sender's raw public key (65 bytes), then the IV (12), then the ciphertext with its tag. Each answer takes a fresh key, so an IV never repeats under one.
export async function sealAnswer(
  box: BoxKey,
  path: string,
  { body, headers }: OpenAnswer,
): Promise<Uint8Array<ArrayBuffer>> {
  const recipient = await crypto.subtle.importKey("jwk", box, EC, false, [])
  const sender = await crypto.subtle.generateKey(EC, true, ["deriveBits"])
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", sender.publicKey))
  const key = await answerKey(sender.privateKey, recipient, raw, "encrypt")
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const head = new TextEncoder().encode(`${JSON.stringify(headers)}\n`)
  const plain = new Uint8Array(head.length + body.length)
  plain.set(head)
  plain.set(body, head.length)
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ additionalData: aad(path), iv, name: "AES-GCM" }, key, plain),
  )
  const out = new Uint8Array(KEY_BYTES + IV_BYTES + sealed.length)
  out.set(raw)
  out.set(iv, KEY_BYTES)
  out.set(sealed, KEY_BYTES + IV_BYTES)
  return out
}

// Opens what sealAnswer made for path with the box key's private half; throws on any other key, path or byte.
export async function openAnswer(
  privateKey: CryptoKey,
  path: string,
  sealed: Uint8Array,
): Promise<OpenAnswer> {
  const raw = sealed.slice(0, KEY_BYTES)
  const sender = await crypto.subtle.importKey("raw", raw, EC, false, [])
  const key = await answerKey(privateKey, sender, raw, "decrypt")
  const plain = new Uint8Array(
    await crypto.subtle.decrypt(
      {
        additionalData: aad(path),
        iv: sealed.slice(KEY_BYTES, KEY_BYTES + IV_BYTES),
        name: "AES-GCM",
      },
      key,
      sealed.slice(KEY_BYTES + IV_BYTES),
    ),
  )
  const end = plain.indexOf(10)
  const headers = JSON.parse(new TextDecoder().decode(plain.slice(0, end))) as Record<
    string,
    string
  >
  return { body: plain.slice(end + 1), headers }
}
