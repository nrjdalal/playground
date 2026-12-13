export type Listener = { name: string; pid: number }

export const listenersOf = (_out: string): Listener[] => {
  throw new Error("loopback-check: not written yet")
}

export const verdictOf = (_listeners: Listener[]): { code: number; lines: string[] } => {
  throw new Error("loopback-check: not written yet")
}

export const stackPids = (_input: {
  extra: number[]
  proxy: number | undefined
  ps: string
  routes: { pid: number }[]
}): number[] => {
  throw new Error("loopback-check: not written yet")
}
