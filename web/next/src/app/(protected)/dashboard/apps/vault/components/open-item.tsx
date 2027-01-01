import {
  RiArrowLeftLine,
  RiEditLine,
  RiExternalLinkLine,
  RiEyeLine,
  RiEyeOffLine,
  RiFileCopyLine,
} from "@remixicon/react"
import { cn } from "cn"
import * as React from "react"

import { KINDS, Mark } from "@/app/(protected)/dashboard/apps/vault/components/mark"
import { Hint } from "@/components/hint"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"
import { useShownValue } from "@/hooks/use-shown-value"
import { copyToClipboard } from "@/lib/clipboard"
import { idOf, linkedTo, revealValue, type VaultItem } from "@/lib/vault"

// Fetches one value and hands it on; a refusal is told, and a value never is.
export const withValue = async (
  account: string,
  service: string,
  use: (value: string) => unknown,
) => {
  try {
    await use(await revealValue(account, service))
  } catch (error) {
    toast.add({ title: (error as Error).message, type: "error" })
  }
}

function Tool({
  children,
  name,
  ...props
}: { children: React.ReactNode; name: string } & React.ComponentProps<typeof Button>) {
  return (
    <Hint content={name} description={null}>
      <Button variant="ghost" size="icon-sm" aria-label={name} {...props}>
        {children}
      </Button>
    </Hint>
  )
}

function Line({
  children,
  label,
  tools,
  whole,
}: {
  children: React.ReactNode
  label: string
  tools?: React.ReactNode
  whole?: boolean
}) {
  return (
    <div className="flex min-h-12 items-center gap-1 border-b py-1.5 pr-1.5 pl-3 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="text-muted-foreground text-2xs">{label}</div>
        <div className={cn("text-xs", whole ? "wrap-anywhere" : "truncate")}>{children}</div>
      </div>
      {tools}
    </div>
  )
}

// A value: dots until Show, which fetches it, and hidden again by useShownValue or Hide; Copy fetches it straight to the clipboard and never draws it.
function Value({ account, label, service }: { account: string; label: string; service: string }) {
  const [value, setValue] = useShownValue(JSON.stringify([service, account]))
  const [asking, setAsking] = React.useState(false)
  const shown = value !== null
  // one ask at a time, so no late answer shows a value that was hidden again
  const show = async () => {
    if (asking) return
    setAsking(true)
    await withValue(account, service, setValue)
    setAsking(false)
  }
  return (
    <Line
      label={label}
      whole={shown}
      tools={
        <>
          <Tool
            name={`${shown ? "Hide" : "Show"} ${label}`}
            onClick={() => (shown ? setValue(null) : void show())}
          >
            {shown ? <RiEyeOffLine /> : <RiEyeLine />}
          </Tool>
          <Tool
            name={`Copy ${label}`}
            onClick={() =>
              void withValue(account, service, (got) => copyToClipboard(got, `${label} copied`))
            }
          >
            <RiFileCopyLine />
          </Tool>
        </>
      }
    >
      {shown ? (
        <code className="whitespace-pre-wrap">{value}</code>
      ) : (
        <span aria-label="Hidden" role="img" className="tracking-widest">
          {"\u2022".repeat(12)}
        </span>
      )}
    </Line>
  )
}

function Aside({ children, label }: { children: React.ReactNode; label: string }) {
  return (
    <div>
      <div className="text-muted-foreground text-2xs">{label}</div>
      {children}
    </div>
  )
}

// One item, beside the list, or on its own page where there is no room for both.
export function OpenItem({
  item,
  items,
  onBack,
  onEdit,
  onOpen,
}: {
  item: VaultItem
  items: VaultItem[]
  onBack: () => void
  onEdit: () => void
  onOpen: (id: string) => void
}) {
  const [more, setMore] = React.useState(false)
  const linked = linkedTo(item, items)
  const changed = new Date(item.changedAt).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  })
  return (
    <div className="flex flex-col gap-4 @md:p-4">
      <div className="flex items-center gap-3">
        <Button
          autoFocus
          variant="ghost"
          size="icon-sm"
          aria-label="Back to the list"
          className="-ml-2 @md:hidden"
          onClick={onBack}
        >
          <RiArrowLeftLine />
        </Button>
        <Mark item={item} large />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold">{item.name}</h2>
          <p className="text-muted-foreground truncate text-xs">
            {item.folder} · {KINDS[item.kind].one}
          </p>
        </div>
        <Tool name="Edit" onClick={onEdit}>
          <RiEditLine />
        </Tool>
      </div>
      <div className="rounded-lg border">
        {item.website && (
          <Line
            label="Website"
            tools={
              <Tool
                name="Open the website"
                nativeButton={false}
                render={<a href={item.website} target="_blank" rel="noopener noreferrer" />}
              >
                <RiExternalLinkLine />
              </Tool>
            }
          >
            {item.website.replace(/^https?:\/\//i, "").replace(/\/$/, "")}
          </Line>
        )}
        {item.login && (
          <Line
            label="Username"
            tools={
              <Tool
                name="Copy Username"
                onClick={() => void copyToClipboard(item.login, "Username copied")}
              >
                <RiFileCopyLine />
              </Tool>
            }
          >
            {item.login}
          </Line>
        )}
        {item.values.map(({ label, service }) =>
          service === null ? (
            <Line key={label} label={label}>
              <span className="text-muted-foreground">Not set</span>
            </Line>
          ) : (
            <Value key={service} account={item.account} label={label} service={service} />
          ),
        )}
      </div>
      {(item.notes || linked.length > 0) && (
        <div className="flex flex-col gap-3 text-xs">
          {item.notes && (
            <Aside label="Notes">
              <p className="wrap-anywhere whitespace-pre-line">{item.notes}</p>
            </Aside>
          )}
          {linked.length > 0 && (
            <Aside label={item.kind === "login" ? "API keys" : "Login"}>
              <div className="flex flex-wrap gap-x-3">
                {linked.map((other) => (
                  <button
                    key={idOf(other)}
                    type="button"
                    className="decoration-muted-foreground/40 underline underline-offset-4 hover:decoration-current"
                    onClick={() => onOpen(idOf(other))}
                  >
                    {other.name}
                  </button>
                ))}
              </div>
            </Aside>
          )}
        </div>
      )}
      <div className="text-muted-foreground text-2xs flex flex-col items-start gap-1">
        <button
          type="button"
          aria-expanded={more}
          className="hover:text-foreground"
          onClick={() => setMore(!more)}
        >
          Changed {changed} · {more ? "Less" : "More"}
        </button>
        {more && (
          <p className="wrap-anywhere">
            Playground keeps it as{" "}
            {item.values
              .flatMap(({ service }) => service ?? [])
              .map((service, index) => (
                <React.Fragment key={service}>
                  {index > 0 && ", "}
                  <code>{service}</code>
                </React.Fragment>
              ))}
          </p>
        )}
      </div>
    </div>
  )
}
