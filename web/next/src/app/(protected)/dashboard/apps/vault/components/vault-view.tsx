"use client"

import { RiFileCopyLine, RiFolderLine, RiSafeLine, RiSearchLine } from "@remixicon/react"
import { useQuery } from "@tanstack/react-query"
import { cn } from "cn"
import * as React from "react"
import { flushSync } from "react-dom"

import { Backup } from "@/app/(protected)/dashboard/apps/vault/components/backup"
import { EditItem } from "@/app/(protected)/dashboard/apps/vault/components/edit-item"
import { KIND_ORDER, KINDS, Mark } from "@/app/(protected)/dashboard/apps/vault/components/mark"
import { OpenItem, withValue } from "@/app/(protected)/dashboard/apps/vault/components/open-item"
import { useDashboard } from "@/components/dashboard/dashboard"
import { HEADER_GAP, LastReadLine } from "@/components/dashboard/last-read-line"
import { OwnerOnly } from "@/components/dashboard/owner-only"
import { PageHeader } from "@/components/shell/page-header"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { CenterSpinner } from "@/components/ui/spinner"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { appById } from "@/lib/apps"
import { copyToClipboard } from "@/lib/clipboard"
import { useNow } from "@/lib/dashboard"
import { LOCKED_COPY_KEY, type LockedCopyView, readLockedCopy } from "@/lib/locked-copy"
import {
  backedUp,
  foldersIn,
  found,
  idOf,
  readVault,
  VAULT_KEY,
  type VaultItem,
  type VaultKind,
} from "@/lib/vault"

const { description, title } = appById("vault")
const ALL = "All projects"

// The Vault app: Playground's own items of the secret store as a password manager shows them, and its backup. Left out of analytics whole (ph-no-capture), and so is each window and menu it opens, since those are drawn outside this box.
export function VaultView() {
  const { allowed } = useDashboard()
  return (
    <div className="ph-no-capture @container flex h-full flex-col">
      {allowed ? (
        <Vault />
      ) : (
        <>
          <PageHeader title={title} description={description} />
          <OwnerOnly title="Vault is yours alone" why="They are your keys and logins" />
        </>
      )}
    </div>
  )
}

function Vault() {
  const vault = useQuery({ queryFn: readVault, queryKey: VAULT_KEY })
  const copy = useQuery({ queryFn: readLockedCopy, queryKey: LOCKED_COPY_KEY })
  const [openId, setOpenId] = React.useState<string | null>(null)
  const items = vault.data?.items ?? []
  const open = items.find((item) => idOf(item) === openId)
  const none = vault.isLoadingError ? vault.error.message : vault.data?.off
  return (
    <>
      <div className={cn(open && "@max-md:hidden")}>
        <PageHeader title={title} description={description} />
        {(vault.isRefetchError || copy.isRefetchError) && (
          <div className="relative">
            <LastReadLine className={HEADER_GAP} />
          </div>
        )}
      </div>
      {vault.isPending ? (
        <div aria-busy="true">
          <CenterSpinner />
        </div>
      ) : none ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>Your items could not be listed</EmptyTitle>
            <EmptyDescription className="wrap-anywhere">{none}</EmptyDescription>
          </EmptyHeader>
          {vault.isLoadingError && (
            <EmptyContent>
              <Button variant="outline" onClick={() => void vault.refetch()}>
                Retry
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <Items items={items} open={open} onOpen={setOpenId} />
      )}
      <div className={cn("mt-2", open && "@max-md:hidden")}>
        {copy.data ? (
          <BackupLine view={copy.data} />
        ) : (
          <p className="text-warning text-2xs wrap-anywhere">{copy.error?.message}</p>
        )}
      </div>
    </>
  )
}

const ROW = "flex w-full items-center rounded-md text-left hover:bg-muted"
// its own fill is the muted one a focus gives, so a focus deepens it
const PICKED = "bg-muted focus-visible:bg-[color-mix(in_oklab,var(--foreground)_12%,var(--muted))]"

function Items({
  items,
  onOpen,
  open,
}: {
  items: VaultItem[]
  onOpen: (id: string | null) => void
  open?: VaultItem
}) {
  const [picked, setPicked] = React.useState<string | null>(null)
  const [kind, setKind] = React.useState<VaultKind | "all">("all")
  const [search, setSearch] = React.useState("")
  const [editing, setEditing] = React.useState(false)
  const openRow = React.useRef<HTMLButtonElement>(null)
  const folders = foldersIn(items)
  // a folder goes with its last item
  const folder = picked !== null && folders.includes(picked) ? picked : null
  const shown = found(items, { folder, kind, search })
  return (
    <>
      <div className={cn("mb-3 flex flex-wrap items-center gap-2", open && "@max-md:hidden")}>
        <InputGroup className="h-8 min-w-0 flex-1 basis-40">
          <InputGroupAddon>
            <RiSearchLine />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            aria-label="Search"
            placeholder="Search"
            className="text-xs md:text-xs"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </InputGroup>
        <NativeSelect
          aria-label="Project"
          className="@[40rem]:hidden [&_select]:text-xs"
          value={folder ?? ""}
          onChange={(event) => setPicked(event.target.value || null)}
        >
          <NativeSelectOption value="">{ALL}</NativeSelectOption>
          {folders.map((one) => (
            <NativeSelectOption key={one} value={one}>
              {one}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Tabs value={kind} onValueChange={(next) => setKind(next)}>
          <TabsList>
            <TabsTrigger value="all" className="px-2.5 text-xs">
              All
            </TabsTrigger>
            {KIND_ORDER.map((one) => (
              <TabsTrigger key={one} value={one} className="px-2.5 text-xs">
                {KINDS[one].many}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
      <div className="grid min-h-0 flex-1 overflow-hidden @md:grid-cols-[13rem_minmax(0,1fr)] @md:rounded-lg @md:border @[40rem]:grid-cols-[10rem_13.5rem_minmax(0,1fr)] @[46rem]:grid-cols-[10rem_15.5rem_minmax(0,1fr)]">
        <nav aria-label="Projects" className="hidden overflow-y-auto border-r p-1.5 @[40rem]:block">
          {[null, ...folders].map((one) => {
            const Icon = one === null ? RiSafeLine : RiFolderLine
            return (
              <button
                key={one ?? ""}
                type="button"
                aria-current={folder === one || undefined}
                className={cn(
                  ROW,
                  "h-8 gap-2 px-2 text-xs",
                  folder === one && `${PICKED} font-medium`,
                )}
                onClick={() => setPicked(one)}
              >
                <Icon className="text-muted-foreground size-4 flex-none" />
                <span className="min-w-0 flex-1 truncate">{one ?? "All items"}</span>
                <span className="text-muted-foreground text-2xs tabular-nums">
                  {found(items, { folder: one, kind: "all", search: "" }).length}
                </span>
              </button>
            )
          })}
        </nav>
        <div
          role="region"
          aria-label="Items"
          className={cn("overflow-y-auto @md:border-r @md:p-1.5", open && "@max-md:hidden")}
        >
          {shown.length === 0 && (
            <p className="text-muted-foreground p-4 text-center text-xs">
              {items.length ? "Nothing found" : "Nothing is kept here yet"}
            </p>
          )}
          {foldersIn(shown).map((one) => (
            <section key={one} aria-label={one} className="mb-2 last:mb-0">
              {folder === null && (
                <h2 className="text-muted-foreground text-2xs px-2 pt-2 pb-1 font-medium">{one}</h2>
              )}
              {shown
                .filter((item) => item.folder === one)
                .map((item) => (
                  <Row
                    key={idOf(item)}
                    item={item}
                    open={item === open}
                    ref={item === open ? openRow : undefined}
                    onOpen={() => onOpen(idOf(item))}
                  />
                ))}
            </section>
          ))}
        </div>
        <div className={cn("min-w-0 overflow-y-auto", !open && "@max-md:hidden")}>
          {open ? (
            <OpenItem
              key={idOf(open)}
              item={open}
              items={items}
              onBack={() => {
                const row = openRow.current
                flushSync(() => onOpen(null))
                row?.focus()
              }}
              onEdit={() => setEditing(true)}
              onOpen={onOpen}
            />
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <RiSafeLine />
                </EmptyMedia>
                <EmptyTitle className="text-sm">No item open</EmptyTitle>
                <EmptyDescription className="text-xs">Press one in the list.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </div>
      </div>
      {open && editing && <EditItem item={open} items={items} onClose={() => setEditing(false)} />}
    </>
  )
}

function Row({
  item,
  onOpen,
  open,
  ref,
}: {
  item: VaultItem
  onOpen: () => void
  open: boolean
  ref?: React.Ref<HTMLButtonElement>
}) {
  return (
    <div className="group relative">
      <button
        ref={ref}
        type="button"
        aria-current={open || undefined}
        className={cn(ROW, "h-12 gap-2.5 px-2", open && PICKED)}
        onClick={onOpen}
      >
        <Mark item={item} />
        <span className="min-w-0 flex-1 group-focus-within:pr-7 group-hover:pr-7 pointer-coarse:pr-7">
          <span className="block truncate text-xs font-medium">{item.name}</span>
          <span className="text-muted-foreground text-2xs block truncate">
            {item.login || KINDS[item.kind].one}
          </span>
        </span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Copy from ${item.name}`}
              className="absolute top-1/2 right-1 -translate-y-1/2 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
            />
          }
        >
          <RiFileCopyLine />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="ph-no-capture w-auto">
          {item.login && (
            <DropdownMenuItem onClick={() => void copyToClipboard(item.login, "Username copied")}>
              Copy username
            </DropdownMenuItem>
          )}
          {item.values.map(
            ({ label, service }) =>
              service !== null && (
                <DropdownMenuItem
                  key={service}
                  onClick={() =>
                    void withValue(item.account, service, (got) =>
                      copyToClipboard(got, `${label} copied`),
                    )
                  }
                >
                  Copy {label.toLowerCase()}
                </DropdownMenuItem>
              ),
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

// How the backup stands, in one line at the foot, with the whole of it and the recovery key behind it.
function BackupLine({ view }: { view: LockedCopyView }) {
  const now = new Date(useNow())
  const [open, setOpen] = React.useState(false)
  const { needs, text } = backedUp(view, now)
  return (
    <>
      <button
        type="button"
        className={cn(
          "text-2xs",
          needs ? "text-warning" : "text-muted-foreground hover:text-foreground",
        )}
        onClick={() => setOpen(true)}
      >
        {text}
      </button>
      {open && <Backup view={view} onClose={() => setOpen(false)} />}
    </>
  )
}
