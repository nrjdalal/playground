import { useEffect, useState } from "react"

// How long a shown value stays on screen before it hides itself.
export const SHOWN_MS = 30_000

// One secret value on screen, kept here alone: gone after SHOWN_MS, on null, and once the component shows another item, which the value is held beside the name of.
export function useShownValue(item: string): [string | null, (value: string | null) => void] {
  const [shown, setShown] = useState<{ item: string; value: string } | null>(null)
  useEffect(() => {
    if (!shown) return
    const hide = setTimeout(() => setShown(null), SHOWN_MS)
    return () => clearTimeout(hide)
  }, [shown])
  useEffect(() => () => setShown(null), [item])
  return [
    shown?.item === item ? shown.value : null,
    (value) => setShown(value === null ? null : { item, value }),
  ]
}
