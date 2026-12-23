---
name: pr
description: "Use when writing a PR body."
metadata:
  credits:
    skill: show-me
    author: Dex Horthy
    organisation: Humanlayer
    url: "https://github.com/humanlayer/skills/blob/main/plugins/show-me/skills/show-me/SKILL.md"
---

Use this template for writing the PR body:

```markdown
## TL;DR

- <a few short bullet points by the plain-words skill: what changes, and why>

## Summary

<first 2 to 4 plain sentences: the problem, what the PR changes, why it works; then the picture, see Summary below>

<diagram, diff-sketch, or tree>

## What Matters

<PRs that change code: the code-only link, then one dropdown per code file, see What Matters below>

## Evidence

- **Before:** <screenshot/output/failing test run>
  **After:** <screenshot/output/passing test run>

<last in Evidence, on a PR with a shot or flow: the Before | After table, see Evidence below>

## Merge Danger

**Door:** <one-way or two-way>

<optional: description>

**Blast Radius:** <one-word description>

<optional: potential ramifications of merge>

## Links

<tickets, issues it closes, docs, related PRs; a ship-now PR not titled fix( adds a line opening Owner ask: with the owner's Inbox #i id, PG issue or quoted words>
```

## Sections

The body keeps this order, `## TL;DR` first and every measurement, table or before/after under Evidence, whatever a brief says; a brief names what Evidence shows, never the order.

Skip all preambles and keep prose brief. Use the user's domain language from `GLOSSARY.md`.

### Summary

Every PR body, on any repo, opens its Summary with 2 to 4 plain sentences: the problem, what the PR changes, and why it works. The picture (a diff, a tree or pseudocode) follows, with its own one-line note when it needs one.

Pick the smallest view that makes the key point clear.

- Show logic or an algorithm as pseudocode:

```text
on(save)
  if content is unchanged
    return cached result
  write new content
  return fresh result
```

- Show runtime control flow as a call tree:

```text
submitForm
  createSession
    persistPrompt
    launchAgent
  navigateToSession
```

- Show UI structure as a component tree, including state and module boundaries that matter:

```text
<SessionPage> (apps/example/src/routes/session.tsx)
  useSessionEvents()
  <SessionToolbar>
    <RunSkillButton> (packages/ui)
```

- Show file responsibility or a broad refactor as a shallow file tree:

```text
src/
├── commands/       # parses user actions
├── sessions/       # owns session state
└── transport/      # sends API requests
```

- Show component interaction, control flow, or data flow with Mermaid:

```mermaid
sequenceDiagram
    participant User
    participant UI
    participant Daemon
    User->>UI: choose command
    UI->>Daemon: send expanded prompt
    Daemon-->>UI: stream result
```

- Use `diff` when the point is what changes and the surrounding shape already exists. Match the diff shape to the topic.

For a component change:

```diff
 <SessionPage>
   useSessionEvents()
   <SessionToolbar>
+    <RunSkillButton />
   <SessionTimeline>
+    <SkillResultCard />
```

For a file-layout change:

```diff
 src/
 ├── commands/
+│   └── show-me.ts       # expands the slash command
 ├── sessions/
-└── transport.ts
+└── transport/
+    ├── client.ts
+    └── stream.ts
```

For a call-tree or call-stack change:

```diff
 submitForm
   createSession
     persistPrompt
+    expandSkillMention
     launchAgent
-  navigateToSession
+  navigateToSession
+    subscribeToEvents
```

For a state or control-flow change:

```diff
 on(save)
-  write content
+  if content is unchanged
+    return cached result
+  write new content
+  invalidate cache
```

- Show the whole block when most of it is new, when omitted context would hide ownership or order, or when the user needs a copyable target shape:

```ts
function expandSkill(command: string): string {
  const skillName = command.slice(1);
  return `use the ${skillName} skill`;
}
```

#### Guidance

Place each visual next to the short text it supports. Keep only the calls, files, props, states, and boundaries needed to answer the user's current question or the options to resolve the current discussion point.

You may use one of these, you may use several, it is unlikely you will use all of them. Use your judgement and don't overwhelm the user.

### What Matters

On a PR that changes code, show the real code change first. Open with the code-only link: the commit that holds the code alone in the PR's Files tab (`https://github.com/<owner>/<repo>/pull/<n>/files/<sha>`), or the range of code commits (`/pull/<n>/files/<sha1>..<sha2>`), with its file count and +/- total. If no commit holds the code alone, leave the link out and let the dropdowns stand alone. Then give one dropdown per code file, in this form:

`````markdown
<details><summary><code>PATH</code>&nbsp; $\color{green}{\textsf{+N}}$&nbsp; $\color{red}{\textsf{-N}}$</summary><p/>

````diff
<the file's real change, without its @@ lines>
````

</details>
`````

A script that fills it passes each value through a function, `.replace(p, () => v)`, since a string value reads `$&` (here in `$&nbsp;`) as the matched text.

Leave out tests, docs and comment-only files. Refresh the section after each push that touches code.

### Evidence

Concrete evidence that the change works. Show a before and after.

A PR whose code reads live machine state (a model server, herdr, docker, a systemd unit, the usage files) also gives one read of that code on the live layout, as a read-only run, with its output, not only the injected stub.

Every PR with a shot or a flow, on any repo, ends its Evidence with a Before | After table: the text comes first (checks, measurements, tables of numbers), and the table is the section's last block. It is an HTML table, so each pair lines up top to top:

````html
<table>
<tr><th width="50%" valign="top">Before</th><th width="50%" valign="top">After</th></tr>
<tr><td colspan="2" valign="top"><b>what the flow shows</b></td></tr>
<tr><td width="50%" valign="top">

https://github.com/user-attachments/assets/before-video-id

</td><td width="50%" valign="top">

https://github.com/user-attachments/assets/after-video-id

</td></tr>
<tr><td colspan="2" valign="top"><b>both videos at 0:04, where the change shows</b></td></tr>
<tr><td width="50%" valign="top"><img width="100%" src="before-frame-url"></td><td width="50%" valign="top"><img width="100%" src="after-frame-url"></td></tr>
<tr><td colspan="2" valign="top"><b>what the shot shows</b></td></tr>
<tr><td width="50%" valign="top"><img width="100%" src="before-image-url"></td><td width="50%" valign="top"><img width="100%" src="after-image-url"></td></tr>
</table>
````

- One pair per shot or flow, each under a label row that names what it shows. Each video row comes first, then its still row (one frame from each video at the same timestamp, the frame where the change shows), then the screenshot rows.
- Each before and after shot is its own pair: one page or state per row, large enough to read. One big image of several pages goes in only when the point is how they look side by side: as a row after the single ones, never in their place, its label saying why.
- Every Before and After cell takes `width="50%" valign="top"` and every image `width="100%"`, so the columns are equal.
- A video cell holds its direct asset link on its own line, a blank line on each side, so GitHub draws the player in the cell itself rather than a link to the comment that holds it.
- Capture both sides of a pair at the same viewport, scroll position and crop; when one capture cannot serve both, retake both sides.
- Crop each shot to the changed region at the viewport size, the same crop on both sides, each image under about 300 KB, since a full-page shot in a 50% cell is unreadable and heavy.
- Attach each file with `gh pr comment --attach`, and copy its `https://github.com/user-attachments/assets/...` URL from that comment's body into the cell.
- Check each pair by measuring its two boxes in a browser on the PR page, their tops and heights equal, rather than by reading the HTML.
- A PR whose only evidence is its CI run leaves the table out.
- Plan the Before | After table to 24 rows at most, a ceiling and no goal: show the pages that changed, and cover those that did not in one line of text. Its files go up in comments of about 8 each.
- Stage the images and videos in `/tmp/<name>` before you attach them, since no-playground-leak refuses a comment whose attach paths sit under `~/.playground`.

Screenshots are S-tier - when the environment is set up for it and the change is visual.

Execution-based evidence is A-tier. Test results, console output. Show the exact test that now fails and passes, using pseudocode.

### Merge Danger

Describe whether it's a one-way or two-way door. You can walk back through two-way doors, but not one-way doors. A PR that is cheap to roll back is lower risk. Changes that involve destructive actions or hard-to-reverse decisions are one-way doors.

The blast radius is the potential impact or scope of the changes introduced by this PR. Consider all possibilities. Examples are layout shift, breakages for consumers, mobile responsiveness, etc.
