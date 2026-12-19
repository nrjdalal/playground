import type { ToolItem, ToolSchema } from "./tools"

export type Source = { path: string; text: string }
export type SpeedShape = {
  bookChars: number
  chars: number
  outputTokens: number
  prompts: number
  runs: number
}

export const SPEED_SHAPE: SpeedShape = {
  bookChars: 0,
  chars: 0,
  outputTokens: 0,
  prompts: 0,
  runs: 0,
}

export const readTree = async (_repo: string, _sha: string): Promise<Source[]> => {
  throw new Error("not built")
}

export const speedFiles = (_sources: Source[], _shape = SPEED_SHAPE): Record<string, string> => {
  throw new Error("not built")
}

export const toolsFiles = async (_source: {
  items: ToolItem[]
  tools: ToolSchema[]
}): Promise<Record<string, string>> => {
  throw new Error("not built")
}

export const writeSet = async (
  _root: string,
  _suite: string,
  _files: Record<string, string>,
  _source: Record<string, string>,
): Promise<{ path: string; version: string; wrote: boolean }> => {
  throw new Error("not built")
}
