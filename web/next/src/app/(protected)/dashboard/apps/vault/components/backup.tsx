import { RiDownloadLine, RiEyeLine, RiEyeOffLine, RiFileCopyLine } from "@remixicon/react"
import { useQueryClient } from "@tanstack/react-query"
import { cn } from "cn"
import * as React from "react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { copyToClipboard } from "@/lib/clipboard"
import { saveBlob } from "@/lib/download"
import {
  checkKey,
  justSaved,
  keyFile,
  keyGroups,
  LOCKED_COPY_KEY,
  type LockedCopyView,
  makeKey,
} from "@/lib/locked-copy"
import { relativeTime } from "@/lib/time"

// The key is held here from Make to I have it, and what is typed until it matched, in this component's state alone: never in a query, whose cache outlives the page.
type Step =
  | { at: "done"; replaced: boolean }
  | { at: "idle" }
  | { at: "shown"; key: string; recipient: string }
  | { at: "typing"; recipient: string }

const HEADS = {
  done: {
    about: "The backup opened with it, and every item matched.",
    title: "Your recovery key works",
  },
  idle: {
    about:
      "A second copy of this vault, in your private GitHub repo. Only your recovery key opens it.",
    title: "Backup",
  },
  shown: {
    about:
      "It opens the backup if this computer is lost. You see it once: press Show before you write it on paper, or download it, and keep it in two places.",
    title: "Your recovery key",
  },
  typing: {
    about: "Type it, paste it, or choose the file you saved.",
    title: "Check your recovery key",
  },
}

// The Vault's second copy: how the last one stands, what is not in it, and the recovery key, made here, given once and typed, pasted or chosen back before any copy is saved. Left out of analytics whole (ph-no-capture), since it shows the key.
export function Backup({ onClose, view }: { onClose: () => void; view: LockedCopyView }) {
  const queryClient = useQueryClient()
  const [step, setStep] = React.useState<Step>({ at: "idle" })
  const [failed, setFailed] = React.useState<string | null>(null)
  const reread = () => void queryClient.invalidateQueries({ queryKey: LOCKED_COPY_KEY })
  const make = async () => {
    setFailed(null)
    try {
      setStep({ at: "shown", ...(await makeKey()) })
    } catch {
      setFailed("This browser could not make a key")
    }
  }
  const { about, title } = HEADS[step.at]
  const keeps = step.at === "shown" || step.at === "typing"
  return (
    // a press beside the window, or Escape, would lose a key that is shown once
    <Dialog
      open
      disablePointerDismissal={keeps}
      onOpenChange={(next, { reason }) => !next && !(keeps && reason === "escape-key") && onClose()}
    >
      <DialogContent className="ph-no-capture max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{about}</DialogDescription>
        </DialogHeader>
        {step.at === "shown" ? (
          <ShownKey
            computer={view.computer}
            value={step.key}
            onSaved={() => setStep({ at: "typing", recipient: step.recipient })}
          />
        ) : step.at === "typing" ? (
          <TypedKey
            recipient={step.recipient}
            onRefused={reread}
            onSaved={() => {
              setStep({ at: "done", replaced: view.copy !== null })
              const saved = justSaved(step.recipient, new Date())
              queryClient.setQueryData<LockedCopyView>(LOCKED_COPY_KEY, saved)
              reread()
            }}
          />
        ) : step.at === "done" ? (
          <Saved replaced={step.replaced} onDone={onClose} />
        ) : (
          <Standing
            failed={failed}
            view={view}
            onCheck={(recipient) => setStep({ at: "typing", recipient })}
            onMake={() => void make()}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

export function Saved({ onDone, replaced }: { onDone: () => void; replaced: boolean }) {
  return (
    <>
      <div role="status" className="flex flex-col gap-3 text-xs">
        <p>
          The backup is saved on this computer. It goes to your private GitHub repo with the next
          settings sync, and the line at Vault&apos;s foot then says &quot;Backed up&quot;.
        </p>
        {replaced && <p>Keep your old recovery key until then.</p>}
      </div>
      <DialogFooter>
        <Button onClick={onDone}>Done</Button>
      </DialogFooter>
    </>
  )
}

export function Standing({
  failed,
  onCheck,
  onMake,
  view: { copy, off, stays, travels },
}: {
  failed: string | null
  onCheck: (recipient: string) => void
  onMake: () => void
  view: LockedCopyView
}) {
  return (
    <>
      <div className="flex flex-col gap-3 text-xs">
        {copy ? <p>{standing(copy, new Date())}</p> : off === null && <p>Not backed up yet.</p>}
        {off && <p className="text-warning wrap-anywhere">No new backup now: {off}</p>}
        {stays.length > 0 && (
          <div className="flex flex-col gap-1">
            <h3 className="text-muted-foreground font-medium">
              Not in the backup, only on this computer
            </h3>
            <ul
              aria-label="Not in the backup"
              tabIndex={0}
              className="max-h-32 overflow-y-auto font-mono wrap-anywhere"
            >
              {stays.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
          </div>
        )}
        <p className="text-muted-foreground">
          Whoever holds the recovery key and the repo can read every item, in old backups too. Lost
          the key: make a new one. Key seen by someone: make new keys at each service.
        </p>
        {failed && <p className="text-destructive">{failed}</p>}
      </div>
      <DialogFooter>
        <Button
          variant={copy?.mine ? "outline" : "default"}
          disabled={off !== null || travels.length === 0}
          onClick={onMake}
        >
          {copy ? "New recovery key" : "Make my recovery key"}
        </Button>
        {copy?.mine && (
          <Button disabled={off !== null} onClick={() => onCheck(copy.recipient)}>
            Check my recovery key
          </Button>
        )}
      </DialogFooter>
    </>
  )
}

// Pure: how the last copy stands, in one line.
export const standing = (copy: NonNullable<LockedCopyView["copy"]>, now: Date) => {
  if (!copy.mine)
    return 'Another computer keeps the backup now, and this one cannot read what is in it. To keep it here, make a new recovery key. Keep the old key until the line at Vault\'s foot says "Backed up". If it says "Another computer" again, make one more.'
  const made = `Last copy ${relativeTime(copy.at, now)}, ${copy.sent ? "in your repo" : "saved here, not sent yet"}.`
  const changed = copy.stale ? " Your secrets or settings changed after it." : ""
  const moved = copy.movedTo
    ? ` Your settings now go to ${copy.movedTo}, and the copy follows once that repo reads as private.`
    : ""
  return `${made}${changed}${moved} Recovery key checked ${relativeTime(copy.provedAt, now)}.`
}

export function ShownKey({
  computer,
  onSaved,
  value,
}: {
  computer: string
  onSaved: () => void
  value: string
}) {
  const [shown, setShown] = React.useState(false)
  const [copied, setCopied] = React.useState(false)
  const [downloaded, setDownloaded] = React.useState(false)
  const { groups, start } = keyGroups(value)
  const download = () => {
    const { name, text } = keyFile(value, computer, new Date())
    saveBlob(name, new Blob([text], { type: "text/plain" }))
    setDownloaded(true)
  }
  return (
    <>
      <div className="flex flex-col gap-3 text-xs">
        <code
          aria-label="Recovery key"
          className="border-input flex flex-col gap-1 rounded-md border px-2.5 py-2 text-sm"
        >
          <span>{start}</span>
          <span className="flex flex-wrap gap-x-4 gap-y-1">
            {groups.map((group, index) => (
              <span key={index}>{shown ? group : "•".repeat(group.length)}</span>
            ))}
          </span>
        </code>
        {shown && (
          <p className="text-muted-foreground">
            In the groups, 0 is always a zero: they hold no letter B, I or O.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={download}>
            <RiDownloadLine data-icon="inline-start" />
            Download
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={async () => setCopied(await copyToClipboard(value, "Copied"))}
          >
            <RiFileCopyLine data-icon="inline-start" />
            Copy
          </Button>
          <ShowButton size="sm" shown={shown} onClick={() => setShown(!shown)} />
        </div>
        {downloaded && (
          <p role="status">
            Check the key with this file first. Then move it off this computer, to a USB stick or a
            password manager, and delete it here.
          </p>
        )}
        {copied && <p role="status">The key is on the clipboard until something else is copied.</p>}
      </div>
      <DialogFooter>
        <Button onClick={onSaved}>I have it, check it</Button>
      </DialogFooter>
    </>
  )
}

function ShowButton({
  onClick,
  shown,
  size,
}: {
  onClick: () => void
  shown: boolean
  size?: "sm"
}) {
  const Icon = shown ? RiEyeOffLine : RiEyeLine
  return (
    <Button variant="outline" size={size} onClick={onClick}>
      <Icon data-icon="inline-start" />
      {shown ? "Hide" : "Show"}
    </Button>
  )
}

export function TypedKey({
  onRefused,
  onSaved,
  recipient,
}: {
  onRefused: () => void
  onSaved: () => void
  recipient: string
}) {
  const [typed, setTyped] = React.useState("")
  const [shown, setShown] = React.useState(false)
  const [checking, setChecking] = React.useState(false)
  const [refused, setRefused] = React.useState<string | null>(null)
  const file = React.useRef<HTMLInputElement>(null)
  const ready = !checking && typed.trim() !== ""
  const check = async () => {
    if (!ready) return
    setChecking(true)
    setRefused(null)
    try {
      const { match, saved, total } = await checkKey(typed, recipient)
      if (saved) return onSaved()
      setRefused(`${match} of ${total} match, so no copy was saved: press Check again`)
    } catch (error) {
      setRefused((error as Error).message)
      // a slip this browser refuses itself changed nothing, and only the API's errors carry a code
      if ((error as { code?: string }).code) onRefused()
    }
    setChecking(false)
  }
  const fill = (text: string) => {
    setTyped(text)
    setRefused(null)
  }
  // masked by style in no form, since a browser can offer to save a password field
  return (
    <>
      <Field data-invalid={refused !== null}>
        <FieldLabel htmlFor="recovery-key" className="sr-only">
          Recovery key
        </FieldLabel>
        <div className="flex gap-2">
          <Input
            autoFocus
            id="recovery-key"
            aria-invalid={refused !== null}
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            className={cn(
              "min-w-0 flex-1 font-mono md:text-xs",
              !shown && "[-webkit-text-security:disc]",
            )}
            data-1p-ignore
            data-lpignore="true"
            readOnly={checking}
            spellCheck={false}
            type="text"
            value={typed}
            onChange={(event) => fill(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void check()
            }}
          />
          <input
            ref={file}
            type="file"
            accept=".txt,text/plain"
            aria-label="The key's file"
            className="sr-only"
            tabIndex={-1}
            onChange={async (event) => {
              const [chosen] = event.target.files ?? []
              event.target.value = ""
              // a key's file is a few lines, so a larger one is no key
              if (chosen) fill(chosen.size > 20_000 ? "" : await chosen.text())
              if (chosen && chosen.size > 20_000) setRefused("That is not the file of a key")
            }}
          />
          <Button variant="outline" disabled={checking} onClick={() => file.current?.click()}>
            Choose the file
          </Button>
        </div>
        {refused ? (
          <FieldError className="text-xs">{refused}</FieldError>
        ) : (
          <FieldDescription className="text-xs">
            From the paper or the file you keep, so you know that one is right. Spaces and small
            letters make no difference, and the key stays in this browser.
          </FieldDescription>
        )}
      </Field>
      <DialogFooter>
        <ShowButton shown={shown} onClick={() => setShown(!shown)} />
        <Button disabled={!ready} onClick={() => void check()}>
          {checking && <Spinner />}
          Check
        </Button>
      </DialogFooter>
    </>
  )
}
