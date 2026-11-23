"use client"

import {
  PROGRESS_STATES,
  type ProgressFault,
  type ProgressItem,
  type ProgressState,
} from "@packages/config/inbox"
import { uiSpec, type UiObject } from "@packages/config/ui-spec"
import { Component, type ReactNode } from "react"

import { StatusIcon } from "@/components/dashboard/worker-light"
import { ProgressBlock } from "@/components/progress-block"
import { statusIcon } from "@/lib/status-icons"

// The fenced block's language an Inbox card draws from the fixed catalog in @packages/config/ui-spec.
export const UI_LANGUAGE = "ui"

// The reason a block that parsed but threw while drawing gives, the error's own words staying out of the card.
export const DRAW_FAILED = "the block failed to draw"

const STATES = `${PROGRESS_STATES.slice(0, -1).join(", ")} or ${PROGRESS_STATES.at(-1)}`

// Pure: why a progress block's line does not read, in one line, as bun run ask's refusal names it (progressRefusal) without its how-to.
export function progressReason(fault: ProgressFault): string {
  if (fault.kind === "empty") return "the progress block holds no line"
  if (fault.kind === "fields") return `line ${fault.line} holds ${fault.count} fields, not 4 or 5`
  if (fault.kind === "percent") return `line ${fault.line} has a percent outside 0 to 100`
  return `line ${fault.line} has the state "${fault.state}", not ${STATES}`
}

// A block that cannot draw shows as written, with one muted line under it saying why, so a card is never blank.
export function ShownAsCode({ children, reason }: { children: ReactNode; reason: string }) {
  return (
    <>
      {children}
      <div className="text-muted-foreground -mt-2 mb-3 text-xs">{`Shown as code: ${reason}`}</div>
    </>
  )
}

// A block that throws while drawing shows its fallback, the code as written, with the reason under it.
export class UiBoundary extends Component<
  { children: ReactNode; fallback: ReactNode },
  { failed: boolean }
> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render(): ReactNode {
    if (!this.state.failed) return this.props.children
    return <ShownAsCode reason={DRAW_FAILED}>{this.props.fallback}</ShownAsCode>
  }
}

const isProgressState = (state: string | undefined): state is ProgressState =>
  PROGRESS_STATES.some((known) => known === state)

// A ui progress line as the shorthand reads it: what's going on is its words, an unknown state is none, and a line at 100 with none reads as done.
const progressItem = (item: Extract<UiObject, { type: "progress" }>["items"][number]) => {
  const state = isProgressState(item.state) ? item.state : item.percent === 100 ? "done" : null
  return {
    eta: item.eta ?? "",
    name: item.name,
    percent: item.percent,
    ...(state && { state }),
    text: item.on,
  } satisfies ProgressItem
}

// A steps list: one row a step, its status's icon from the one map (StatusIcon), its label, and its status in muted words at the right, so a phone reads it with no hover.
function StepsBlock({ steps }: { steps: Extract<UiObject, { type: "steps" }>["steps"] }) {
  return (
    <ol className="my-3 flex flex-col gap-2 rounded-md border p-3 text-xs" data-language="ui">
      {steps.map((step, index) => (
        <li className="flex items-center gap-2" key={index}>
          <StatusIcon state={step.status} />
          <span className="min-w-0 wrap-anywhere">{step.label}</span>
          <span className="text-muted-foreground ml-auto shrink-0">
            {statusIcon(step.status).label}
          </span>
        </li>
      ))}
    </ol>
  )
}

function UiSpecView({ spec }: { spec: UiObject }) {
  if (spec.type === "progress") return <ProgressBlock items={spec.items.map(progressItem)} />
  return <StepsBlock steps={spec.steps} />
}

// A ui fenced block drawn from the catalog, or its fallback, the code as written, with the reason it failed uiSpec or threw while drawing.
export function UiBlock({ fallback, text }: { fallback: ReactNode; text: string }) {
  const parsed = uiSpec(text)
  if ("reason" in parsed) return <ShownAsCode reason={parsed.reason}>{fallback}</ShownAsCode>
  return (
    <UiBoundary fallback={fallback}>
      <UiSpecView spec={parsed.spec} />
    </UiBoundary>
  )
}
