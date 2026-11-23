// Red-first skeleton: the ship marker's API, built in the next commit.
import type { Run } from "./merge"

export type Marker = { machine: string; since: string; version: string }
const todo = (): never => {
  throw new Error("not built yet")
}
export const thisMachine = (): string => todo()
export const shipNowSeenPath = (): string => todo()
export const readShipNowSeen = async (_path: string): Promise<number[]> => todo()
export const markShipNowSeen = async (_path: string, _numbers: number[]): Promise<void> => todo()
export const shipHold = async (_run: Run, _repo: string, _now: number): Promise<string | null> =>
  todo()
export const freeze = async (
  _run: Run,
  _repo: string,
  _version: string,
  _at: { machine: string; now: number; path: string; shipper: string },
): Promise<{ refusal: string } | { kept: boolean; line: string }> => todo()
export const unfreeze = async (
  _run: Run,
  _repo: string,
  _at: { machine: string; path: string },
): Promise<{ freeze: string; marker: string }> => todo()
