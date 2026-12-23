import { describe, expect, test } from "bun:test"
import { join } from "node:path"

import { aboveDialogs, spokenClose, TOAST } from "../../../../packages/scripts/src/shadcn-customize"

const UI = join(import.meta.dir, "../../../../web/next/src/components/ui")
const read = (file: string) => Bun.file(join(UI, file)).text()
const VIEWPORT = '"pointer-events-none fixed inset-x-4 bottom-4 z-50 mx-auto w-auto",'
const CLOSE = `<ToastPrimitive.Close
      data-slot="toast-close"
      aria-label="Close toast"
      {...props}
    >`

describe("aboveDialogs", () => {
  test("lifts the registry's toasts one layer, once", () => {
    const patched = aboveDialogs(VIEWPORT)
    expect(patched).toBe(VIEWPORT.replace("z-50", "z-60"))
    expect(aboveDialogs(patched)).toBe(patched)
  })

  test("throws when the toasts' box changes shape", () => {
    expect(() => aboveDialogs('"fixed top-4 z-50"')).toThrow("shape changed")
  })

  test("the checked-in toasts sit above the dim layer of every dialog", async () => {
    const layer = (source: string, slot: string) =>
      Number(
        new RegExp(`data-slot="${slot}"[\\s\\S]*?className=\\{cn\\([\\s\\S]*?\\bz-(\\d+)`).exec(
          source,
        )?.[1],
      )
    const toasts = layer(await read("toast.tsx"), "toast-viewport")
    for (const kind of ["alert-dialog", "dialog", "sheet"]) {
      const dim = layer(await read(`${kind}.tsx`), `${kind}-overlay`)
      expect(dim).toBeGreaterThan(0)
      expect(toasts).toBeGreaterThan(dim)
    }
  })
})

describe("spokenClose", () => {
  test("undoes the aria-hidden Base UI puts on a stacked toast's close button, once", () => {
    const patched = spokenClose(CLOSE)
    expect(patched).toContain('aria-label="Close toast"\n      aria-hidden={undefined}')
    expect(spokenClose(patched)).toBe(patched)
  })

  test("throws when the close button changes shape", () => {
    expect(() => spokenClose("<ToastPrimitive.Close>")).toThrow("shape changed")
  })
})

test("the checked-in toast.tsx carries both, so a sync leaves it as it is", async () => {
  const source = await read("toast.tsx")
  expect(TOAST).toEndWith("ui/toast.tsx")
  expect(source).toContain("aria-hidden={undefined}")
  expect(spokenClose(aboveDialogs(source))).toBe(source)
})
