# The ui block

A picture the card draws from a fixed catalog: one `ui` fenced block holding one JSON object, checked against `uiSpecSchema` in `@packages/config/ui-spec` (`packages/config/src/ui-spec.ts`).
The catalog holds two entries, a `progress` block and a `steps` list, each with no state, no actions and no URLs, so the card's options stay its only actions.

## Format

- **One object per block:** its `type` names the entry, one of `progress` or `steps`, and its other keys are that entry's alone. A key the entry does not name, a type the catalog does not hold, a missing type or status, a state or status outside its list, or a list that is missing or holds no step or line, fails the check.
- **One line of JSON or several:** the card reads the whole block, and a ui block's lines are free of the drawing width, since the card draws the entry at its own width.
- `playground ask new`, `ask edit` and `ask row` refuse a block that fails the check, naming the block by its place and the reason (`uiRefusal`), so fix it and post again.
- A block that still fails on the card, or throws while drawing, shows as written with one muted line under it, `Shown as code: <reason>`, so a card is never blank.

## A progress block

The same bars as the work status block ([PROGRESS.md](PROGRESS.md)), whose `progress` fence stays the shorthand for the dispatcher's in-flight card.
Each item takes `name`, `percent` (0 to 100) and `on` (what's going on), with `eta` and `state` (`active`, `done`, `held` or `waiting`) optional; an item at 100 with no state reads as done.

````
```ui
{"type": "progress", "items": [
  {"name": "Schema", "on": "Checked at post", "percent": 100, "eta": "9:10 pm"},
  {"name": "Render", "on": "Drawing the card", "percent": 60, "eta": "9:30 pm", "state": "active"}
]}
```
````

## A steps list

One row per step: its status's icon, its label, and its status in muted words at the right.
Each step takes `label` and `status`, one of `approval`, `done`, `fixing`, `gated`, `parked`, `ready`, `waiting` or `working`, drawn as the sidebar's light for that state.

````
```ui
{"type": "steps", "steps": [
  {"label": "Schema and post check", "status": "done"},
  {"label": "Render on the card", "status": "working"},
  {"label": "Tester's shots", "status": "waiting"}
]}
```
````
