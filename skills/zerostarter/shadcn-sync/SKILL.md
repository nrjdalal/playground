---
name: shadcn-sync
description: Run and reconcile the shadcn component sync (`bun run shadcn:update`). Use when refreshing shadcn components, or when a sync regresses a local customization or breaks the build.
source: https://github.com/nrjdalal/zerostarter
---

> [!CAUTION]
> Synced from https://github.com/nrjdalal/zerostarter. Customize this skill or remove this note to stop syncing.

# Shadcn Sync

`bun run shadcn:update` tears the whole `ui/` layer down to the registry and re-applies every local override programmatically. It is **self-reconciling**: a clean tree goes in, a clean tree comes back. The only diff you should ever see is **the residual**, a genuine upstream change to a component.

Under the hood the command is `bun packages/scripts/src/shadcn-update.ts && bun i`. The script removes `web/next/components.json` and `web/next/src/components/ui`, runs `shadcn init` -> `shadcn add -a` from `web/next`, then, at repo root, `packages/scripts/src/shadcn-customize.ts` -> `bun run format` (`bun fmt`). The trailing `bun i` belongs to the wrapper, not the script: it reconciles the lockfile after `customize.ts` restores it from HEAD.

## Procedure

1. **Run** on a clean tree: `bun run shadcn:update`. It refuses on a dirty **blast radius**, so commit or stash first.
2. **Review** `git diff`; expect it empty. Every non-empty hunk must be a real registry change to a component, never override churn.
3. **Type-check**: `cd web/next && bun run build` (or `bun run check-types`), which covers every `.tsx`, including unused ones like `calendar.tsx`. Must pass.
4. **Commit** only the residual registry deltas.

## What `shadcn-customize.ts` reconciles

Two strategies. Each guard is idempotent and throws when its target is absent, so an upstream shape change **fails loudly** rather than silently dropping an override.

**Restore from HEAD** (`RESTORE` list), files the sync re-scaffolds but we own outright:

- `bun.lock` + `web/next/package.json` + root `package.json`: `add -a` rewrites deps off `catalog:` to pinned ranges, and adds every dependency a registry item declares to the root catalog even when no component imports it (`calendar` declares `date-fns`; `react-day-picker` 10 needs no such peer). The root `catalog` is the source of truth, so reset all three to HEAD. A dependency a component really needs still surfaces: step 3's type-check fails, and the catalog is bumped by hand, as was done once for `@shadcn/react`.
- `web/next/src/app/layout.tsx`: `init` injects `next/font/google`; we self-host instead (see the `fonts` skill).
- `web/next/src/lib/utils.ts`: `init` drops the repo helpers `slugify` and `isActive` (and internal `generateId`).
- `spinner.tsx`: ours whole, `Spinner` (Remix's `RiLoader4Line` turning), `CenterSpinner` and `PulseDot`, typed `React.ComponentProps<RemixiconComponentType>`.

**Patch in place**, registry components we extend, located by AST shape with ts-morph (so attribute or param reordering can't break them) plus guarded string swaps for CSS and class names:

- `accordion.tsx`, a `header` render on `AccordionTrigger` (`accordionHeader`), since Base UI's header is always an h3 and the Pull requests tab's sections sit an h4 under the dashboard's own queue
- `button.tsx`, Base UI render wiring (`render`, `nativeButton={!render}`, `render={render}`)
- `checkbox.tsx`, the indeterminate state: Base UI sets `data-indeterminate` (never `data-checked`), so the registry's check-only indicator paints a partial selection identically to a checked one. Fills the box on `data-indeterminate` and swaps the glyph to a minus. The guard tests for the patch before the target, since the swapped-in ternary still contains the `<RiCheckLine />` it replaced.
- `toast.tsx`, its loading icon swapped from `RiLoaderLine` to `RiLoader4Line`, the app's one loader (`loader4`), the toasts at `z-60`, above an open dialog's `z-50` dim layer (`aboveDialogs`), and `aria-hidden={undefined}` on `ToastClose`, since Base UI hides that button from a screen reader until the stack is hovered or focused (`spokenClose`)
- `questionnaire.tsx` and `code-block.tsx`, `isolate` on `QuestionnaireChoice` and `CodeBlock` (`isolateChoice`, `isolateCodeBlock`), so a choice's `z-10` input and a code block's `z-10` Copy button stay in their own box's layer and never paints over a sticky `z-10` header, as the Inbox's top row
- `sidebar.tsx`, optional `children` label on `SidebarTrigger`, no `title` on `SidebarRail` (its hover is a Tooltip where it is used, the design skill's Tooltips), `SidebarContent`'s body scrolls up and down alone, `overflow-x-hidden overflow-y-auto` (`bodyScroll`), and `SidebarGroupLabel` takes no pointer while the collapsed sidebar hides it, since it lies over the last icon of the group above there (`labelLetsThrough`)
- `combobox.tsx`, `command.tsx`, `context-menu.tsx`, `dropdown-menu.tsx`, `menubar.tsx`, `select.tsx`, every `cursor-default` (items, sub-triggers, Select's scroll arrows) swapped for `cursor-pointer` (`pointerItems`), since it beats the base layer's pointer
- `tooltip.tsx`, the popup in the floating bars' glass with no arrow (`glassTooltip`, #i949), and `kbd.tsx`, a key inside a tooltip keeping its own muted look (`plainKbd`), since the registry's inverted one vanishes on glass
- `globals.css`, `--font-sans` repointed at the brand DM Sans variable (`--font-dm-sans`), both `--sidebar` lines (`:root` + `.dark`) flushed to `var(--background)`, the base layer's `*` rule hiding every native scrollbar (`hideScrollbars`), and both `--destructive` lines put back on `var(--color-red-600)` (`:root`) and `var(--color-red-500)` (`.dark`), the status colour rule (`destructiveShades`), the pointer cursor rule appended to the base layer (`pointerCursors`), the unlayered rule that clears every focus ring (`noFocusRing`), and the focus marks that replace it (`focusMarks`)

`calendar.tsx` carries no override and tracks the registry as-is (we pin `react-day-picker` to `^10`; the registry component is v10-compatible).

## Notes

- **Add overrides only through `shadcn-customize.ts`**, never by hand, because `add -a` overwrites `ui/` every run. Extend the `RESTORE` list, or add a fail-loud ts-morph patch (or guarded CSS string swap).
- `add -a` re-adds ALL components, so unused ones (`calendar.tsx`, `chart.tsx`, …) reappear every run. That is expected; do not delete them to chase a dead-code report.
