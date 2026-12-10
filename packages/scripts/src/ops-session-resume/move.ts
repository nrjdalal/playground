export const PRIORITY_MOVE = "priority-move.json"

export type Mover = { account: string; composer: boolean; limitResetsAt?: string; name: string }
export type Room = { email: string; fullUntil?: string; room: boolean }
export type Move = { from: string; name: string; to: string }
export type MovePlan = {
  asks: Move[]
  moves: Move[]
  waits: { account: string; names: string[]; until: string }[]
}
export type Run = (argv: string[]) => Promise<{ code: number; out: string }>

export function movePlan(_sessions: Mover[], _accounts: Room[], _now: Date): MovePlan {
  throw new Error("not built")
}

export function resumeCommand(_record: string, _to: string): string | null {
  throw new Error("not built")
}

export async function runMoves(
  _moves: Move[],
  _deps: {
    data: string
    dryRun: boolean
    record: (name: string) => Promise<string>
    repo: string
    run: Run
  },
): Promise<string[]> {
  throw new Error("not built")
}
