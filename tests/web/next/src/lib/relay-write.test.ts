import { describe, expect, test } from "bun:test"

import {
  boxKeySchema,
  RELAY_PREFIX,
  SEALED_TYPE,
  sealAnswer,
  signedBytes,
} from "../../../../../packages/message/src/index"
import { PAIR_AGAIN, signedFetch } from "../../../../../web/next/src/lib/relay-write"

const BASE = "https://api.yard.example"

// A browser key made for the test alone, its private half never exported, as the hosted web keeps one.
const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
  "sign",
  "verify",
])
const SIGNER = { id: "oKIywvGUpTVTyxMQ3bwIIeQUudfr_CkLMjCE19ECD-U", privateKey: pair.privateKey }

// A send that keeps each request it is handed and answers it as the hub would.
const hub = () => {
  const sent: Request[] = []
  const send = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(new Request(input, init))
    return Response.json({ data: { sent: true } }, { status: 201 })
  }) as typeof fetch
  return { send, sent }
}

// This browser's box key, made for the test alone, whose public half the Mac seals each answer to.
const boxPair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
  "deriveBits",
])
const BOX = boxKeySchema.parse(await crypto.subtle.exportKey("jwk", boxPair.publicKey))

const fetchFor = (
  send: typeof fetch,
  signer: typeof SIGNER | null = SIGNER,
  box: CryptoKey | null = boxPair.privateKey,
) =>
  signedFetch({
    base: BASE,
    box: async () => box,
    login: async () => "fixture-owner",
    send,
    signer: async () => signer,
  })

// A send that answers every request with what the Mac sealed to BOX under path, as the hub carries it.
const sealedHub = async (path: string, status = 200) => {
  const sealed = await sealAnswer(BOX, path, {
    body: new TextEncoder().encode('{"data":"made-up"}'),
    headers: {
      "content-disposition": 'inline; filename="a.json"',
      "content-type": "application/json",
    },
  })
  return (async () =>
    new Response(sealed, {
      headers: { "content-type": SEALED_TYPE },
      status,
    })) as unknown as typeof fetch
}

describe("a write from the hosted dashboard", () => {
  test("goes to the hub's write route as one frame this browser's key signed over its path, body and login", async () => {
    const { send, sent } = hub()
    const body = JSON.stringify({ text: "hello" })
    const answer = await fetchFor(send)(`${BASE}${RELAY_PREFIX}/api/v1/messages`, {
      body,
      headers: { "content-type": "application/json" },
      method: "POST",
    })
    expect(answer.status).toBe(201)
    expect(sent.map((one) => [one.method, one.url, one.credentials])).toEqual([
      ["POST", `${BASE}${RELAY_PREFIX}/write`, "include"],
    ])
    const frame = await sent[0]!.json()
    expect({ ...frame, at: "at", id: "id", sig: "sig" }).toEqual({
      at: "at",
      body,
      id: "id",
      keyId: SIGNER.id,
      login: "fixture-owner",
      method: "POST",
      path: "/api/v1/messages",
      sig: "sig",
      type: "write",
    })
    const verified = await crypto.subtle.verify(
      { hash: "SHA-256", name: "ECDSA" },
      pair.publicKey,
      new Uint8Array(Buffer.from(frame.sig, "base64url")),
      await signedBytes(frame),
    )
    expect(verified).toBe(true)
  })

  test("keeps a write's query in the signed path, and gives each write its own id", async () => {
    const { send, sent } = hub()
    const write = fetchFor(send)
    for (let n = 0; n < 2; n++)
      await write(`${BASE}${RELAY_PREFIX}/api/v1/inbox/abc/answer?from=yard`, {
        body: "{}",
        method: "POST",
      })
    const frames = await Promise.all(sent.map((one) => one.json()))
    expect(frames.map((frame) => frame.path)).toEqual([
      "/api/v1/inbox/abc/answer?from=yard",
      "/api/v1/inbox/abc/answer?from=yard",
    ])
    expect(new Set(frames.map((frame) => frame.id)).size).toBe(2)
  })

  test("a browser with no paired key sends nothing and says where to pair", async () => {
    const { send, sent } = hub()
    const answer = await fetchFor(send, null)(`${BASE}${RELAY_PREFIX}/api/v1/messages`, {
      body: "{}",
      method: "POST",
    })
    expect([answer.status, (await answer.json()).error.message, sent]).toEqual([
      403,
      "Pair this browser with your Mac in Settings, under Remote, to send from Yard",
      [],
    ])
  })

  test("a read goes as it was, unsigned", async () => {
    const { send, sent } = hub()
    await fetchFor(send)(`${BASE}${RELAY_PREFIX}/api/v1/inbox`, { credentials: "include" })
    expect(sent.map((one) => [one.method, one.url, one.headers.get("x-sig")])).toEqual([
      ["GET", `${BASE}${RELAY_PREFIX}/api/v1/inbox`, null],
    ])
  })
})

describe("an answer the Mac sealed to this browser's box key (#3541)", () => {
  test("a read's answer is opened under its path below the relay, its query kept, with the Mac's headers and the outer status", async () => {
    const send = await sealedHub("/api/v1/workers?view=all", 201)
    const answer = await fetchFor(send)(`${BASE}${RELAY_PREFIX}/api/v1/workers?view=all`)
    expect([
      answer.status,
      answer.headers.get("content-type"),
      answer.headers.get("content-disposition"),
      await answer.json(),
    ]).toEqual([201, "application/json", 'inline; filename="a.json"', { data: "made-up" }])
  })

  test("a write's answer is opened under the path it was signed for", async () => {
    const send = await sealedHub("/api/v1/messages", 201)
    const answer = await fetchFor(send)(`${BASE}${RELAY_PREFIX}/api/v1/messages`, {
      body: "{}",
      method: "POST",
    })
    expect([answer.status, await answer.json()]).toEqual([201, { data: "made-up" }])
  })

  test("an answer sealed for another path, to another key, or to a browser that keeps none says to pair again", async () => {
    const other = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
      "deriveBits",
    ])
    const url = `${BASE}${RELAY_PREFIX}/api/v1/workers`
    const answers = [
      await fetchFor(await sealedHub("/api/v1/board"))(url),
      await fetchFor(await sealedHub("/api/v1/workers"), SIGNER, other.privateKey)(url),
      await fetchFor(await sealedHub("/api/v1/workers"), SIGNER, null)(url),
    ]
    for (const answer of answers)
      expect([answer.status, (await answer.json()).error.message]).toEqual([403, PAIR_AGAIN])
  })

  test("a plain answer, the hub's own refusal among them, passes as it came", async () => {
    const send = (async () =>
      Response.json(
        { error: { code: "MAC_OFFLINE", message: "Your Mac is offline" } },
        { status: 503 },
      )) as unknown as typeof fetch
    const answer = await fetchFor(send)(`${BASE}${RELAY_PREFIX}/api/v1/workers`)
    expect([answer.status, (await answer.json()).error.code]).toEqual([503, "MAC_OFFLINE"])
  })
})
