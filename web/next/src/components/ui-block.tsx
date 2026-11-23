"use client"

import type { ProgressFault } from "@packages/config/inbox"
import { Component, type ReactNode } from "react"

export const UI_LANGUAGE = "ui"

export const DRAW_FAILED = "the block failed to draw"

export function progressReason(_fault: ProgressFault): string {
  throw new Error("not built yet")
}

export function ShownAsCode(_props: { children: ReactNode; reason: string }): ReactNode {
  throw new Error("not built yet")
}

export class UiBoundary extends Component<
  { children: ReactNode; fallback: ReactNode },
  { failed: boolean }
> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render(): ReactNode {
    throw new Error("not built yet")
  }
}

export function UiBlock(_props: { fallback: ReactNode; text: string }): ReactNode {
  throw new Error("not built yet")
}
