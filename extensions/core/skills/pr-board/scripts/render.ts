#!/usr/bin/env -S bun --no-env-file
import type { Board } from "./fetch"

export type Config = { later: string[]; never: string[]; repos: string[]; zone: string }
export type Card = { links: Record<string, Record<string, string>>; text: string; title: string }

export const width = (_line: string): number => 0

export const square = (_code: number): string => ""

export const build = (
  _board: Board,
  _config: Config,
  _etas: Record<string, string>,
  _now: Date,
): Card => ({ links: {}, text: "", title: "" })

export const refresh = async (
  _next: Card,
  _live: Card,
  _edit: (card: Card) => Promise<void>,
): Promise<"edited" | "unchanged"> => "unchanged"
