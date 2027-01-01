import {
  RiKey2Line,
  RiLoginBoxLine,
  RiSafeLine,
  RiStickyNoteLine,
  type RemixiconComponentType,
} from "@remixicon/react"
import { cn } from "cn"

import type { VaultItem, VaultKind } from "@/lib/vault"

export const KINDS: Record<VaultKind, { icon: RemixiconComponentType; many: string; one: string }> =
  {
    login: { icon: RiLoginBoxLine, many: "Logins", one: "Login" },
    key: { icon: RiKey2Line, many: "API keys", one: "API key" },
    note: { icon: RiStickyNoteLine, many: "Notes", one: "Note" },
  }
export const KIND_ORDER = Object.keys(KINDS) as VaultKind[]

const HUES = [
  { fill: "bg-mark-1", text: "text-mark-1" },
  { fill: "bg-mark-2", text: "text-mark-2" },
  { fill: "bg-mark-3", text: "text-mark-3" },
  { fill: "bg-mark-4", text: "text-mark-4" },
  { fill: "bg-mark-5", text: "text-mark-5" },
  { fill: "bg-mark-6", text: "text-mark-6" },
]

// Pure: one colour a service, by its name's first word, so a login and its keys share it.
export const hueOf = (name: string) => {
  const word = name.toLowerCase().split(" ")[0]!
  return HUES[[...word].reduce((sum, letter) => sum + letter.codePointAt(0)!, 0) % HUES.length]!
}

// A login's first letter, or its kind's icon. No site's own icon is fetched, since that would tell the site list to someone else.
export function Mark({ item, large }: { item: VaultItem; large?: boolean }) {
  const computer = item.folder === "This computer"
  const Icon = computer ? RiSafeLine : KINDS[item.kind].icon
  const box = cn(
    "grid flex-none place-items-center rounded-md font-semibold",
    large ? "size-10 text-base" : "size-7 text-xs",
  )
  const icon = <Icon className={large ? "size-5" : "size-4"} />
  const hue = hueOf(item.name)
  if (computer || item.kind === "note")
    return (
      <span aria-hidden className={cn(box, "bg-muted text-muted-foreground")}>
        {icon}
      </span>
    )
  return item.kind === "key" ? (
    <span aria-hidden className={cn(box, "border", hue.text)}>
      {icon}
    </span>
  ) : (
    <span aria-hidden className={cn(box, "text-background", hue.fill)}>
      {[...item.name][0]!.toUpperCase()}
    </span>
  )
}
