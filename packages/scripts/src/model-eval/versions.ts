export type RunnerConfig = {
  box: string
  engine: { image: string }
  gate: { load5Max: number; memSlackPct: number; recheckMinutes: number; waitMinutes: number }
  llamaBenchy: { bin: string; commit: string }
  noisyAbove: number
  retries: number
  server: Record<string, string | true>
  speed: {
    cells: { c: number; n: number }[]
    depths: number[]
    outputLen: number
    pp: number
    runs: number
    settleSeconds: number
    tg: number
  }
  throwOut: {
    loadBench: number | null
    loadOver: number
    loadSeconds: number
    throttleMask: string
  }
  tools: {
    concurrency: number
    maxSteps: number
    maxTokens: number
    passes: number
    requestSeconds: number
  }
}

export type Loaded = { hash: string; path: string; version: string }
export type LoadedConfig = Loaded & { config: RunnerConfig }

export const resolveVersion = (names: string[], pin?: string): string => {
  throw new Error(`resolveVersion not built: ${names.length} ${pin}`)
}

export const parsePins = (values: string[]): Record<string, string> => {
  throw new Error(`parsePins not built: ${values.length}`)
}

export const loadConfig = async (root: string, pin?: string): Promise<LoadedConfig> => {
  throw new Error(`loadConfig not built: ${root} ${pin}`)
}

export const loadSet = async (root: string, suite: string, pin?: string): Promise<Loaded> => {
  throw new Error(`loadSet not built: ${root} ${suite} ${pin}`)
}
