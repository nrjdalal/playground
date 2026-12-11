import type { BoxKey } from "./index"

export const SEALED_TYPE = "application/vnd.playground.sealed"

export type OpenAnswer = { body: Uint8Array<ArrayBuffer>; headers: Record<string, string> }

export async function sealAnswer(
  _box: BoxKey,
  _path: string,
  _answer: OpenAnswer,
): Promise<Uint8Array<ArrayBuffer>> {
  throw new Error("not built")
}

export async function openAnswer(
  _privateKey: CryptoKey,
  _path: string,
  _sealed: Uint8Array,
): Promise<OpenAnswer> {
  throw new Error("not built")
}
