"use client"

import { RiDownloadLine, RiEyeLine, RiEyeOffLine, RiFileCopyLine } from "@remixicon/react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { cn } from "cn"
import * as React from "react"

import { HEADER_GAP, LastReadLine } from "@/components/dashboard/last-read-line"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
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
  readLockedCopy,
} from "@/lib/locked-copy"
import { messageTime, relativeTime } from "@/lib/time"

// The key is held here from Make to I saved it, and what is typed until it matched, in this component's state alone: never in a query, whose cache outlives the page.
type Step =
  | { at: "idle"; said?: string }
  | { at: "shown"; key: string; recipient: string }
  | { at: "typing"; recipient: string }

// Settings > Locked copy: what a second copy of the secret store takes and what stays, how the last copy stands, and the recovery key, made here, given once and typed or pasted back before any copy is saved. Left out of analytics whole (ph-no-capture), since it shows the key.
export function LockedCopy() {
  const { data, error, isLoadingError, isPending, isRefetchError } = useQuery({
    queryFn: readLockedCopy,
    queryKey: LOCKED_COPY_KEY,
  })
  return (
    <section
      aria-labelledby="settings-locked-copy"
      className="ph-no-capture relative flex flex-col gap-2"
    >
      {isRefetchError && <LastReadLine className={HEADER_GAP} />}
      <h2 id="settings-locked-copy" className="text-muted-foreground text-sm font-medium">
        Locked copy
      </h2>
      {isPending ? (
        <div aria-busy="true" className="h-14" />
      ) : isLoadingError ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>The locked copy could not be read</EmptyTitle>
            <EmptyDescription>{error.message}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        data && <Steps view={data} />
      )}
    </section>
  )
}

function Steps({ view }: { view: LockedCopyView }) {
  const queryClient = useQueryClient()
  const [step, setStep] = React.useState<Step>({ at: "idle" })
  const [failed, setFailed] = React.useState<string | null>(null)
  const { copy, off, stays, travels } = view
  const reread = () => void queryClient.invalidateQueries({ queryKey: LOCKED_COPY_KEY })
  const make = async () => {
    setFailed(null)
    try {
      setStep({ at: "shown", ...(await makeKey()) })
    } catch {
      setFailed("This browser could not make a key")
    }
  }
  return (
    <div className="flex flex-col gap-4 text-xs">
      <div className="flex flex-col gap-1">
        <p>
          A second copy of your secrets, locked with a recovery key that only you hold. It travels
          with your settings, to your private GitHub repo.
        </p>
        {copy && <p>{standing(copy, new Date())}</p>}
        {off && <p className="text-warning wrap-anywhere">No new copy now: {off}</p>}
      </div>
      <Names
        heading={
          !copy ? "Goes in the copy" : copy.mine ? "In the copy" : "Not copied from this computer"
        }
        names={travels}
      />
      <Names heading="No second copy" names={stays} />
      <p className="text-muted-foreground">
        Whoever holds the recovery key and the repo can read every secret, in old copies too. Lost
        the key: make a new one. Key seen by someone: make new keys at each service.
      </p>
      {step.at === "shown" ? (
        <ShownKey
          computer={view.computer}
          value={step.key}
          onCancel={() => setStep({ at: "idle" })}
          onSaved={() => setStep({ at: "typing", recipient: step.recipient })}
        />
      ) : step.at === "typing" ? (
        <TypedKey
          recipient={step.recipient}
          onCancel={() => setStep({ at: "idle" })}
          onRefused={reread}
          onSaved={(said) => {
            setStep({ at: "idle", said })
            const saved = justSaved(step.recipient, new Date())
            queryClient.setQueryData<LockedCopyView>(LOCKED_COPY_KEY, saved)
            reread()
          }}
        />
      ) : (
        <div className="flex flex-col items-start gap-2">
          {step.said && <p role="status">{step.said}</p>}
          <div className="flex flex-wrap gap-2">
            {copy?.mine && (
              <Button
                size="sm"
                disabled={off !== null}
                onClick={() => setStep({ at: "typing", recipient: copy.recipient })}
              >
                Check my key
              </Button>
            )}
            <Button
              size="sm"
              variant={copy?.mine ? "outline" : "default"}
              disabled={off !== null || travels.length === 0}
              onClick={() => void make()}
            >
              {copy ? "Make a new recovery key" : "Make my recovery key"}
            </Button>
          </div>
          {failed && <p className="text-destructive">{failed}</p>}
        </div>
      )}
    </div>
  )
}

// Pure: how the last copy stands, in one line.
export const standing = (copy: NonNullable<LockedCopyView["copy"]>, now: Date) => {
  if (!copy.mine)
    return 'Another computer keeps the copy now, and this one cannot read what is in it. A new recovery key here takes over once this line says "in your repo": keep the old key until then. If it names another computer again, make one more.'
  const made = `Last copy ${relativeTime(copy.at, now)}, ${copy.sent ? "in your repo" : "saved here, not sent yet"}.`
  const changed = copy.stale ? " Your secrets or settings changed after it." : ""
  const moved = copy.movedTo
    ? ` Your settings now go to ${copy.movedTo}, and the copy follows once that repo reads as private.`
    : ""
  return `${made}${changed}${moved} Recovery key checked ${relativeTime(copy.provedAt, now)}.`
}

function Names({ heading, names }: { heading: string; names: string[] }) {
  if (names.length === 0) return null
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-muted-foreground font-medium">{heading}</h3>
      <ul aria-label={heading} className="font-mono wrap-anywhere">
        {names.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ul>
    </div>
  )
}

export function ShownKey({
  computer,
  onCancel,
  onSaved,
  value,
}: {
  computer: string
  onCancel: () => void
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
    <div className="flex flex-col gap-2">
      <p>
        This is your recovery key, given once. Press Show before you write it on paper, or download
        it, and keep it in two places.
      </p>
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
        <Button size="sm" onClick={onSaved}>
          I saved it
        </Button>
        <ShowButton shown={shown} onClick={() => setShown(!shown)} />
        <Button
          size="sm"
          variant="outline"
          onClick={async () => setCopied(await copyToClipboard(value, "Copied"))}
        >
          <RiFileCopyLine data-icon="inline-start" />
          Copy
        </Button>
        <Button size="sm" variant="outline" onClick={download}>
          <RiDownloadLine data-icon="inline-start" />
          Download
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {downloaded && (
        <p role="status">
          Move this file off this computer, to a USB stick or a password manager, then delete it
          here.
        </p>
      )}
      {copied && <p role="status">The key is on the clipboard until something else is copied.</p>}
    </div>
  )
}

function ShowButton({ onClick, shown }: { onClick: () => void; shown: boolean }) {
  const Icon = shown ? RiEyeOffLine : RiEyeLine
  return (
    <Button size="sm" variant="outline" onClick={onClick}>
      <Icon data-icon="inline-start" />
      {shown ? "Hide" : "Show"}
    </Button>
  )
}

export function TypedKey({
  onCancel,
  onRefused,
  onSaved,
  recipient,
}: {
  onCancel: () => void
  onRefused: () => void
  onSaved: (said: string) => void
  recipient: string
}) {
  const [typed, setTyped] = React.useState("")
  const [shown, setShown] = React.useState(false)
  const [checking, setChecking] = React.useState(false)
  const [refused, setRefused] = React.useState<string | null>(null)
  const ready = !checking && typed.trim() !== ""
  const check = async () => {
    if (!ready) return
    setChecking(true)
    setRefused(null)
    try {
      const { match, saved, total } = await checkKey(typed, recipient)
      const now = new Date()
      if (saved)
        return onSaved(
          `${match} of ${total} match. Copy saved, ${messageTime(now, now)}, and it counts once it is in your repo: keep an old key until then.`,
        )
      setRefused(`${match} of ${total} match, so no copy was saved: press Check again`)
    } catch (error) {
      setRefused((error as Error).message)
      // a slip this browser refuses itself changed nothing, and only the API's errors carry a code
      if ((error as { code?: string }).code) onRefused()
    }
    setChecking(false)
  }
  // masked by style in no form, since a browser can offer to save a password field
  return (
    <div className="flex flex-col gap-2">
      <Field data-invalid={refused !== null}>
        <FieldLabel htmlFor="recovery-key" className="text-xs">
          Type or paste it back
        </FieldLabel>
        <Input
          autoFocus
          id="recovery-key"
          aria-invalid={refused !== null}
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          className={cn("font-mono md:text-xs", !shown && "[-webkit-text-security:disc]")}
          data-1p-ignore
          data-lpignore="true"
          readOnly={checking}
          spellCheck={false}
          type="text"
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value)
            setRefused(null)
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") void check()
          }}
        />
        {refused ? (
          <FieldError className="text-xs">{refused}</FieldError>
        ) : (
          <FieldDescription className="text-xs">
            From the paper or the file you keep, so you know that one is right. Spaces and small
            letters make no difference, and the key stays in this browser.
          </FieldDescription>
        )}
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!ready} onClick={() => void check()}>
          {checking && <Spinner />}
          Check
        </Button>
        <ShowButton shown={shown} onClick={() => setShown(!shown)} />
        <Button size="sm" variant="ghost" disabled={checking} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  )
}
