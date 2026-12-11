import { base64url, openAnswer, RELAY_PREFIX, SEALED_TYPE, signedBytes } from "@packages/message"

// On the hosted build, the dashboard's writes go to the owner's Mac as frames this browser's paired key signs: the hub carries each to the Mac, which runs it only once the signature checks out there. Each answer the Mac sealed to this browser's box key is opened here, so the hub carries bytes it cannot read.

export type Signer = { id: string; privateKey: CryptoKey }

const READS = new Set(["GET", "HEAD", "OPTIONS"])

const refuse = (message: string) =>
  Response.json({ error: { code: "FORBIDDEN", message } }, { status: 403 })

// What a sealed answer this browser cannot open reads as: its key was lost, or another browser paired since.
export const PAIR_AGAIN = "Pair this browser again in Settings, under Remote"

// The statuses a Response takes with no body.
const NO_BODY = new Set([101, 204, 205, 304])

// The Mac's answer as its route gave it: one sealed to this browser's box key opened under the path the Mac sealed it for, its outer status kept; any other passed on as it came.
async function opened(
  response: Response,
  path: string,
  box: () => Promise<CryptoKey | null>,
): Promise<Response> {
  if (response.headers.get("content-type") !== SEALED_TYPE) return response
  try {
    const key = await box()
    if (!key) return refuse(PAIR_AGAIN)
    const sealed = new Uint8Array(await response.arrayBuffer())
    const { body, headers } = await openAnswer(key, path, sealed)
    return new Response(NO_BODY.has(response.status) ? null : body, {
      headers,
      status: response.status,
    })
  } catch {
    return refuse(PAIR_AGAIN)
  }
}

// A fetch for the hosted dashboard's client: a read goes as it was, and each answer, a write's too, is opened when the Mac sealed it; a POST is signed over its path below the relay's prefix, its body and the owner's login, and sent to the hub's write route as one frame; any other write, or one from a browser with no key, is refused here and sends nothing.
export function signedFetch({
  base,
  box,
  login,
  send = fetch,
  signer,
}: {
  base: string
  // the private half of this browser's box key, or null with none
  box: () => Promise<CryptoKey | null>
  login: () => Promise<string>
  send?: typeof fetch
  signer: () => Promise<Signer | null>
}): typeof fetch {
  const relay = `${base}${RELAY_PREFIX}`
  const prefix = new URL(relay).pathname
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    // the path below the relay's prefix, its query kept, as the hub hands it to the Mac
    const below = `${url.pathname.startsWith(`${prefix}/`) ? url.pathname.slice(prefix.length) : url.pathname}${url.search}`
    if (READS.has(request.method)) return opened(await send(request), below, box)
    if (request.method !== "POST") return refuse("Send it on the Mac")
    const key = await signer()
    if (!key)
      return refuse("Pair this browser with your Mac in Settings, under Remote, to send from Yard")
    const frame = {
      at: new Date().toISOString(),
      body: await request.text(),
      id: crypto.randomUUID(),
      keyId: key.id,
      login: await login(),
      method: "POST",
      path: below,
    }
    const sig = await crypto.subtle.sign(
      { hash: "SHA-256", name: "ECDSA" },
      key.privateKey,
      await signedBytes(frame),
    )
    const answer = await send(`${relay}/write`, {
      body: JSON.stringify({ ...frame, sig: base64url(sig), type: "write" }),
      credentials: "include",
      headers: { "content-type": "application/json" },
      method: "POST",
    })
    return opened(answer, below, box)
  }) as typeof fetch
}
