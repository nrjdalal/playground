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

| Before | After |
| ------ | ----- |
| ![before](<image url>) | ![after](<image url>) |
| [before video](<video asset url>) | [after video](<video asset url>) |

<diagram, diff-sketch, or tree>

## What Matters

<PRs that change code: the code-only link, then one dropdown per code file, see What Matters below>

## Evidence

- **Before:** <screenshot/output/failing test run>
  **After:** <screenshot/output/passing test run>
  <each shot or flow: its row of the Before | After table under Summary, see Evidence below>

## Merge Danger

**Door:** <one-way or two-way>

<optional: description>

**Blast Radius:** <one-word description>

<optional: potential ramifications of merge>

## Links

<tickets, issues it closes, docs, related PRs; a ship-now PR not titled fix( adds a line opening Owner ask: with the owner's Inbox #i id, PG issue or quoted words>
```

## Sections

Skip all preambles and keep prose brief. Use the user's domain language from `GLOSSARY.md`.

### Summary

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

Every PR, on any repo, shows its before and after as the `| Before | After |` table right under `## Summary`, one row per shot or flow: an image inline in its cell (`![before](url) | ![after](url)`), a video as its direct asset link, never only a link to the comment that holds it, and a run with no picture as its short output in inline code. Attach each file with `gh pr comment --attach` and copy its `https://github.com/user-attachments/assets/...` URL from that comment's body into the cell. A PR whose only evidence is its CI run leaves the table out.

Screenshots are S-tier - when the environment is set up for it and the change is visual.

Execution-based evidence is A-tier. Test results, console output. Show the exact test that now fails and passes, using pseudocode.

### Merge Danger

Describe whether it's a one-way or two-way door. You can walk back through two-way doors, but not one-way doors. A PR that is cheap to roll back is lower risk. Changes that involve destructive actions or hard-to-reverse decisions are one-way doors.

The blast radius is the potential impact or scope of the changes introduced by this PR. Consider all possibilities. Examples are layout shift, breakages for consumers, mobile responsiveness, etc.
