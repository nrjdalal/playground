#!/usr/bin/env -S bun --no-env-file
export type Row = {
  base: string
  code: number
  draft: boolean
  head: string
  last: string
  lastUrl: string
  merge: string
  n: number
  repo: string
  rollup: string | null
  scored: boolean
  tested: boolean
  threads: number
  title: string
  updated: string
}

export type Board = {
  merged: { mergedAt: string; n: number; repo: string }[]
  rows: Row[]
  ship: { at: string; name: string; url: string } | null
}

export const codeOf = (_files: { lines: number; path: string }[]): number => -1

export const rowOf = (_node: Record<string, any>): Row => {
  throw new Error("not built")
}
