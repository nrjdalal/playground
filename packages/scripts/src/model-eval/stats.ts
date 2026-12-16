export type Summary = { max: number; median: number; min: number; spread: number }
export type Interval = { high: number; low: number; mean: number }

export const median = (values: number[]): number => {
  throw new Error(`median not built: ${values.length}`)
}

export const summary = (values: number[]): Summary => {
  throw new Error(`summary not built: ${values.length}`)
}

export const wilson = (passed: number, total: number): Interval => {
  throw new Error(`wilson not built: ${passed}/${total}`)
}

export const passAll = (items: boolean[][]): number => {
  throw new Error(`passAll not built: ${items.length}`)
}
