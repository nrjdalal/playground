import type { Context } from "./tick"

export type Get = (url: string) => Promise<unknown>

export type Watch = { authors?: string[]; get?: Get; sources?: string[] }

export const modelWatch =
  (_watch: Watch = {}) =>
  async (_ctx: Context): Promise<void> => {
    throw new Error("model-watch is not built yet")
  }
