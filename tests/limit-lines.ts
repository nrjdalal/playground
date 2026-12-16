// The usage-limit lines Claude Code prints, each with the reset as printed: ops-unstick's LIMIT_LINE (scripts/ops/unstick/run.py) and the Dashboard's RESETS (api/hono/src/lib/dashboard/unstick.ts) are each tested over this one list, so the two readers keep the same forms.
export const LIMIT_LINES = [
  { line: "You've hit your weekly limit · resets Dec 14, 8:30pm", resets: "Dec 14, 8:30pm" },
  { line: "You've hit your weekly limit · resets Oct 20 at 9:30pm", resets: "Oct 20 at 9:30pm" },
  { line: "Usage limit reached · resets 7:30pm", resets: "7:30pm" },
] as const
