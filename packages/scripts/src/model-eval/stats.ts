export type Summary = { max: number; median: number; min: number; spread: number }
export type Interval = { high: number; low: number; mean: number }

// 95% two-sided
const Z = 1.96

export const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

// Pure: min, max, median and spread = (max - min) / median, the owner's "no outliers" figure.
export const summary = (values: number[]): Summary => {
  const mid = median(values)
  const min = Math.min(...values)
  const max = Math.max(...values)
  return { max, median: mid, min, spread: mid ? (max - min) / mid : 0 }
}

// Pure: the share passed with its Wilson score interval, which stays inside 0 to 1 at small counts.
export const wilson = (passed: number, total: number): Interval => {
  if (!total) return { high: 0, low: 0, mean: 0 }
  const mean = passed / total
  const z2 = Z * Z
  const scale = 1 + z2 / total
  const center = (mean + z2 / (2 * total)) / scale
  const half = (Z * Math.sqrt((mean * (1 - mean)) / total + z2 / (4 * total * total))) / scale
  return { high: Math.min(1, center + half), low: Math.max(0, center - half), mean }
}

// Pure: pass^k, the share of items that passed on every one of their passes.
export const passAll = (items: boolean[][]): number =>
  items.length ? items.filter((passes) => passes.every(Boolean)).length / items.length : 0
