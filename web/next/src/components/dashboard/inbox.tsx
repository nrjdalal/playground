"use client"

import type { InboxAction, InboxItem, InboxPreview, InboxUpdate } from "@api/hono"
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core"
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import {
  type AskQuestion,
  type Choices,
  INSTALL_TEXT,
  multiSelect,
  orderInboxItems,
  PEER_INSTALL_TEXT,
  PEER_POLICY,
  PEER_RULE,
  picksOf,
  questionNotes,
  questionsOf,
  ROOT_DIR,
  ROOT_STEPS,
  ticksAnswer,
} from "@packages/config/inbox"
import type { DISPATCHER_SLOT_LABELS } from "@packages/config/kinds"
import {
  RiAlarmWarningLine,
  RiAppsLine,
  RiArchive2Line,
  RiArrowDownSLine,
  RiArrowGoBackLine,
  RiArrowUpLine,
  RiCalendarTodoLine,
  RiChat3Line,
  RiCheckDoubleLine,
  RiCheckLine,
  RiCloseLine,
  RiDeleteBinLine,
  RiDraftLine,
  RiDraggable,
  RiExternalLinkLine,
  RiEyeLine,
  RiEyeOffLine,
  RiFileCopyLine,
  RiGitMergeLine,
  RiGitRepositoryLine,
  RiInboxLine,
  RiInboxUnarchiveLine,
  RiKey2Line,
  RiLockPasswordLine,
  RiMoneyDollarCircleLine,
  RiMoreLine,
  RiProgress4Line,
  RiPushpinFill,
  RiPushpinLine,
  RiPuzzleLine,
  RiQuestionAnswerLine,
  RiQuestionLine,
  RiRefreshLine,
  RiReplyLine,
  RiSearchEyeLine,
  RiSendPlaneLine,
  RiShieldCheckLine,
  RiShieldKeyholeLine,
  RiShipLine,
  RiSlackLine,
  RiTableLine,
  RiTicketLine,
  RiUserStarLine,
  RiWindowLine,
  RiZzzLine,
  type RemixiconComponentType,
} from "@remixicon/react"
import { useQueryClient } from "@tanstack/react-query"
import { cn } from "cn"
import {
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { flushSync } from "react-dom"

import { AcceptChange } from "@/components/dashboard/accept-change"
import { COMPOSER_ID } from "@/components/dashboard/composer"
import { countLabel } from "@/components/dashboard/count-badge"
import { useDashboard } from "@/components/dashboard/dashboard"
import { LastReadLine } from "@/components/dashboard/last-read-line"
import { PreviewPane } from "@/components/dashboard/preview-pane"
import { ReadOnlyLine } from "@/components/dashboard/read-only-line"
import { Attachments } from "@/components/dashboard/viewer/thumbnails"
import { Hint, OFF_FOCUSABLE } from "@/components/hint"
import { OPEN_HEADER, STICKY_HEADER } from "@/components/shelf"
import { InboxRefsContext, TranscriptMarkdown } from "@/components/transcript-markdown"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  Questionnaire,
  QuestionnaireActions,
  QuestionnaireChoice,
  QuestionnaireChoiceDescription,
  QuestionnaireChoices,
  QuestionnaireDescription,
  QuestionnaireError,
  QuestionnaireItem,
  QuestionnaireNext,
  QuestionnairePrevious,
  QuestionnaireProgress,
  QuestionnaireSubmit,
  QuestionnaireTitle,
} from "@/components/ui/questionnaire"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useOwnerZone } from "@/hooks/use-owner-zone"
import { useYardWrites } from "@/hooks/use-yard-writes"
import { approveOff, CHANGE_QUERY_KEY, useAcceptChanges } from "@/lib/accept-change"
import { ACCOUNTS_QUERY_KEY } from "@/lib/accounts"
import { agentLabel, roleLabel } from "@/lib/agent-label"
import { EMPTY_PICKS, readPicks, savePicks } from "@/lib/ask-picks"
import { HOLDS_RELOAD } from "@/lib/build-reload"
import type { Outbox } from "@/lib/chat"
import { copyToClipboard } from "@/lib/clipboard"
import { config } from "@/lib/config"
import { dispatcherOf, useNow } from "@/lib/dashboard"
import {
  cardDraftKey,
  cardKept,
  cardStart,
  draftSaver,
  posterEdit,
  readDrafts,
  saveDraft,
} from "@/lib/drafts"
import {
  answerItem,
  canDraft,
  cardKey,
  type CardKey,
  cardLink,
  changedAt,
  checkAnswerNote,
  commentRefused,
  decisionChoices,
  deliveryNote,
  dismissEach,
  dismissItems,
  dropOrder,
  dropWords,
  fetchInbox,
  filesCount,
  focusAfterTake,
  foldOf,
  foldsByDefault,
  INBOX_QUERY_KEY,
  isArchived,
  inboxLight,
  inboxSummary,
  inboxView,
  itemTag,
  kindWord,
  markRead,
  moveItem,
  MOVED_PAUSE_MS,
  movedStep,
  newLabel,
  noteKey,
  outcomeLine,
  pickedAt,
  pillTarget,
  pinItem,
  pinnedView,
  planItem,
  plannedFlag,
  provideSecret,
  questionComments,
  reopenable,
  reopenKey,
  replyItem,
  retryable,
  retryItem,
  revealSecret,
  schedulable,
  scheduleChoices,
  scheduleItem,
  sendFailed,
  sendUnconfirmed,
  sendWhy,
  type Shelf,
  SHELF_LABELS,
  shelfRow,
  unreadIds,
  takenBy,
  takenSpan,
  targetStep,
  tickRow,
  updatedSince,
  uploadsOn,
  useInbox,
  useLanded,
  verbs,
  waiting,
  withRanks,
} from "@/lib/inbox"
import { JOBS_QUERY_KEY } from "@/lib/jobs"
import { needsYouAnchor, targetNeedsYou, useNeedsYouTarget } from "@/lib/needs-you"
import { insertPaste } from "@/lib/paste"
import { OPEN_PREVIEW, takePreview } from "@/lib/previews"
import { ON_THE_MAC_LINE } from "@/lib/relay"
import { replyRoute, useTypedReply } from "@/lib/reply"
import { iconTone, type ShownState, statusIcon } from "@/lib/status-icons"
import { inboxMark, readMark } from "@/lib/tab-dot"
import { fullTime, relativeTime } from "@/lib/time"

const DECISION_ICONS: Record<InboxPreview["type"], RemixiconComponentType> = {
  accept: RiPuzzleLine,
  apps: RiAppsLine,
  ask: RiQuestionAnswerLine,
  budget: RiMoneyDollarCircleLine,
  clone: RiGitRepositoryLine,
  delete: RiDeleteBinLine,
  grant: RiShieldKeyholeLine,
  guard: RiShieldCheckLine,
  own: RiUserStarLine,
  reveal: RiKey2Line,
  root: RiLockPasswordLine,
  schema: RiTableLine,
  secret: RiKey2Line,
  ship: RiShipLine,
  slack: RiSlackLine,
  ticket: RiTicketLine,
}

const OUTCOME_ICONS: Record<InboxUpdate["outcome"], RemixiconComponentType> = {
  alert: RiAlarmWarningLine,
  decision: RiCheckDoubleLine,
  finding: RiSearchEyeLine,
  merged: RiGitMergeLine,
  shipped: RiShipLine,
}

const iconOf = (item: InboxItem): RemixiconComponentType =>
  item.kind === "draft"
    ? kindWord(item) === "Linear comment"
      ? RiChat3Line
      : RiSlackLine
    : item.kind === "update"
      ? OUTCOME_ICONS[item.preview.outcome]
      : DECISION_ICONS[item.preview.type]

// Each kind's colour, on its icon; an alert keeps the red its word asks for.
const KIND_TONES: Record<InboxItem["kind"], string> = {
  decision: "text-warning",
  draft: "text-info",
  update: "text-success",
}

// The column a card's state icon sits in, one box wide and one line tall, so the place line's words and the title's start at the same x and the icon is centred on the title's first line.
const LEAD = "flex h-lh w-4 shrink-0 items-center justify-center"

// A card's state as the sidebar draws the same state, beside its title as a row's light sits beside its name; the spinner turns only where motion is allowed.
function Light({ state }: { state: ShownState }) {
  const spec = statusIcon(state)
  return (
    <spec.Icon
      aria-hidden
      className={cn("size-4", iconTone(state), spec.spins && "motion-safe:animate-spin")}
    />
  )
}

const ALERT_TONE = "text-destructive"

const kindTone = (item: InboxItem): string =>
  item.kind === "update" && item.preview.outcome === "alert" ? ALERT_TONE : KIND_TONES[item.kind]

// Each dispatcher's own colour on its name, so the two read apart at a glance.
const POSTER_TONES: Record<(typeof DISPATCHER_SLOT_LABELS)[number], string> = {
  Alpha: "text-info",
  Bravo: "text-bravo",
}

// A dispatcher's tone by its role, never by a name that merely reads Alpha, so a worker named alpha keeps the text's colour.
const posterTone = (from: string): string | undefined => {
  const role = roleLabel(from)
  return role && role in POSTER_TONES ? POSTER_TONES[role as keyof typeof POSTER_TONES] : undefined
}

// A control in a card's band: its tick, its pin, its drag handle and its chevron, muted icons at the band's own size, lit on hover.
const BAND_BUTTON =
  "hover:text-foreground text-muted-foreground -m-1 rounded-sm p-1 outline-none disabled:opacity-50"

// The item's kind as an icon and a word, its id, who posted it, and Updated when it changed since his last look, in one muted band across the pane at the card's start, ending in one time, a tick, its pin, its drag handle and its chevron: the only place an item says what it is, and all a card collapsed by hand shows. A click on the band's own space opens or folds the card; one on the poster, the time, a link or a button does only its own job.
function KindBand({
  busy,
  chevron,
  focusHeld,
  handle,
  item,
  fresh,
  now,
  onRead,
  onToggle,
  pin,
  replying,
  unread,
  updated,
}: {
  busy: boolean
  chevron: ReactNode
  focusHeld: boolean
  handle: ReactNode
  item: InboxItem
  fresh: boolean
  now: number
  onRead: () => void
  onToggle: () => void
  pin: ReactNode
  replying: boolean
  unread: boolean
  updated: boolean
}) {
  const Icon = iconOf(item)
  const kind = item.kind === "draft" ? `${kindWord(item)} to ${item.preview.to}` : kindWord(item)
  const changed = changedAt(item)
  return (
    // a muted band the pane's full width, its words where they sat, so its icon stays over the title's
    <div className="-mx-(--pane-x) text-xs">
      <p
        className="bg-muted text-foreground flex cursor-pointer flex-wrap items-center gap-x-1.5 px-(--pane-x) py-1"
        onClick={(event) => {
          if (!(event.target as Element).closest("a, button, time, [aria-description]")) {
            event.stopPropagation()
            onToggle()
          }
        }}
      >
        {/* in the title's LEAD box, 2px on, so the band's words start where the title's do */}
        <span className={cn(LEAD, "me-0.5")}>
          <Icon className={cn("size-3.5", kindTone(item))} aria-hidden />
        </span>
        <span>{kind}</span>
        <span aria-hidden>·</span>
        <span className="font-mono">{itemTag(item)}</span>
        <span aria-hidden>·</span>
        <Hint content={item.from}>
          <span className={posterTone(item.from)}>{agentLabel(item.from)}</span>
        </Hint>
        {updated && (
          <>
            <span aria-hidden>·</span>
            <span className="text-info">Updated</span>
          </>
        )}
        {focusHeld && (
          <>
            <span aria-hidden>·</span>
            <Hint content="It came in while focus stands, so it counts once focus ends">
              <span className="text-muted-foreground">Quiet</span>
            </Hint>
          </>
        )}
        {/* the item the composer's words name as re #iN, until they are sent */}
        {replying && (
          <>
            <span aria-hidden>·</span>
            <Badge variant="outline" className="text-2xs h-4 px-1.5">
              Replying
            </Badge>
          </>
        )}
        {/* at the right end one time, the last change, then a tick: one to mark it read, two once read, muted */}
        <span className="ml-auto flex items-center gap-1.5">
          {/* plain text on the default cursor, reading when it was read on hover once it is */}
          <time
            dateTime={changed ?? item.createdAt}
            className="group/time cursor-default select-none"
          >
            <span className={cn(item.readAt && "group-hover/time:hidden")}>
              {`${changed ? "updated" : "posted"} ${relativeTime(changed ?? item.createdAt, new Date(now))}`}
            </span>
            {item.readAt && (
              <span className="hidden group-hover/time:inline">
                {`read ${relativeTime(item.readAt, new Date(now))}`}
              </span>
            )}
          </time>
          {unread && !config.hosted ? (
            <Hint content="Mark as read">
              <button
                type="button"
                aria-label="Mark as read"
                className={BAND_BUTTON}
                disabled={busy}
                onClick={onRead}
              >
                <RiCheckLine className="size-3.5" aria-hidden />
              </button>
            </Hint>
          ) : fresh && item.pinnedAt ? null : (
            <Hint content={item.readAt ? `Read ${fullTime(item.readAt)}` : "Read"}>
              <RiCheckDoubleLine className="text-muted-foreground size-3.5" aria-label="Read" />
            </Hint>
          )}
          {pin}
          {handle}
          {chevron}
        </span>
      </p>
    </div>
  )
}

// Where the item points, its PR, ticket or thread, above its title, or why it has no link: the one place every card kind puts its link, an answered one's result included.
function Place({ item, onOpen }: { item: InboxItem; onOpen?: () => void }) {
  const place = cardLink(item)
  if (!place) return null
  return (
    <div className="text-muted-foreground flex gap-2 text-xs">
      <span className={LEAD} />
      {"href" in place ? (
        <a
          href={place.href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-foreground inline-flex min-w-0 items-center gap-1 hover:underline"
          onClick={onOpen}
        >
          {place.label}
          <RiExternalLinkLine className="size-3 shrink-0" aria-hidden />
        </a>
      ) : (
        <span className="min-w-0">No link: {place.reason}</span>
      )}
    </div>
  )
}

// The words a session wrote, as they were written: every line break kept and nothing rendered, so what is approved is what was read, a rule at its left rather than a background marking it as quoted.
const QUOTE = "text-foreground border-l-2 pl-3 break-words whitespace-pre-wrap"

// An ask's words render as a chat message's do, line breaks kept, so a fenced block shows highlighted with its copy button; a Slack message's stay QUOTE, since they are sent exactly as written. Its lines are roomy, on the card's own background.
const ASK_QUOTE =
  "text-foreground min-w-0 break-words leading-relaxed [&_[data-slot=alert-description]]:text-xs [&_[data-slot=alert]]:text-xs [&_[data-streamdown=inline-code]]:text-xs [&_table]:text-xs"

// The card's own boxes (a note, a reply) write small, under the ask they answer; md: beats Textarea's own md:text-sm
const BOX = "text-xs md:text-xs"

// Approve reads green and Deny red, on a muted wash that deepens when picked, the same on a choice and on a footer button, dark theme included, where the outline Button's own border and hover would win.
const SIDE_TONES: Record<"approve" | "deny", string> = {
  approve:
    "border-success/30 bg-success/10 hover:bg-success/15 dark:border-success/30 dark:bg-success/10 dark:hover:bg-success/15 data-checked:border-success data-checked:bg-success/20 dark:data-checked:bg-success/20",
  deny: "border-destructive/30 bg-destructive/10 hover:bg-destructive/15 dark:border-destructive/30 dark:bg-destructive/10 dark:hover:bg-destructive/15 data-checked:border-destructive data-checked:bg-destructive/20 dark:data-checked:bg-destructive/20",
}

// Draft saves without sending, so it takes amber between Send's green and Discard's red.
const DRAFT_TONE =
  "border-warning/30 bg-warning/10 hover:bg-warning/15 dark:border-warning/30 dark:bg-warning/10 dark:hover:bg-warning/15"

// The rows as the card's choices, numbered for the keys 1 on, each a checkbox ticked by ticks on a multiSelect ask, else a radio checked by pick. While the card is busy (its answer on its way, or it has just moved under the owner) they stay enabled, dimmed and busy, and take no click or key: Questionnaire counts a disabled choice as no answer, so disabling them would mark a card Send already checked invalid.
export function AskChoices({
  busy,
  choices,
  off = null,
  paused,
  pick,
  setPick,
  ticks,
}: {
  busy: boolean
  choices: Choices
  // why no go row can be picked now, while its card cannot show what it approves
  off?: string | null
  paused: boolean
  pick: number | null
  setPick: (pick: number) => void
  ticks?: number[]
}) {
  const yesNo = choices.shape === "yes-no"
  return (
    <QuestionnaireChoices
      aria-busy={busy || undefined}
      className={cn(busy && "pointer-events-none opacity-50")}
    >
      {choices.rows.map((row) => {
        // a yes or no reads Approve or Deny over its own label; a lettered row reads its letter and label over its description
        const word = yesNo ? (row.go ? "Approve" : "Deny") : `${row.letter}. ${row.label}`
        const said = yesNo && row.label !== word ? [row.label, row.description] : [row.description]
        const held = row.go ? off : null
        return (
          <Hint key={row.index} content={paused ? PAUSED_WHY : held}>
            <QuestionnaireChoice
              aria-disabled={held !== null || undefined}
              checked={ticks ? ticks.includes(row.index) : pick === row.index}
              // a yes or no's keys 1 and 2 still pick a side, with no number badge drawn
              className={cn(
                "text-xs",
                yesNo && "[&_[data-slot=questionnaire-choice-shortcut]]:hidden!",
                SIDE_TONES[row.go ? "approve" : "deny"],
                // the choice's own hidden input takes the pointer, so it drops the hand too
                held !== null &&
                  "cursor-default opacity-50 [&_[data-slot=questionnaire-choice-input]]:cursor-default",
              )}
              value={`${row.letter}: ${row.label}`}
              onChange={() => {
                if (!busy && held === null) setPick(row.index)
              }}
            >
              <span className="font-medium">{word}</span>
              {said.map((line, at) =>
                line ? (
                  <QuestionnaireChoiceDescription key={at}>{line}</QuestionnaireChoiceDescription>
                ) : null,
              )}
            </QuestionnaireChoice>
          </Hint>
        )
      })}
    </QuestionnaireChoices>
  )
}

// A signature of an ask's questions, so the card drops its picks and steps back to the first when an in-place edit grows, shrinks, reorders or rewords them, since the picks are held by position and a stale one would land on another question.
export function picksKey(questions: AskQuestion[]): string {
  return JSON.stringify(questions.map((q) => [q.question, q.options.map((o) => o.label)]))
}

// A signature of a single-question ask's choice rows, so the card drops its kept pick when an in-place edit changes, reorders or rewords them, since the pick is held by position; picksKey does the same for a multi-question ask.
export function choicesKey(choices: Choices | null, ticking = false): string {
  if (!choices) return "[]"
  return JSON.stringify([
    choices.shape,
    choices.rows.map((r) => [r.label, r.letter, r.go]),
    // a multiSelect ask's ticks never land on the same rows taking one pick, nor its pick on ticks
    ...(ticking ? ["ticks"] : []),
  ])
}

// One question of a multi-question ask as the card's choices, numbered for the keys 1 on, with the recommended option badged where it sits; the pick is this question's own, so stepping between questions keeps each. Busy dims them and takes no click, as AskChoices does.
function QuestionChoices({
  busy,
  paused,
  pick,
  question,
  setPick,
}: {
  busy: boolean
  paused: boolean
  pick: number | null
  question: AskQuestion
  setPick: (index: number) => void
}) {
  return (
    <QuestionnaireChoices
      aria-busy={busy || undefined}
      className={cn(busy && "pointer-events-none opacity-50")}
    >
      {question.options.map((row) => (
        <Hint key={row.index} content={paused ? PAUSED_WHY : undefined}>
          <QuestionnaireChoice
            checked={pick === row.index}
            className={cn("text-xs", SIDE_TONES.approve)}
            value={`${row.letter}: ${row.label}`}
            onChange={() => {
              if (!busy) setPick(row.index)
            }}
          >
            <span className="flex items-center gap-2 font-medium">
              <span>
                {row.letter}. {row.label}
              </span>
              {question.recommended === row.index && <Badge variant="secondary">Recommended</Badge>}
            </span>
            {row.description && (
              <QuestionnaireChoiceDescription>{row.description}</QuestionnaireChoiceDescription>
            )}
          </QuestionnaireChoice>
        </Hint>
      ))}
    </QuestionnaireChoices>
  )
}

// What the other side has said so far, one gist line per message with who said it, above the reply it leads to; each gist renders as transcript text until its renderer lands5's renderer lands.
function SoFar({ thread }: { thread?: { said: string; who: string }[] }) {
  if (!thread) return null
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-muted-foreground text-xs font-medium">So far</p>
      <ul className="text-muted-foreground flex flex-col gap-1">
        {thread.map((line, index) => (
          <li key={index} className="flex min-w-0 gap-1">
            <span className="shrink-0 font-medium">{line.who}:</span>
            <div className="min-w-0 break-words">
              <TranscriptMarkdown card>{line.said}</TranscriptMarkdown>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

// Under a Slack send's files while it is open: that its go shares them into the same thread (uploadsOn).
function UploadMark({ item }: { item: InboxItem }) {
  const on = uploadsOn(item)
  if (!on || item.kind === "update" || !("attachments" in item.preview)) return null
  const count = item.preview.attachments?.length ?? 0
  return (
    <p className="text-muted-foreground text-xs">
      {filesCount(count)} · uploads on {on}
    </p>
  )
}

// An ask's words and files, and a read-only update's, which shows them with no Approve.
function Shown({ preview }: { preview: Pick<InboxUpdate, "attachments" | "links" | "text"> }) {
  return (
    <>
      {preview.text && (
        <div className={ASK_QUOTE}>
          <TranscriptMarkdown card links={preview.links}>
            {preview.text}
          </TranscriptMarkdown>
        </div>
      )}
      {preview.attachments ? <Attachments items={preview.attachments} /> : null}
    </>
  )
}

// How long a shown value stays on screen before it hides itself.
const REVEAL_SHOWN_MS = 30_000

// A reveal card's value: masked until Show, which fetches it and hides it again after REVEAL_SHOWN_MS, on Hide or when the card folds; Copy fetches it straight to the clipboard and never draws it. It lives in this state alone.
function RevealField({ id }: { id: string }) {
  const [value, setValue] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (value === null) return
    const hide = setTimeout(() => setValue(null), REVEAL_SHOWN_MS)
    return () => clearTimeout(hide)
  }, [value])
  const reveal = async (use: (value: string) => unknown) => {
    setError(null)
    try {
      await use(await revealSecret(id))
    } catch (failure) {
      setError((failure as Error).message)
    }
  }
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <code
          aria-label="Value"
          className="border-input min-w-0 flex-1 truncate rounded-md border px-2.5 py-1.5 font-mono text-xs"
        >
          {value ?? "\u25CF".repeat(12)}
        </code>
        <Button
          size="sm"
          type="button"
          variant="outline"
          onClick={() => (value === null ? void reveal(setValue) : setValue(null))}
        >
          {value === null ? (
            <RiEyeLine data-icon="inline-start" />
          ) : (
            <RiEyeOffLine data-icon="inline-start" />
          )}
          {value === null ? "Show" : "Hide"}
        </Button>
        <Button
          size="sm"
          type="button"
          variant="outline"
          onClick={() => void reveal((got) => copyToClipboard(got, "Copied"))}
        >
          <RiFileCopyLine data-icon="inline-start" />
          Copy
        </Button>
      </div>
      {error ? <p className="text-destructive text-xs">{error}</p> : null}
    </div>
  )
}

// Exactly what Approve does, the card's description: our own words around the session's, a Slack message's plain text that hides nothing and an ask's rendered as its chat would show them.
function Preview({ item }: { item: Extract<InboxItem, { kind: "decision" }> }) {
  const preview = item.preview
  const changes = useAcceptChanges(item)
  switch (preview.type) {
    case "ask":
      // an ask with options or questions says what each one does in its choices, so its text stands alone above them
      return (
        <>
          {!preview.options && !preview.approve && !preview.questions && (
            <p>On Approve, {agentLabel(item.from)} does this:</p>
          )}
          <Shown preview={preview} />
        </>
      )
    case "slack":
      return (
        <>
          <SoFar thread={preview.thread} />
          <p>On Approve, {preview.to} gets:</p>
          <p className={QUOTE}>{preview.text}</p>
          {preview.attachments ? <Attachments items={preview.attachments} /> : null}
          <UploadMark item={item} />
        </>
      )
    case "ship":
      return (
        <>
          <p>
            On Approve, main moves to <code className="font-mono">{preview.sha.slice(0, 7)}</code>{" "}
            and the installed skills update. {preview.prs.length} pull request
            {preview.prs.length === 1 ? "" : "s"}:
          </p>
          <ul className="text-foreground list-disc pl-5">
            {preview.prs.map((pr) => (
              <li key={pr.number}>
                {pr.url ? (
                  <a
                    href={pr.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary font-medium underline"
                  >
                    #{pr.number}
                  </a>
                ) : (
                  `#${pr.number}`
                )}{" "}
                {pr.title}
              </li>
            ))}
          </ul>
        </>
      )
    case "ticket":
      return (
        <>
          <p>
            On Approve, a new ticket is filed in {preview.team}: {preview.title}
          </p>
          <div className={ASK_QUOTE}>
            <TranscriptMarkdown card on="muted">
              {preview.body}
            </TranscriptMarkdown>
          </div>
        </>
      )
    case "delete":
      return (
        <>
          <p>On Approve, this is deleted:</p>
          <p className={QUOTE}>{preview.what}</p>
          <TranscriptMarkdown card>{`Why: ${preview.why}`}</TranscriptMarkdown>
        </>
      )
    case "schema":
      return (
        <>
          <p>On Approve, this schema is applied:</p>
          <div className={ASK_QUOTE}>
            <TranscriptMarkdown card on="muted">
              {preview.shape}
            </TranscriptMarkdown>
          </div>
        </>
      )
    case "budget":
      return (
        <>
          <p>On Approve, {preview.amount} is spent.</p>
          <p className="break-words whitespace-pre-wrap">Why: {preview.why}</p>
        </>
      )
    case "secret":
      if (preview.sink.type === "keychain")
        return (
          <p>
            On Submit, the value is saved in this computer's secret store as its{" "}
            <code className="font-mono">{preview.sink.item}</code> item. It is kept nowhere else.
          </p>
        )
      return (
        <p>
          On Submit, the value goes to <code className="font-mono">{preview.key}</code> in Vercel
          project <code className="font-mono">{preview.sink.project}</code> ({preview.sink.scope})
          for {preview.sink.environments.join(", ")}. It is kept nowhere.
        </p>
      )
    case "accept":
      if (preview.more?.length)
        return (
          <>
            <p>
              On Approve, the dashboard accepts these proposals in order, and stops at the first
              that fails:
            </p>
            <ol className="list-decimal space-y-3 pl-5">
              {[preview, ...preview.more].map((proposal, at) => (
                <li key={at} className="space-y-1.5">
                  the proposed {proposal.kind} <code className="font-mono">{proposal.key}</code> in{" "}
                  {proposal.scope}, as it reads at{" "}
                  <code className="font-mono">{proposal.rev.slice(0, 7)}</code>
                  <AcceptChange read={changes[at]} />
                </li>
              ))}
            </ol>
            <p className="break-words whitespace-pre-wrap">Why: {preview.why}</p>
          </>
        )
      return (
        <>
          <p>
            On Approve, the dashboard accepts the proposed {preview.kind}{" "}
            <code className="font-mono">{preview.key}</code> in {preview.scope}, as it reads at{" "}
            <code className="font-mono">{preview.rev.slice(0, 7)}</code>.
          </p>
          <AcceptChange read={changes[0]} />
          <p className="break-words whitespace-pre-wrap">Why: {preview.why}</p>
        </>
      )
    case "apps":
      return (
        <>
          <p>
            On Approve, the dashboard {preview.change === "add" ? "adds" : "removes"}{" "}
            <code className="font-mono">{preview.app}</code>{" "}
            {preview.change === "add" ? "to" : "from"} your apps, which no session may drive.
          </p>
          <p className="break-words whitespace-pre-wrap">Why: {preview.why}</p>
        </>
      )
    case "clone":
      // each repo and the very folder Approve fills, in the order it clones them
      return (
        <>
          <p>
            On Approve, the dashboard clones these repos into this machine&apos;s extensions, in
            order, and stops at the first that fails. Then it copies the guards&apos; lists from
            this checkout into your login&apos;s lists, keeping each one already there. It makes no
            repo.
          </p>
          <ol className="list-decimal pl-5">
            {preview.repos.map((repo) => (
              <li key={repo.scope}>
                <code className="font-mono break-all">{repo.repo}</code> into{" "}
                <code className="font-mono break-all">{repo.folder}</code>
              </li>
            ))}
          </ol>
          <p className="break-words whitespace-pre-wrap">Why: {preview.why}</p>
        </>
      )
    case "reveal":
      return (
        <>
          <p>
            Shows the <code className="font-mono break-all">{preview.service}</code> item from this
            computer&apos;s secret store here when you click Show or Copy. It is kept nowhere else.
          </p>
          <p className="break-words whitespace-pre-wrap">Why: {preview.why}</p>
          {item.status === "open" && !isArchived(item) && !config.hosted && (
            <RevealField id={item.id} />
          )}
        </>
      )
    case "grant":
      return (
        <>
          <p>
            On Approve, System Settings opens at Privacy &amp; Security &gt;{" "}
            {preview.permission === "accessibility" ? "Accessibility" : "Screen Recording"}, where
            you turn it on for the app that runs {agentLabel(item.from)}, and{" "}
            {agentLabel(item.from)} checks it again.
          </p>
          <p className="break-words whitespace-pre-wrap">Why: {preview.why}</p>
        </>
      )
    case "root":
      // a peer's card names the machine and how its one password is used; an install shows the very program text sudo or pkexec runs and each script's hash it checks, so the owner approves the exact bytes
      if (preview.machine)
        return preview.step === "install" ? (
          <>
            <p>
              On Approve, the Dashboard copies each script below to {preview.machine}, then runs
              this program there as root through sudo, with the admin password from your secret
              card. The password is used once, then deleted from this computer. It copies each
              script into <code className="font-mono">{ROOT_DIR}</code> only if its sha256 matches,
              then lets your user on {preview.machine} run those scripts alone as root with no
              password, through <code className="font-mono">{PEER_RULE}</code>.
            </p>
            <ul className="list-disc pl-5">
              {preview.scripts?.map((script) => (
                <li key={script.name}>
                  <code className="font-mono">{script.name}</code>:{" "}
                  <code className="font-mono break-all">{script.sha256}</code>
                </li>
              ))}
            </ul>
            <pre className={`${QUOTE} font-mono text-xs`}>{PEER_INSTALL_TEXT}</pre>
            <p>
              To undo it: remove <code className="font-mono">{PEER_RULE}</code> and{" "}
              <code className="font-mono">{PEER_POLICY}</code> on {preview.machine}.
            </p>
            <p className="break-words whitespace-pre-wrap">Why: {preview.why}</p>
          </>
        ) : (
          <>
            <p>
              On Approve, the Dashboard checks{" "}
              <code className="font-mono break-all">
                {ROOT_DIR}/{preview.step}
              </code>{" "}
              on {preview.machine}, then runs it there as root, with no password, through the rule
              its install card set up. {ROOT_STEPS[preview.step].what}.
            </p>
            <p>
              To undo it: {ROOT_STEPS[preview.step].undo}, on {preview.machine}.
            </p>
            <p className="break-words whitespace-pre-wrap">Why: {preview.why}</p>
          </>
        )
      return preview.step === "install" ? (
        <>
          <p>
            On Approve, your computer asks for your password in its own window, then runs this
            program as root. It copies each script below into{" "}
            <code className="font-mono">{ROOT_DIR}</code> only if its sha256 matches.
          </p>
          <ul className="list-disc pl-5">
            {preview.scripts?.map((script) => (
              <li key={script.name}>
                <code className="font-mono">{script.name}</code>:{" "}
                <code className="font-mono break-all">{script.sha256}</code>
              </li>
            ))}
          </ul>
          {preview.ca ? (
            <p>
              It also keeps the Dashboard&apos;s certificate as root, only if its sha256 is{" "}
              <code className="font-mono break-all">{preview.ca.sha256}</code>. A new certificate
              needs a new install card.
            </p>
          ) : (
            <p>
              The Dashboard has no certificate yet, so chromium-ca refuses until a later install
              card carries one.
            </p>
          )}
          <pre className={`${QUOTE} font-mono text-xs`}>{INSTALL_TEXT}</pre>
          <p className="break-words whitespace-pre-wrap">Why: {preview.why}</p>
        </>
      ) : (
        <>
          <p>
            On Approve, your computer asks for your password in its own window, then runs{" "}
            <code className="font-mono break-all">
              {ROOT_DIR}/{preview.step}
            </code>{" "}
            as root. {ROOT_STEPS[preview.step].what}.
          </p>
          <p>To undo it: {ROOT_STEPS[preview.step].undo}.</p>
          <p className="break-words whitespace-pre-wrap">Why: {preview.why}</p>
        </>
      )
    case "guard":
      // the key, scope and value exactly as Approve writes them, the value as its JSON
      return (
        <>
          <p>
            On Approve, the dashboard{" "}
            {preview.value === undefined ? "takes the guard setting" : "sets the guard setting"}{" "}
            <code className="font-mono">{preview.key}</code> at{" "}
            <code className="font-mono">{preview.scope}</code>
            {preview.value === undefined ? " back to its default." : " to:"}
          </p>
          {preview.value !== undefined && (
            <pre className={`${QUOTE} font-mono text-xs`}>
              {JSON.stringify(preview.value, null, 2)}
            </pre>
          )}
          <p className="break-words whitespace-pre-wrap">Why: {preview.why}</p>
        </>
      )
    case "own":
      // the one row and the change Approve asks for; Approve's result line says what it found there
      return (
        <>
          <p>
            On Approve, the dashboard {preview.own ? "marks" : "unmarks"}{" "}
            <code className="font-mono">{preview.key}</code> as your own account in{" "}
            <code className="font-mono">usage.accounts</code> at{" "}
            <code className="font-mono">{preview.scope}</code>: Own{" "}
            {preview.own ? "off → on" : "on → off"}. Every other account stays as it is.
          </p>
          <p className="break-words whitespace-pre-wrap">Why: {preview.why}</p>
        </>
      )
  }
}

const PAUSED_WHY = "This item just moved: its buttons wake in a moment"

// Pick a time's field starts at 09:00, the hour the fixed choices use.
const PICKED_TIME = "09:00"

// The one question each card's Questionnaire holds, shown from the first render.
const QUESTION = "item"

type Answer = (
  action: InboxAction,
  text?: string,
  option?: number,
  options?: number[],
) => Promise<void>

// Opens a folded card to its full self, a reply's its answers and Later back, or folds it again (a dashboard user: "Maybe add a simple shortcut to be able to re-expand it, just like it automatically compacts"); E does the same with focus in the card, as its tooltip says, the scroll bar's Kbd pattern.
function Reopen({ open, setOpen }: { open: boolean; setOpen: (open: boolean) => void }) {
  const label = open ? "Collapse" : "Expand"
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            aria-expanded={open}
            aria-keyshortcuts="E"
            className={BAND_BUTTON}
            data-chevron
            onClick={() => setOpen(!open)}
          >
            <RiArrowDownSLine
              className={cn("size-3.5 motion-safe:transition-transform", open && "rotate-180")}
              aria-hidden
            />
          </button>
        }
      />
      <TooltipContent className="flex items-center gap-2">
        {label}
        <Kbd>E</Kbd>
      </TooltipContent>
    </Tooltip>
  )
}

// Later (put an ask away until a time, and it asks again then, which is not a schedule), an icon beside Reply: the fixed times, each with its day and time, or Pick a time, whose row the card draws as its own footer line, since this right group never wraps; the item leaves the list and the count until then.
function Schedule({
  busy,
  held,
  hold,
  onSchedule,
  setPicking,
}: {
  busy: boolean
  held: string | undefined
  hold: { className?: string; focusableWhenDisabled?: boolean }
  onSchedule: (at: string) => void
  setPicking: (picking: boolean) => void
}) {
  const zone = useOwnerZone()
  return (
    <DropdownMenu>
      <Hint content={held ?? "Later: put it away until a time, then it asks again"}>
        <DropdownMenuTrigger
          render={
            <Button aria-label="Later" size="icon-sm" variant="outline" disabled={busy} {...hold} />
          }
        >
          <RiZzzLine />
        </DropdownMenuTrigger>
      </Hint>
      {/* a key in the menu stays in the menu, since a decision's form would read a digit as its shortcut */}
      <DropdownMenuContent
        align="start"
        className="w-auto"
        onKeyDown={(event) => event.stopPropagation()}
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel>Ask again{zone ? ` (${zone})` : ""}</DropdownMenuLabel>
          {zone && <LaterTimes onSchedule={onSchedule} zone={zone} />}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => setPicking(true)}>Pick a time…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// Later's fixed times, a part of its own so they are worked out only while the menu is open.
function LaterTimes({ onSchedule, zone }: { onSchedule: (at: string) => void; zone: string }) {
  return scheduleChoices(new Date(), zone).map((choice) => (
    <DropdownMenuItem key={choice.label} onClick={() => onSchedule(choice.at)}>
      {choice.label}
      <DropdownMenuShortcut>{choice.when}</DropdownMenuShortcut>
    </DropdownMenuItem>
  ))
}

// A key on a card as cardKey and reopenKey read it.
const keyOf = (event: KeyboardEvent): CardKey => {
  const target = event.target
  return {
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    isComposing: event.nativeEvent.isComposing,
    key: event.key,
    keyCode: event.keyCode,
    metaKey: event.metaKey,
    repeat: event.repeat,
    shiftKey: event.shiftKey,
    target:
      target instanceof HTMLTextAreaElement
        ? "box"
        : target instanceof HTMLInputElement && target.type === "radio"
          ? "choice"
          : "elsewhere",
  }
}

// One write, its pending state on until the reads after it are in, and whether it went through, a refusal shown in its own words; out here, since React Compiler skips a whole component that holds a `finally`.
export const runWrite = async (
  write: () => Promise<unknown>,
  {
    after,
    setError,
    setPending,
  }: {
    after: () => Promise<unknown>
    setError: (words: string | null) => void
    setPending: (pending: boolean) => void
  },
): Promise<boolean> => {
  setPending(true)
  setError(null)
  try {
    await write()
    return true
  } catch (failure) {
    setError((failure as Error).message)
    return false
  } finally {
    await after()
    setPending(false)
  }
}

// Drops what was typed or picked on each card that can take no more; the list calls it, since a shelf nobody has opened draws no card to do so.
export const dropKept = (items: readonly InboxItem[]) => {
  for (const item of items) {
    if (schedulable(item)) continue
    const key = cardDraftKey(item.id)
    if (readDrafts()[key]) saveDraft(key, { attachments: [], text: "" })
    if (readPicks()[item.id]) savePicks(item.id, EMPTY_PICKS)
  }
}

// What a card reads of the dashboard: Playground's live session, whose composer, the page's or the aside's, takes a Reply's hand, the primary dispatcher's name and the two ways to it. The list hands it down, one value while these stay, since the dashboard's own moves at every live update.
type ToChat = Pick<Outbox, "reply" | "send"> & { chat: string | null; dispatcher: string | null }

// One item as a card: its band, place line and title, then what Approve does or a draft's words, then, once answered or settled, the result on its own line above the footer, wrapping freely, then one footer row with an open card's actions on the left and, on the right, its verbs (verbs()), then Reply. The same card sits on every shelf; one that folds by default (foldsByDefault()) shows its band, place line, title, result line and row of choices until opened.
export function InboxCard({
  defaultOpen = false,
  focusHeld = false,
  item,
  marked,
  now,
  onBack,
  paused,
  shelf = "inbox",
  toChat,
  unfold = false,
  updated,
}: {
  // a card that folds by default starts opened, as a click on it opens it
  defaultOpen?: boolean
  // it came in while focus stands, so it waits uncounted until focus ends
  focusHeld?: boolean
  item: InboxItem
  marked: boolean
  now: number
  // Move back's click, before its answer, so the list shows the card at its top rather than behind the pill
  onBack?: (id: string) => void
  paused: boolean
  shelf?: Shelf
  toChat: ToChat
  // the card a link, a sidebar row, the Inbox square or the pill asked for, which opens unfolded
  unfold?: boolean
  updated: boolean
}) {
  const { chat, dispatcher } = toChat
  const queryClient = useQueryClient()
  // what the card answers: everything on a local stack, and on the hosted build its answer, Later and Done where the relay carries them
  const writes = useYardWrites()
  const answers = writes.answers(item)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Check it for me sends its note once
  const [asked, setAsked] = useState(false)
  // a draft's words, editable where they stand, and kept under the card's own key while they can still change (open, or a reply its poster is not done with), so a list refresh or a shelf move that remounts the card gives back what he typed
  const posted = item.kind === "draft" ? item.preview.text : ""
  const keeps = item.kind === "draft" && schedulable(item)
  const keptKey = cardDraftKey(item.id)
  const [kept] = useState(() => (keeps ? readDrafts()[keptKey] : undefined))
  // kept words typed over an earlier text of the poster's give way to his newer one, as a live edit does below (PG-3176)
  const [start] = useState(() => cardStart(kept, posted))
  const [draft, setDraft] = useState(start.draft)
  // his words a poster's edit replaced, one click from coming back until the next edit or the card closes
  const [restorable, setRestorable] = useState(start.waiting)
  const [saveKept] = useState(() => draftSaver(keptKey, kept))
  // his words are kept with the poster's text they were typed over, waiting ones included, so a remount shows the poster's newer text and gives back Restore my edit
  useEffect(() => {
    if (keeps) saveKept(cardKept(draft, posted, restorable))
  }, [draft, keeps, posted, restorable, saveKept])
  // the poster's bun run ask edit always replaces the words in place, his own kept to restore (PG-3176)
  const [synced, setSynced] = useState(posted)
  if (posted !== synced) {
    setSynced(posted)
    const next = posterEdit(draft, synced, posted)
    setDraft(next.draft)
    setRestorable(next.waiting)
  }
  // a multi-question ask's picks, one option index per question, and the question in sight, held below as the single pick is so the card steps through them before its Submit sends them all at once
  const questions = item.kind === "decision" ? questionsOf(item.preview) : []
  const multi = questions.length > 0
  // a single-question ask's choice rows, used both for the signature below and the pick's row further down
  const choices = multi ? null : decisionChoices(item)
  // a multiSelect ask's rows are checkboxes, every one ticked going with its Send (PG-3177)
  const ticking = choices !== null && item.kind === "decision" && multiSelect(item.preview)
  // the card's answer in progress is kept under its id while it can still take it, and the list drops it after (dropKept), so it stays in step with a draft card's words
  const keepsAnswer = item.kind === "decision" && schedulable(item)
  // the card's answer in progress comes back after a list refresh or a shelf move remounts it (ask-picks store), as a draft card's words do: its pick(s), the question in sight and the Note, read once under its own id while it still keeps an answer; the pick(s) and step are taken only while the signature still matches, so a stale pick never lands on another option, while the Note stands on its own
  const sig = multi ? picksKey(questions) : choicesKey(choices, ticking)
  const [restored] = useState(() => (keepsAnswer ? (readPicks()[item.id] ?? null) : null))
  const sigKept =
    restored !== null &&
    restored.sig === sig &&
    restored.picks.length === questions.length &&
    restored.step < Math.max(questions.length, 1)
  const [pick, setPick] = useState<number | null>(sigKept ? restored.pick : null)
  const [picks, setPicks] = useState<(number | null)[]>(
    sigKept ? restored.picks : questions.map(() => null),
  )
  // a multi-question ask's comment on each question, held by position as its picks are
  const [comments, setComments] = useState<string[]>(
    sigKept && restored.comments.length === questions.length
      ? restored.comments
      : questions.map(() => ""),
  )
  const [ticks, setTicks] = useState<number[]>(sigKept ? restored.ticks : [])
  const [step, setStep] = useState(sigKept ? restored.step : 0)
  // an in-place bun run ask edit can change the questions or a single ask's options under an open card; when the signature moves, drop the pick, picks, comments and step back to the first, as the draft text resyncs above, so a stale pick or comment never lands on another question
  const [syncedPicks, setSyncedPicks] = useState(() => sig)
  if (sig !== syncedPicks) {
    setSyncedPicks(sig)
    setPick(null)
    setPicks(questions.map(() => null))
    setComments(questions.map(() => ""))
    setTicks([])
    setStep(0)
  }
  const [note, setNote] = useState(restored?.note ?? "")
  useEffect(() => {
    if (keepsAnswer) savePicks(item.id, { comments, note, pick, picks, sig, step, ticks })
  }, [comments, item.id, keepsAnswer, note, pick, picks, sig, step, ticks])
  // a secret ask's value, held only until Submit hands it on, then cleared
  const [secret, setSecret] = useState("")
  const secretKey =
    item.kind === "decision" && item.preview.type === "secret" ? item.preview.key : null
  const secretAsk = secretKey !== null
  // a secret ask's or a reveal card's Reply stays in its own box, never the chat's composer, so its value reaches no chat (the API refuses a reveal card's comment that holds its value)
  const keepsReply = secretAsk || (item.kind === "decision" && item.preview.type === "reveal")
  // set by such a card's empty-box Reply, so a muted line under its box says where the note goes, until the box holds text
  const [hinted, setHinted] = useState(false)
  const titleId = useId()
  const { isIn, land } = useLanded(item)
  // every write the card makes goes through here, and a card whose answer the relay does not carry sends nothing; a refusal shows in the Mac's own words
  const settle = async (write: () => Promise<unknown>) => {
    if (!answers) return false
    const after = async () => {
      await queryClient.invalidateQueries({ queryKey: INBOX_QUERY_KEY })
      // an own card's Approve writes usage.accounts, so Settings > Accounts reads its switch again
      if (item.kind === "decision" && item.preview.type === "own")
        await queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY })
      // an accept refused because its proposal moved on reads its change again, so the card says why
      if (item.kind === "decision" && item.preview.type === "accept")
        await queryClient.invalidateQueries({ queryKey: CHANGE_QUERY_KEY })
      // a guard card's Approve may turn a job on or off, so Settings > Jobs reads its switches again
      if (item.kind === "decision" && item.preview.type === "guard")
        await queryClient.invalidateQueries({ queryKey: JOBS_QUERY_KEY })
    }
    return runWrite(write, { after, setError, setPending })
  }
  // a write that moves the card says that it is in while the list does not load: at once when the list had failed already, else once its next read fails
  const send = async (write: () => Promise<unknown>) => {
    const sent = await settle(async () => {
      await write()
      land()
    })
    if (sent) land()
    return sent
  }
  const onProvide = () => {
    const value = secret
    setSecret("")
    return send(() => provideSecret(item, value))
  }
  // Schedule's picked time, drawn as its own footer line, since the card's right group never wraps
  const [picking, setPicking] = useState(false)
  const [day, setDay] = useState<Date | undefined>()
  const [time, setTime] = useState(PICKED_TIME)
  const [calendarOpen, setCalendarOpen] = useState(false)
  const when = pickedAt(day, time, new Date(now))
  const onSchedule = (at: string) => void send(() => scheduleItem(item.id, at))
  const closePicking = () => {
    setPicking(false)
    setDay(undefined)
    setTime(PICKED_TIME)
  }
  // every card opens and folds by its chevron, a click on its band or on a folded one, or E; one that folds by default (all but one that needs an answer now) starts folded, and a reply's card opens to its answers and Later; his own fold collapses it to its band alone (foldOf)
  const [toggled, setToggled] = useState<boolean | null>(defaultOpen ? true : null)
  const [unfolded, setUnfolded] = useState(false)
  if (unfold !== unfolded) {
    setUnfolded(unfold)
    if (unfold) setToggled(true)
  }
  const folds = foldsByDefault(item, now)
  const fold = foldOf(toggled, folds)
  const open = fold === "open"
  const folded = !open
  // its drag handle, the band's: Space lifts it, the arrows move it and Space drops it, within its group of its tab (the Inbox's DndContext)
  const {
    attributes,
    isDragging,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
  } = useSortable({ id: item.id })
  const outcome =
    item.kind === "update" || (reopenable(item) && folds && open) ? null : outcomeLine(item)
  // The taker's label in the outcome keeps the raw name on hover, as its band does: its first mention renders under the same Hint.
  const who = agentLabel(takenBy(item))
  const at = outcome === null ? -1 : outcome.indexOf(who)
  const untold = deliveryNote(item)
  // an answered multi-question ask's comment on each question, beside its pick
  const questionNoted =
    item.kind === "decision" && item.answer && "comments" in item.answer
      ? questionNotes(
          item.answer.options ? picksOf(item.preview, item.answer.options) : null,
          item.answer.comments,
        )
      : []
  const failed = sendFailed(item) && !untold
  const light = inboxLight(item)
  // a folded row keeps its verbs, and the answers that need nothing its body holds; Seen is the band's tick, on a card in his list he has not marked read, and reading answers nothing
  const buttons = verbs(item, shelf)
  const unread = buttons.includes("seen")
  // a pinned card offers no Seen, yet still shows as unread
  const fresh = item.readAt === null && shelf !== "done" && shelf !== "archived"
  // a pinned card leads its tab (orderInboxItems), its band's pin filled
  const pinned = Boolean(item.pinnedAt)
  // the hosted build's relay carries no read mark, so a click there leaves it to this Mac
  const read = () =>
    unread && !paused && !config.hosted ? void settle(() => markRead([item.id])) : undefined
  const busy = pending || paused || isIn
  // a row that just moved under him keeps its buttons focusable, dimmed and saying why, so focus stays put and a click meant for another item lands on none
  const hold = paused ? OFF_FOCUSABLE : {}
  const held = paused ? PAUSED_WHY : undefined
  const quiet = (outcome !== null && !failed) || (item.kind === "update" && item.readAt !== null)
  // the comment rides an answer as its note where the card still takes one, a secret's Submit aside, so its value travels alone
  const noted = outcome === null && item.kind !== "update" && !secretAsk
  const changes = useAcceptChanges(item)
  // an answer takes his comment as its note, and a multi-question ask's comment on each question with it, so the boxes empty once it is in; Archive and Move back, and any verb on a card that takes no answer, carry none, so his words stay
  const onAnswer: Answer = async (action, text, option, options) => {
    const carries = noted && action !== "archive" && action !== "unarchive"
    const sent = await send(() =>
      answerItem(
        item,
        action,
        text,
        note.trim() || undefined,
        option,
        options,
        carries ? questionComments(comments) : undefined,
        action === "approve" && changes.length > 0
          ? changes.map((read) => read.data?.base ?? "")
          : undefined,
      ),
    )
    if (sent && carries) {
      setNote("")
      setComments(questions.map(() => ""))
    }
  }
  // the box is shown and holds words that Enter sends as a reply, so Reply shows the key
  const enterSends = !folded && note.trim() !== ""
  const commentId = useId()
  // Reply with an empty box hands the card's ref to Playground's composer (a secret ask's, or any while that session is down, opens its own box), and with words opens a folded card to them or sends them alone; either box takes focus in the click's own frame, so a paste sent at once lands there
  const onReply = () => {
    const text = note.trim()
    const route = replyRoute({ chat: chat !== null, folded, secret: keepsReply, text })
    if (route === "composer" && chat) {
      flushSync(() => toChat.reply(chat, item.ref))
      document.getElementById(COMPOSER_ID)?.focus()
      return
    }
    if (route !== "send") {
      // only a folded card is opened, so one open by default still folds once answered
      if (folded) flushSync(() => setToggled(true))
      if (keepsReply && text === "") setHinted(true)
      document.getElementById(commentId)?.focus()
      return
    }
    const refused = secretAsk ? commentRefused(note, secret) : null
    if (refused) return setError(refused)
    void send(() => replyItem(item.id, text)).then((sent) => sent && setNote(""))
  }

  const title =
    unread && !config.hosted ? (
      <button type="button" className="text-left" onClick={read}>
        {item.title}
      </button>
    ) : (
      item.title
    )

  // why Approve is off, while an accept card cannot show its change; an Approve picked before then counts as no pick
  const off = approveOff(changes)
  // choices is the single ask's rows computed above, null for a multi-question ask; its footer sits in the form beside its Send while it is open, and every other card's answers from outside it
  const chosen = pick === null ? null : (choices?.rows[pick] ?? null)
  const picked = off !== null && chosen?.go ? null : chosen
  // what a multiSelect ask's Send sends: every ticked option, or None of these alone
  const ticked = ticking ? ticksAnswer(choices.rows, ticks) : null
  // every question of a multi-question ask answered, so its Submit may send them all at once
  const allPicked = multi && picks.every((p) => p !== null)
  // whether Send has an answer to send (every question picked, a tick answer, or a single pick), why not while it has none, and whether it sends a deny; a multi-question ask's Send stays on, since the Questionnaire's submit steps to its first question unanswered
  const ready = multi ? allPicked : ticking ? ticked !== null : picked !== null
  const sendOff = ready || multi ? null : sendWhy(picked)
  const sendsDeny = ticking ? ticked?.action === "deny" : !multi && picked !== null && !picked.go
  const footerInForm = (choices !== null || multi) && outcome === null && !folded
  const draftReady = item.kind === "draft" && outcome === null && !busy && draft.trim() !== ""
  const secretReady = secretAsk && outcome === null && !busy && secret.trim() !== ""
  // what Approve does, the card's description, kept once answered or archived, or what a read-only update shows; a folded card hides it
  const preview = folded ? null : item.kind === "decision" ? (
    <Preview item={item} />
  ) : item.kind === "update" && (item.preview.text || item.preview.attachments) ? (
    <Shown preview={item.preview} />
  ) : null
  // an answered or archived draft's words, read-only, as they went
  const sentWords =
    item.kind === "draft" ? (
      <div className="flex flex-col gap-3 text-sm">
        <SoFar thread={item.preview.thread} />
        <p className={QUOTE}>
          {(item.answer && "editedText" in item.answer && item.answer.editedText) ||
            item.preview.text}
        </p>
        {item.preview.attachments ? <Attachments items={item.preview.attachments} /> : null}
      </div>
    ) : null
  const body = folded ? null : outcome !== null ? (
    sentWords
  ) : choices ? (
    <AskChoices
      busy={busy}
      choices={choices}
      off={off}
      paused={paused}
      pick={picked === null ? null : pick}
      setPick={ticking ? (row) => setTicks((now) => tickRow(choices.rows, now, row)) : setPick}
      ticks={ticking ? ticks : undefined}
    />
  ) : secretAsk && !config.hosted ? (
    // masked, never saved by the browser, and a key here stays in the field; Enter submits; enabled while the card is paused, as the comment box is, so a paste in that second lands
    <Input
      aria-label={`Value for ${secretKey}`}
      autoComplete="new-password"
      className={BOX}
      data-1p-ignore
      data-lpignore="true"
      placeholder="Paste the value"
      readOnly={pending}
      spellCheck={false}
      type="password"
      value={secret}
      onChange={(event) => setSecret(event.target.value)}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key !== "Enter") return
        event.preventDefault()
        if (secretReady) void onProvide()
      }}
    />
  ) : item.kind === "draft" ? (
    <div className="flex flex-col gap-3 text-sm">
      <SoFar thread={item.preview.thread} />
      <div className="flex flex-col gap-1.5">
        {item.preview.thread && (
          <p className="text-muted-foreground text-xs font-medium">Your message</p>
        )}
        {!answers ? (
          <p className="whitespace-pre-wrap">{draft}</p>
        ) : (
          <>
            <Textarea
              aria-label={`Message to ${item.preview.to}`}
              className={BOX}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
            {restorable && (
              <Hint content="Its poster changed the message: put back the words you typed">
                <Button
                  size="xs"
                  variant="ghost"
                  className="text-muted-foreground self-start"
                  onClick={() => {
                    setDraft(restorable.text)
                    setRestorable(null)
                  }}
                >
                  <RiArrowGoBackLine data-icon="inline-start" />
                  Restore my edit
                </Button>
              </Hint>
            )}
          </>
        )}
      </div>
      {item.preview.attachments ? <Attachments items={item.preview.attachments} /> : null}
      <UploadMark item={item} />
    </div>
  ) : null

  // an answered or settled card's result is its description, read above the footer row and wrapping freely, so a long line never comes between its buttons; a multi-question ask shows it as a plain CardDescription, since its header sits outside every QuestionnaireItem and QuestionnaireDescription reads an item's context
  const resultClass = cn("min-w-0 text-xs", light && iconTone(light))
  const resultBody =
    outcome === null ? null : (
      <>
        {at < 0 ? (
          outcome
        ) : (
          <>
            {outcome.slice(0, at)}
            <Hint content={takenBy(item)}>
              <span>{who}</span>
            </Hint>
            {outcome.slice(at + who.length)}
          </>
        )}
        {item.kind !== "update" &&
          item.answer &&
          "note" in item.answer &&
          item.answer.choice !== "settled" &&
          item.answer.note && (
            <span className="text-muted-foreground mt-1 block whitespace-pre-wrap">
              You: {item.answer.note}
            </span>
          )}
        {/* a multi-question answer's comment on each question, beside the pick it was typed on */}
        {questionNoted.map((line) => (
          <span key={line} className="text-muted-foreground mt-1 block whitespace-pre-wrap">
            {line}
          </span>
        ))}
        {untold && <span className="text-muted-foreground mt-1 block">{untold}</span>}
      </>
    )

  // a folded row keeps the answers that need nothing its body holds: an update's Approve link, Retry and Check it for me, but not a decision's pick, a secret's value or a draft's words
  const needsBody = outcome === null && (choices !== null || secretAsk || item.kind === "draft")
  const left =
    folded && needsBody ? null : outcome !== null ? (
      sendUnconfirmed(item) && dispatcher ? (
        <Hint content="Ask the dispatcher to look at the session and tell you whether your answer arrived">
          <Button
            size="sm"
            variant="outline"
            disabled={busy || asked}
            {...hold}
            onClick={() => {
              setAsked(true)
              toChat.send(dispatcher, { attachments: [], text: checkAnswerNote(item) })
            }}
          >
            <RiQuestionLine data-icon="inline-start" />
            Check it for me
          </Button>
        </Hint>
      ) : (
        retryable(item, now) &&
        !config.hosted && (
          <Hint content={held}>
            <Button
              size="sm"
              disabled={busy}
              {...hold}
              onClick={() => void settle(() => retryItem(item.id))}
            >
              <RiRefreshLine data-icon="inline-start" />
              Retry
            </Button>
          </Hint>
        )
      )
    ) : secretAsk ? (
      <Hint content={held}>
        <Button
          size="sm"
          variant="outline"
          className={SIDE_TONES.approve}
          {...hold}
          disabled={!secretReady}
          onClick={() => void onProvide()}
        >
          <RiSendPlaneLine data-icon="inline-start" />
          Submit
        </Button>
      </Hint>
    ) : item.kind === "decision" ? null : item.kind === "draft" ? (
      <>
        <Hint content={held}>
          <Button
            size="sm"
            variant="outline"
            className={SIDE_TONES.approve}
            {...hold}
            disabled={!draftReady}
            onClick={() => void onAnswer("send", draft)}
          >
            <RiSendPlaneLine data-icon="inline-start" />
            Send
          </Button>
        </Hint>
        {canDraft(item) && (
          <Hint
            content={
              paused ? PAUSED_WHY : "Save it as a draft in Slack, for you to finish and send"
            }
          >
            <Button
              size="sm"
              variant="outline"
              className={DRAFT_TONE}
              {...hold}
              disabled={!draftReady}
              onClick={() => void onAnswer("draft", draft)}
            >
              <RiDraftLine data-icon="inline-start" />
              Draft
            </Button>
          </Hint>
        )}
        <Hint content={held}>
          <Button
            size="sm"
            variant="outline"
            className={SIDE_TONES.deny}
            disabled={busy}
            {...hold}
            onClick={() => void onAnswer("discard")}
          >
            <RiCloseLine data-icon="inline-start" />
            Discard
          </Button>
        </Hint>
      </>
    ) : item.kind === "update" && item.preview.approve ? (
      // a pending Yard post's or invite request's Approve opens its page on Yard in the browser, where the owner is signed in, since a token never approves either
      <Button
        size="sm"
        variant="outline"
        className={SIDE_TONES.approve}
        render={<a href={item.preview.approve} target="_blank" rel="noopener noreferrer" />}
        nativeButton={false}
        onClick={read}
      >
        <RiExternalLinkLine data-icon="inline-start" />
        Approve
      </Button>
    ) : null

  // one icon button per verb, named in its label and saying on hover what it does
  const verb = (name: string, why: string, icon: ReactNode, onClick: () => void) => (
    <Hint key={name} content={held ?? `${name}: ${why}`}>
      <Button
        aria-label={name}
        size="icon-sm"
        variant="outline"
        disabled={busy}
        {...hold}
        onClick={onClick}
      >
        {icon}
      </Button>
    </Hint>
  )
  const right = (
    <div className="ml-auto flex shrink-0 gap-2">
      {buttons.includes("done") &&
        verb(
          "Done",
          "it goes to Done",
          <RiCheckDoubleLine />,
          () => void send(() => dismissItems([item.id], true)),
        )}
      {buttons.includes("later") && (
        <Schedule
          busy={busy}
          held={held}
          hold={hold}
          onSchedule={onSchedule}
          setPicking={setPicking}
        />
      )}
      {/* the relay carries no Plan, so the hosted build offers neither it nor Planned's Move back */}
      {buttons.includes("plan") &&
        !config.hosted &&
        verb(
          "Plan",
          "onto the Planned shelf, held for a later start; its poster is told nothing, and it waits as before",
          <RiCalendarTodoLine />,
          () => void send(() => planItem(item.id, true)),
        )}
      {buttons.includes("archive") &&
        verb(
          "Archive",
          "onto the Archive shelf, as it stands; its poster is told nothing, and one that waits keeps waiting",
          <RiArchive2Line />,
          () => void onAnswer("archive"),
        )}
      {buttons.includes("moveBack") &&
        !(config.hosted && shelf === "planned") &&
        verb(
          "Move back",
          shelf !== "planned" && plannedFlag(item)
            ? "back to Planned, where it was"
            : "back to your list, to answer it again",
          <RiInboxUnarchiveLine />,
          () => {
            onBack?.(item.id)
            void (shelf === "planned"
              ? send(() => planItem(item.id, false))
              : onAnswer("unarchive"))
          },
        )}
      {buttons.includes("dismiss") &&
        verb(
          "Dismiss",
          waiting(item)
            ? "it goes to Done, and its poster is told it is set aside"
            : "it goes to Done, marked dismissed",
          <RiCloseLine />,
          () => void onAnswer("dismiss"),
        )}
      {/* a Reply is a write the relay does not carry, so the hosted build's comment rides the answer alone */}
      {!config.hosted && (
        <Hint
          content={
            held ??
            (secretAsk || !chat
              ? "Reply: your comment alone, to its poster"
              : "Reply: your comment alone, to its poster, or with the box empty, in your chat")
          }
        >
          <Button
            size={enterSends ? "sm" : "icon-sm"}
            variant="outline"
            aria-label={`Reply to ${itemTag(item)}`}
            aria-keyshortcuts={enterSends ? "Enter" : undefined}
            className={cn("shrink-0", enterSends && "pr-1.5")}
            disabled={busy}
            {...hold}
            onClick={onReply}
          >
            <RiReplyLine />
            {/* shadcn's Kbd in a Button: while the box holds words Enter sends, it shows the key */}
            {enterSends && (
              <>
                Reply
                <Kbd>Enter</Kbd>
              </>
            )}
          </Button>
        </Hint>
      )}
    </div>
  )

  // a card whose answer the relay does not carry holds no buttons: a paired hosted page says to answer it on the Mac, and one with no key leaves it to the Inbox's one read-only line
  const footer = !answers ? (
    writes.send ? (
      <CardFooter className="text-muted-foreground text-xs">{ON_THE_MAC_LINE}</CardFooter>
    ) : null
  ) : (
    <CardFooter className="flex-wrap gap-2">
      {footerInForm ? (
        // shadcn's questionnaire actions in a row that wraps on a narrow card: a multi-question ask's Previous first on every question (off on the first), then Next, which the primitive shows on all but the last question, and Send, which it shows on the last alone, so the two share the second place (PG-3178); Previous and Next step with or without a pick, and a multi-question ask's Send stays on (PG-3333), every other Send off until an option is picked, saying why on hover and focus; then the card's own buttons
        <QuestionnaireActions className="flex flex-wrap">
          {multi && (
            <>
              <QuestionnairePrevious
                // the primitive hides Previous on the first question, which would move Next into its place
                aria-hidden={false}
                disabled={busy || step === 0}
                hidden={false}
                inert={false}
                size="sm"
                variant="outline"
              />
              <QuestionnaireNext
                disabled={busy || step >= questions.length - 1}
                size="sm"
                variant="outline"
                onClick={(event) => {
                  event.preventDefault()
                  setStep((s) => Math.min(s + 1, questions.length - 1))
                }}
              />
            </>
          )}
          <Hint content={held ?? sendOff ?? undefined}>
            <QuestionnaireSubmit
              // green as a go row, or red once the no-go row is the pick it sends
              className={SIDE_TONES[sendsDeny ? "deny" : "approve"]}
              disabled={busy || !(ready || multi)}
              render={<Button size="sm" variant="outline" {...OFF_FOCUSABLE} />}
              size="sm"
              variant="outline"
            >
              <RiSendPlaneLine data-icon="inline-start" />
              Send
            </QuestionnaireSubmit>
          </Hint>
          {left}
          {right}
        </QuestionnaireActions>
      ) : (
        <>
          {left}
          {right}
        </>
      )}
      {picking && buttons.includes("later") && (
        // shadcn's date and time picker: a day from the Calendar, a time from the field, in this browser's time zone
        <div className="flex basis-full flex-wrap items-center gap-2">
          <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
            <PopoverTrigger
              render={
                <Button
                  size="sm"
                  variant="outline"
                  aria-label="Day to ask again"
                  className="w-32 justify-between font-normal"
                />
              }
            >
              {day
                ? day.toLocaleDateString(undefined, {
                    day: "numeric",
                    month: "short",
                    weekday: "short",
                  })
                : "Pick a day"}
              <RiArrowDownSLine data-icon="inline-end" />
            </PopoverTrigger>
            {/* a key in the calendar stays in the calendar, since a decision's form would read a digit as its shortcut */}
            <PopoverContent
              align="start"
              className="w-auto overflow-hidden p-0"
              onKeyDown={(event) => event.stopPropagation()}
            >
              <Calendar
                mode="single"
                selected={day}
                disabled={{ before: new Date(now) }}
                onSelect={(picked) => {
                  setDay(picked)
                  setCalendarOpen(false)
                }}
              />
            </PopoverContent>
          </Popover>
          <Input
            aria-label="Time to ask again"
            className="bg-background w-28 appearance-none [&::-webkit-calendar-picker-indicator]:hidden [&::-webkit-calendar-picker-indicator]:appearance-none"
            type="time"
            value={time}
            onChange={(event) => setTime(event.target.value)}
            onKeyDown={(event) => {
              // a key here stays in the field, so an E typed into it never folds a reopened card
              event.stopPropagation()
              if (event.key === "Escape") closePicking()
              // Enter here sets nothing and submits no form: Set does that
              if (event.key === "Enter") event.preventDefault()
            }}
          />
          <Button
            size="sm"
            disabled={busy || when === null}
            onClick={() => {
              closePicking()
              if (when) onSchedule(when.toISOString())
            }}
          >
            Set
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={closePicking}>
            Cancel
          </Button>
        </div>
      )}
      {error && <p className="text-destructive basis-full text-xs">{error}</p>}
      {isIn && (
        <p role="status" className="text-muted-foreground basis-full text-xs">
          Your answer is in. This card moves once the list loads again.
        </p>
      )}
    </CardFooter>
  )

  // the card's last block before its buttons: his comment, the note with whatever he answers, or alone through Reply, which stays on the Mac, so the hosted build draws it only where it rides an answer; shared by the single-question item and the multi-question steps
  const noteContent =
    !folded && answers && (noted || !config.hosted) ? (
      // the same gap-2 above it as between the choices
      <CardContent className="mt-[calc(--spacing(2)-var(--card-spacing))]">
        {/* a box turned disabled drops focus to the page, so words dictated or typed as a card above leaves land nowhere: it stays enabled while the card is paused and turns read-only while its answer is on its way */}
        <NoteBox
          id={commentId}
          placeholder={
            keepsReply && !config.hosted
              ? "Type a note to Playground, then press Reply"
              : noted
                ? "Add an optional comment"
                : "Add a comment"
          }
          readOnly={pending}
          value={note}
          onChange={(event) => {
            setNote(event.target.value)
            if (event.target.value.trim() !== "") setHinted(false)
          }}
          // Enter sends the words as Reply does, on every card that draws Reply
          onKeyDown={(event) => {
            const action = noteKey(keyOf(event), { replies: !config.hosted, text: note })
            if (action === null) return
            event.preventDefault()
            if (action === "send" && !busy) onReply()
          }}
        />
        {hinted && (
          <p className="text-muted-foreground mt-2 text-xs">
            Type your note in the box above, then press Reply. The token goes in its own field
          </p>
        )}
      </CardContent>
    ) : null

  return (
    <Card
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      id={needsYouAnchor(item.id)}
      {...{ [HOLDS_RELOAD]: "" }}
      role="listitem"
      // focusable from script alone, so taking the pill can hand focus to the card it put on top
      tabIndex={-1}
      size="sm"
      className={cn(
        // no outer card: the item sits flat on the Inbox, edge to edge, under its KindBand; a card a link opens scrolls to where the list's first card sits, clear of the stuck header
        "relative wrap-anywhere overflow-visible rounded-none bg-transparent px-0 pt-0 ring-0 outline-none scroll-mt-16 first:scroll-mt-22 [&_[data-slot=card-content]]:px-0 [&_[data-slot=card-footer]]:rounded-none [&_[data-slot=card-footer]]:border-t-0 [&_[data-slot=card-footer]]:bg-transparent [&_[data-slot=card-footer]]:px-0 [&_[data-slot=card-header]]:px-0",
        folded && "cursor-pointer",
        // a card collapsed by hand is its band alone, with no gap or room under it
        fold === "collapsed" && "gap-0 pb-0",
        isDragging && "z-10 opacity-60",
      )}
      // a click on a folded card opens it, and E opens or folds it, with focus anywhere in the card but its box
      onClick={
        folded
          ? (event) => {
              if (!(event.target as Element).closest("a, button, input, textarea")) setToggled(true)
            }
          : undefined
      }
      onKeyDown={(event) => {
        if (!reopenKey(keyOf(event))) return
        event.preventDefault()
        // a collapse can hide the focused footer button, so focus goes first to the band's chevron, which stays
        if (open) event.currentTarget.querySelector<HTMLElement>("[data-chevron]")?.focus()
        setToggled(!open)
      }}
    >
      {/* the layer markCard tints: the whole card over its band's bleed to the pane's edges, square as the card is */}
      <span
        {...{ [CARD_MARK]: "" }}
        aria-hidden
        className="pointer-events-none absolute -inset-x-(--pane-x) inset-y-0"
      />
      <KindBand
        busy={busy}
        chevron={<Reopen open={open} setOpen={setToggled} />}
        focusHeld={focusHeld}
        handle={
          // the hosted build's relay carries no move, so its cards keep their places
          config.hosted || !answers ? null : (
            <Hint content={held ?? "Move: drag it, or press Space, then the arrows, then Space"}>
              <button
                ref={setActivatorNodeRef}
                type="button"
                aria-label={`Move ${itemTag(item)}`}
                className={cn(BAND_BUTTON, "cursor-grab touch-none aria-disabled:opacity-50")}
                disabled={pending}
                {...attributes}
                {...listeners}
                // a card that just moved keeps its handle focusable, so a keyboard move keeps its place
                aria-disabled={paused || undefined}
              >
                <RiDraggable className="size-3.5" aria-hidden />
              </button>
            </Hint>
          )
        }
        item={item}
        now={now}
        onRead={() => read()}
        onToggle={() => setToggled(!open)}
        // one toggle beside the handle, filled while pinned; the relay carries no pin, so the hosted build's card leaves it to this Mac
        pin={
          config.hosted ? null : (
            <Hint
              content={
                held ??
                (pinned
                  ? "Unpin: it moves below the pinned cards, above any you placed in your own order"
                  : "Pin: it stays at the top of this tab, the newest pin first")
              }
            >
              <button
                type="button"
                aria-label={`${pinned ? "Unpin" : "Pin"} ${itemTag(item)}`}
                className={cn(BAND_BUTTON, "aria-disabled:opacity-50")}
                // stays enabled while the write runs, so a keypress keeps the focus on this pin
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (!busy) void settle(() => pinItem(item.id, !pinned))
                }}
              >
                {pinned ? (
                  <RiPushpinFill className="size-3.5" aria-hidden />
                ) : (
                  <RiPushpinLine className="size-3.5" aria-hidden />
                )}
              </button>
            </Hint>
          )
        }
        fresh={fresh}
        replying={marked}
        unread={unread}
        updated={updated}
      />
      {fold !== "collapsed" && (
        <>
          {/* the card is one question on shadcn's Questionnaire, composed with the Card's slots as shadcn's own card example does: its title and description are the question's; a decision's footer sits in the form beside its Submit, while every other card's footer answers from outside it, so a key pressed on one of its buttons never submits it */}
          <Questionnaire
            // a contents box, so the card's slots lay out as they would with no form between them
            className="contents"
            shortcuts="numbers"
            // an answer unmounts the choices it was checked against, which the Questionnaire then reads as unanswered and marks aria-invalid, so the answered card starts a fresh one
            key={outcome === null ? "open" : "answered"}
            // a multi-question ask shows one question at a time (step), every other card its one question
            {...(multi
              ? { item: `q${step}`, onItemChange: (id: string) => setStep(Number(id.slice(1))) }
              : { defaultItem: QUESTION })}
            onSubmit={(event) => {
              event.preventDefault()
              if (busy) return
              if (multi) {
                if (allPicked) void onAnswer("approve", undefined, undefined, picks as number[])
              } else if (ticking) {
                if (ticked)
                  void (ticked.action === "approve"
                    ? onAnswer("approve", undefined, undefined, ticked.options)
                    : onAnswer("deny"))
              } else if (picked)
                void (picked.go ? onAnswer("approve", undefined, picked.index) : onAnswer("deny"))
            }}
            // Cmd or Ctrl+Enter submits the question: a decision's picked row through the Questionnaire's submit, nothing before a pick, a multi-question ask's form submit from any question as its Send does (PG-3333), and in any other card's box what the box holds, through the button it feeds; read as the key comes down, before the Questionnaire's own handler, so a key on a link or a button reaches the browser alone
            onKeyDownCapture={(event) => {
              const action = cardKey(keyOf(event), {
                choosing: footerInForm,
                draftReady,
                picked: ready && !multi,
              })
              if (action === null) return
              if (action === "leave") return event.stopPropagation()
              event.preventDefault()
              if (action === "send") void onAnswer("send", draft)
              else if (multi && footerInForm && !event.repeat) event.currentTarget.requestSubmit()
            }}
          >
            {multi ? (
              <>
                {/* a multi-question ask's title and words stand above its questions, outside any one of them, so they hold while the steps change under them */}
                <CardHeader className="grid-cols-[minmax(0,1fr)]">
                  <Place item={item} onOpen={read} />
                  <CardTitle
                    className={cn(
                      "flex items-start gap-2",
                      quiet && "text-muted-foreground font-normal",
                    )}
                  >
                    <span className={LEAD}>
                      {fresh && !light && (
                        <span aria-hidden className="bg-primary size-2 rounded-full" />
                      )}
                      {light && <Light state={light} />}
                    </span>
                    {title}
                    {fresh && <span className="sr-only"> (unread)</span>}
                  </CardTitle>
                  {preview && (
                    <CardDescription className="flex flex-col gap-1 text-xs [&>[data-slot=attachment-thumbs]]:mt-2">
                      {preview}
                    </CardDescription>
                  )}
                  {resultBody && (
                    <CardDescription className={resultClass}>{resultBody}</CardDescription>
                  )}
                </CardHeader>
                {outcome === null && !folded && (
                  <CardContent className="grid gap-(--card-spacing)">
                    <QuestionnaireProgress />
                    {questions.map((question, q) => (
                      <QuestionnaireItem key={q} name={`q${q}`} className="gap-2">
                        <QuestionnaireTitle className="text-xs">
                          {question.question}
                        </QuestionnaireTitle>
                        <QuestionChoices
                          busy={busy}
                          paused={paused}
                          pick={picks[q] ?? null}
                          question={question}
                          setPick={(index) =>
                            setPicks((prev) => prev.map((p, i) => (i === q ? index : p)))
                          }
                        />
                        {/* his optional comment on this question alone, which goes to the poster keyed by its number; the card's own box below stays for the whole card */}
                        <NoteBox
                          aria-label={`Comment on question ${q + 1}`}
                          placeholder="Add an optional comment on this question"
                          readOnly={pending}
                          value={comments[q] ?? ""}
                          onChange={(event) => {
                            const words = event.target.value
                            setComments((prev) => prev.map((c, i) => (i === q ? words : c)))
                          }}
                        />
                        {/* shown, and read out, once a Send with this question unanswered steps back to it */}
                        <QuestionnaireError className="mt-0 text-xs">
                          {`Answer question ${q + 1} first`}
                        </QuestionnaireError>
                      </QuestionnaireItem>
                    ))}
                  </CardContent>
                )}
                {noteContent}
              </>
            ) : (
              <QuestionnaireItem
                aria-labelledby={titleId}
                name={QUESTION}
                multiple={ticking}
                className="gap-(--card-spacing)"
              >
                {/* one column no wider than the card, so a wide table or drawing in the ask scrolls inside it rather than stretching the card */}
                <CardHeader className="grid-cols-[minmax(0,1fr)]">
                  <Place item={item} onOpen={read} />
                  <QuestionnaireTitle
                    id={titleId}
                    render={<CardTitle />}
                    // the card's own gap spaces the title from what follows, so it takes none of the bare Questionnaire's room below a title with no description
                    className={cn(
                      "flex items-start gap-2 [&:not(:has(~[data-slot=questionnaire-description]))]:mb-0",
                      quiet && "text-muted-foreground font-normal",
                    )}
                  >
                    <span className={LEAD}>
                      {/* the unread dot stands in for an update's light; an ask keeps its light, and its ✓✓ says unread */}
                      {fresh && !light && (
                        <span aria-hidden className="bg-primary size-2 rounded-full" />
                      )}
                      {light && <Light state={light} />}
                    </span>
                    {title}
                    {fresh && <span className="sr-only"> (unread)</span>}
                  </QuestionnaireTitle>
                  {preview && (
                    <QuestionnaireDescription
                      render={<CardDescription />}
                      // every ask's words read small, a Slack message's and a ticket's included
                      // its files sit gap-3 below the words, as the choices sit below the files
                      className="flex flex-col gap-1 text-xs [&>[data-slot=attachment-thumbs]]:mt-2"
                    >
                      {preview}
                    </QuestionnaireDescription>
                  )}
                  {resultBody && (
                    <QuestionnaireDescription className={resultClass}>
                      {resultBody}
                    </QuestionnaireDescription>
                  )}
                </CardHeader>
                {body && <CardContent>{body}</CardContent>}
                {noteContent}
              </QuestionnaireItem>
            )}
            {footerInForm && footer}
          </Questionnaire>
          {!footerInForm && footer}
        </>
      )}
    </Card>
  )
}

// The note under an ask, as tall as its first choice whatever that grows to (a Hint's render overwrites the choice's own data-slot, so it is read as the choices' first child), and growing past it as he types; as tall as an Approve choice on a card with no choices.
function NoteBox(
  props: Pick<
    ComponentProps<typeof Textarea>,
    "aria-label" | "id" | "onChange" | "onKeyDown" | "placeholder" | "readOnly" | "value"
  >,
) {
  const box = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const area = box.current
    const choice = area
      ?.closest("[role=listitem]")
      ?.querySelector<HTMLElement>("[data-slot=questionnaire-choices] > *")
    if (!area || !choice) return
    const observer = new ResizeObserver(() => {
      area.style.minHeight = `${choice.offsetHeight}px`
    })
    observer.observe(choice)
    return () => observer.disconnect()
  }, [])
  return (
    <Textarea
      ref={box}
      aria-label="Comment"
      className={cn("min-h-14 py-2", BOX)}
      // a paste lands as the text its event carried, as the composer's does, since the browser's own insert reads the clipboard again, which a dictation app may have put back by then
      onPaste={(event) => void insertPaste(event)}
      {...props}
    />
  )
}

// Taking what waits behind the pill glides the rows already in view down from the top while the taken ones fade in above them, this long; nothing moves under reduced motion.
const GLIDE_MS = 300

// at is where the taken ones sit (takenSpan), under the pinned rows, which stay still
function glide(list: HTMLElement | null, at: { count: number; first: number }) {
  if (!list || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
  const rows = [...list.children] as HTMLElement[]
  const end = at.first + at.count
  const first = rows[at.first]
  const kept = rows[end]
  if (!first || !kept) return
  const by = kept.offsetTop - first.offsetTop
  const timing = { duration: GLIDE_MS, easing: "ease-out" }
  for (const row of rows.slice(end))
    row.animate([{ transform: `translateY(-${by}px)` }, { transform: "none" }], timing)
  for (const row of rows.slice(at.first, end)) row.animate([{ opacity: 0 }, { opacity: 1 }], timing)
}

const nextFrame = () => new Promise((done) => requestAnimationFrame(done))

// Scrolls the list to a card and marks it two frames on, once a tab that just showed and a card that just unfolded are laid out at their full height.
async function scrollToCard(row: HTMLElement) {
  await nextFrame()
  await nextFrame()
  row.scrollIntoView({ block: "start" })
  markCard(row)
}

// A card a link opened is marked a moment, a blue tint fading off its whole block, band to buttons and edge to edge, dropped at once under reduced motion.
const MARK_MS = 1500
const CARD_MARK = "data-card-mark"
function markCard(row: HTMLElement) {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches
  const mark = row.querySelector(`[${CARD_MARK}]`)
  mark?.animate(
    [
      { backgroundColor: "color-mix(in oklab, var(--info) 20%, transparent)" },
      { backgroundColor: "transparent" },
    ],
    {
      duration: MARK_MS,
      easing: still ? "steps(1, end)" : "ease-out",
    },
  )
}

// The pill comes in sliding down and fading in, and fades out, this long; under reduced motion it just appears and goes.
const PILL_MS = 200

// What waits behind the pill, kept PILL_MS past the last so the pill fades out with the words it had; null once it has gone.
function usePill(count: number): { count: number; leaving: boolean } | null {
  const [last, setLast] = useState(count)
  useEffect(() => {
    if (count > 0) {
      setLast(count)
      return
    }
    const timer = setTimeout(() => setLast(0), PILL_MS)
    return () => clearTimeout(timer)
  }, [count])
  const shown = count || last
  return shown > 0 ? { count: shown, leaving: count === 0 } : null
}

// The rows that just moved under him, by their ids in order joined with spaces (null while the inbox loads), each paused for MOVED_PAUSE_MS from its latest move.
function useMovedPause(key: string | null): ReadonlySet<string> {
  const before = useRef<string[] | null>(null)
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  const [paused, setPaused] = useState<ReadonlyMap<string, number>>(new Map())
  useLayoutEffect(() => {
    const step = movedStep(before.current, key === null ? null : key ? key.split(" ") : [])
    before.current = step.before
    if (step.moved.length === 0) return
    const until = Date.now() + MOVED_PAUSE_MS
    setPaused((now) => new Map([...now, ...step.moved.map((id) => [id, until] as const)]))
    // each wake ends only its own move's pause, so a later move's stays whatever the clock reads
    const timer = setTimeout(() => {
      timers.current.delete(timer)
      setPaused((now) => new Map([...now].filter(([, at]) => at > until)))
    }, MOVED_PAUSE_MS)
    timers.current.add(timer)
  }, [key])
  useEffect(() => {
    const pending = timers.current
    return () => pending.forEach(clearTimeout)
  }, [])
  return new Set(paused.keys())
}

// Links in a card keep their own look.
const SHELF_PANEL = "[&_a]:no-underline [&_p:not(:last-child)]:mb-0"

// A tab's count, one soft pill of one size whatever it holds: h-4 by w-6, fitting 1 or 2 digits, 99+ past 99 by countLabel, the corner mark's rule; with no count its slot stays, empty, so no label moves as a count comes, changes or goes (PG-2736).
export function TabCount({ count }: { count?: number }) {
  return (
    <span
      aria-hidden={count === undefined || undefined}
      data-slot="tab-count"
      className={cn(
        "text-2xs text-muted-foreground grid h-4 w-6 shrink-0 place-items-center rounded-full font-mono leading-none tabular-nums",
        count !== undefined &&
          "bg-foreground/5 group-data-active/tab:bg-foreground/10 group-data-active/tab:text-foreground",
      )}
    >
      {count === undefined ? null : countLabel(count)}
    </span>
  )
}

// A shelf's one click in the tab row: an icon alone as the Inbox's Mark all as read is, gone once nothing on the shelf is left to dismiss
export function ShelfDismiss({
  disabled,
  ids,
  label,
  onDismiss,
}: {
  disabled: boolean
  ids: string[]
  label: string
  onDismiss: (ids: string[]) => void
}) {
  if (ids.length === 0) return null
  return (
    <Hint content={label}>
      <Button
        aria-label={label}
        size="icon-xs"
        variant="ghost"
        className="text-muted-foreground hover:text-foreground hover:bg-transparent dark:hover:bg-transparent"
        disabled={disabled}
        onClick={() => onDismiss(ids)}
      >
        <RiCheckLine />
      </Button>
    </Hint>
  )
}

// The pill that puts what arrived on top, the same xs outline Button as Mark all as read beside it.
export function NewPill({
  count,
  leaving,
  onTake,
  ref,
}: {
  count: number
  leaving: boolean
  onTake: () => void
  ref?: Ref<HTMLButtonElement>
}) {
  return (
    // white, the one call to act on the Inbox tab
    <Button
      ref={ref}
      size="xs"
      aria-hidden={leaving || undefined}
      tabIndex={leaving ? -1 : undefined}
      className={cn(
        "shrink-0 duration-200 ease-out",
        leaving
          ? "fill-mode-forwards pointer-events-none motion-safe:animate-out motion-safe:fade-out-0 motion-reduce:hidden"
          : "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-2",
      )}
      onClick={onTake}
    >
      <RiArrowUpLine data-icon="inline-start" />
      {/* in a pane too narrow for the whole line it reads as its count alone, so the line never runs past its pane */}
      <span aria-hidden className="@sm:hidden">
        {count} new
      </span>
      <span className="sr-only @sm:not-sr-only">{newLabel(count)}</span>
    </Button>
  )
}

// The pane's three tabs, in the row's order, then More's shelves and Preview (PG-2736).
const TABS = ["inbox", "progress", "planned"] as const
const MORE = ["snoozed", "archived", "done"] as const
type Tab = Shelf | "preview"

// What a tab with nothing on it reads, in the Empty primitive.
const EMPTY_WORDS: Record<Shelf, string> = {
  archived: "Nothing archived",
  done: "Nothing done yet",
  inbox: "All caught up",
  planned: "Nothing planned",
  progress: "Nothing in progress",
  snoozed: "Nothing for later",
}

// A tab's words: the list's own name, a shelf's from SHELF_LABELS, and Preview's.
const tabLabel = (tab: Tab): string =>
  tab === "inbox" ? "Inbox" : tab === "preview" ? "Preview" : SHELF_LABELS[tab]

// The tab row: a compact list at the pane's top, with no bar behind it, so it reads as a filter and never as a second row of window tabs, sticking under the pane's top edge with a full-width line under it; its last tab, More, opens the menu of Later, Archive, Done and Preview, and reads the one picked while it shows. The row's right end holds the shown tab's one click.
function TabRow({
  actions,
  counts,
  doneMuted = false,
  doneUnread,
  onPick,
  tab,
}: {
  actions?: ReactNode
  counts: Partial<Record<Shelf, number>>
  doneMuted?: boolean
  doneUnread?: number
  onPick: (tab: Tab) => void
  tab: Tab
}) {
  const more = (MORE as readonly Tab[]).includes(tab) || tab === "preview"
  // Done reads muted once none of it is unread (shelfRow), in More's menu and on More while it shows
  const dim = "opacity-50 hover:opacity-100 focus-visible:opacity-100"
  const Picked = tab === "preview" ? RiWindowLine : SHELF_ICONS[tab as Shelf]
  return (
    // the row is the Tabs' first child, never a last row, so its line always shows, over STICKY_HEADER's rule for a shut last row
    <div className={cn(STICKY_HEADER, OPEN_HEADER, "flex items-center gap-2 py-1.5 after:block!")}>
      {/* justify-start, so a row wider than the pane overflows to the right, where it scrolls, never off the left edge; no bar behind the row, so only the open tab is marked */}
      <TabsList className="min-w-0 justify-start overflow-x-auto bg-transparent">
        {TABS.map((place) => {
          const Icon = SHELF_ICONS[place]
          // each tab is its icon and count, its name shown on the open tab alone and on hover for the rest
          return (
            <Hint key={place} content={tab === place ? null : tabLabel(place)} description={null}>
              <TabsTrigger value={place} className={TAB}>
                <Icon />
                <span className={tab === place ? undefined : "sr-only"}>{tabLabel(place)}</span>
                <TabCount count={counts[place]} />
              </TabsTrigger>
            </Hint>
          )
        })}
        <DropdownMenu>
          <Hint content={more ? null : "More"} description={null}>
            {/* a tab that opens the menu, taking the picked shelf's value so it lights while that shows */}
            <DropdownMenuTrigger
              render={
                <TabsTrigger
                  value={more ? tab : "more"}
                  className={cn(TAB, tab === "done" && doneMuted && dim)}
                />
              }
            >
              {more ? (
                <>
                  <Picked />
                  {tabLabel(tab)}
                  <TabCount count={tab === "preview" ? undefined : counts[tab as Shelf]} />
                </>
              ) : (
                <>
                  <RiMoreLine />
                  <span className="sr-only">More</span>
                </>
              )}
            </DropdownMenuTrigger>
          </Hint>
          <DropdownMenuContent align="end" className="w-auto">
            {MORE.map((place) => {
              const Icon = SHELF_ICONS[place]
              return (
                <DropdownMenuItem
                  key={place}
                  className={cn("text-xs", place === "done" && doneMuted && dim)}
                  onClick={() => onPick(place)}
                >
                  <Icon />
                  <span className="flex-1">
                    {tabLabel(place)}
                    {place === "done" && doneUnread !== undefined && (
                      <span className="sr-only">, {doneUnread} unread</span>
                    )}
                  </span>
                  <TabCount count={counts[place]} />
                </DropdownMenuItem>
              )
            })}
            <DropdownMenuItem className="text-xs" onClick={() => onPick("preview")}>
              <RiWindowLine />
              <span className="flex-1">Preview</span>
              <TabCount />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TabsList>
      {actions && <div className="ml-auto flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  )
}

// One tab in the row: its words small, and the open one lit by its fill alone, muted in light since the row has no bar, with the stock shadow off
const TAB =
  "group/tab flex-none text-xs data-active:bg-muted group-data-[variant=default]/tabs-list:data-active:shadow-none"

// Each shelf's icon, on its tab, in More's menu and on a tab with nothing on it.
const SHELF_ICONS: Record<Shelf, RemixiconComponentType> = {
  archived: RiArchive2Line,
  done: RiCheckDoubleLine,
  inbox: RiInboxLine,
  planned: RiCalendarTodoLine,
  progress: RiProgress4Line,
  snoozed: RiZzzLine,
}

// A tab with nothing on it: its icon and words, muted, in the Empty primitive.
function ShelfEmpty({ place }: { place: Shelf }) {
  const Icon = SHELF_ICONS[place]
  return (
    <Empty className="pt-8">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon />
        </EmptyMedia>
        <EmptyTitle className="text-muted-foreground text-xs font-normal">
          {EMPTY_WORDS[place]}
        </EmptyTitle>
      </EmptyHeader>
    </Empty>
  )
}

// A tab's cards, each dragged by its band's handle, or moved with Space, the arrows and Space, within its own group, the pinned or the unpinned, a screen reader hearing each step by the card's #iN; a drop lands at once (withRanks) and the API writes the fewest ranks that hold it (moveItem).
function SortableCards({ children, rows }: { children: ReactNode; rows: InboxItem[] }) {
  const queryClient = useQueryClient()
  // one id a list, so its screen-reader words keep their ids from the server's render to the page's
  const id = useId()
  // one list while the ids stay, since each card reads it and a new one draws them all again
  const key = rows.map((item) => item.id).join(" ")
  const ids = useMemo(() => key.split(" "), [key])
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { cancel: ["Escape"], end: ["Space"], start: ["Space"] },
    }),
  )
  const tag = (key: string | number) => {
    const item = rows.find((row) => row.id === key)
    return item ? itemTag(item) : "the card"
  }
  type Drag = { active: { id: string | number }; over: { id: string | number } | null }
  const announcements = {
    onDragCancel: ({ active }: Drag) => `Moving ${tag(active.id)} was cancelled`,
    onDragEnd: ({ active, over }: Drag) =>
      dropWords(rows, String(active.id), over ? String(over.id) : null),
    onDragOver: ({ active, over }: Drag) =>
      over ? `${tag(active.id)} is over ${tag(over.id)}` : `${tag(active.id)} is over no card`,
    onDragStart: ({ active }: Pick<Drag, "active">) => `Picked up ${tag(active.id)}`,
  }
  return (
    <DndContext
      id={id}
      accessibility={{ announcements }}
      collisionDetection={closestCenter}
      sensors={sensors}
      onDragEnd={({ active, over }) => {
        const moved = String(active.id)
        const order = over ? dropOrder(rows, moved, String(over.id)) : null
        if (!order) return
        queryClient.setQueryData<Awaited<ReturnType<typeof fetchInbox>>>(INBOX_QUERY_KEY, (list) =>
          list ? withRanks(list, rows, order, moved) : list,
        )
        void moveItem(moved, order)
          .catch((failure: Error) => toast.add({ title: failure.message, type: "error" }))
          .finally(() => void queryClient.invalidateQueries({ queryKey: INBOX_QUERY_KEY }))
      }}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  )
}

// The Inbox's first load: its tab row where it will sit, each count's slot kept empty until there is one to show, the Spinner under it, so the data lands below without moving the row
function InboxLoading() {
  return (
    <section aria-busy aria-label="Inbox" className="@container flex flex-col gap-3">
      <Tabs className="gap-0" value="inbox">
        <TabRow counts={{}} onPick={() => {}} tab="inbox" />
      </Tabs>
      <div className="text-muted-foreground grid place-items-center pt-8">
        <Spinner />
      </div>
    </section>
  )
}

// A card as the shelves draw it: an update that hands it the same values does not draw it again.
const ListCard = memo(InboxCard)

// The tabs shown so far: a shelf draws its cards once its tab first opens, and keeps them from then on.
export function useOpened(tab: Tab): readonly Tab[] {
  const [opened, setOpened] = useState<readonly Tab[]>([tab])
  if (!opened.includes(tab)) setOpened([...opened, tab])
  return opened
}

// Playground's Inbox: tabs for the list, In progress and Planned, and More for Later, Archive, Done and Preview; the list's cards keep their places while he looks, what arrived since waiting behind a pill until he takes it.
export function Inbox({ viewing }: { viewing: boolean }) {
  const { allowed, dispatcher, outbox, workers } = useDashboard()
  const { reply: replyTo, send } = outbox
  const chat = allowed ? (dispatcherOf(workers, dispatcher)?.name ?? null) : null
  const toChat: ToChat = { chat, dispatcher, reply: replyTo, send }
  const { data, error } = useInbox(allowed)
  const queryClient = useQueryClient()
  const now = useNow()
  const writes = useYardWrites()
  const [bulkPending, setBulkPending] = useState(false)
  const [bulkError, setBulkError] = useState<string | null>(null)
  // the ids in the order he sees them, set on the first read and when he takes what waits behind the pill
  const [order, setOrder] = useState<string[] | null>(null)
  const items = data?.items ?? []
  // a card moves by a verb alone: an answer its poster carries out goes to In progress, one he or its poster planned to Planned, and one he dismissed or its poster closed to Done
  const { archived: setAside, done, planned, progress, shown } = inboxView(items)
  // Archive holds what he archived, kept out of items, and what was set aside before Archive kept items open
  const archived = orderInboxItems(
    [...(data?.archived ?? []), ...setAside].sort((a, b) => b.ref - a.ref),
  )
  const snoozed = orderInboxItems(data?.snoozed ?? [])
  useEffect(() => {
    if (data) dropKept([...data.items, ...data.archived])
  }, [data])
  // a card's #iN opens the card it names, wherever that card sits, and names its title on hover; one function per read, so a card's markdown is not parsed again on every render
  const cardOf = useMemo(() => {
    const all = [...(data?.items ?? []), ...(data?.archived ?? []), ...(data?.snoozed ?? [])]
    const cards = new Map(all.map((item) => [item.ref, { id: item.id, title: item.title }]))
    return (ref: number) => cards.get(ref) ?? null
  }, [data])
  // the shelves beside the list, each tab's place and cards, in the row's order, More's after the three
  const shelves = [
    ["progress", progress],
    ["planned", planned],
    ["snoozed", snoozed],
    ["archived", archived],
    ["done", done],
  ] as const
  const { held, kept, rows } = pinnedView(shown, order)
  const pill = usePill(held.length)
  // the look before this one and the newest change as this one began: a card changed between the two reads Updated until he looks away and back, while one that changes as he looks shows in place
  const [look, setLook] = useState<{
    since: string | null
    upto: string | null
  } | null>(null)
  if (viewing && data && look === null)
    setLook({ since: readMark("inbox"), upto: inboxMark(items) })
  if (!viewing && look !== null) setLook(null)
  const updated = (item: InboxItem) => look !== null && updatedSince(item, look.since, look.upto)
  const quiet = new Set(data?.quiet ?? [])
  const rowIds = rows.map((item) => item.id)
  if (data && order?.join(" ") !== kept.join(" ")) setOrder(kept)
  // a card he moved back from Archive or Planned takes the list's top once it arrives, his own click, never behind the pill
  const [back, setBack] = useState<string | null>(null)
  if (back !== null && held.some((item) => item.id === back)) {
    setBack(null)
    setOrder([back, ...kept])
  }
  // one pause a list, since a card that leaves this one moves no card on Done
  const pausedRows = useMovedPause(data ? rowIds.join(" ") : null)
  const pausedDone = useMovedPause(data ? done.map((item) => item.id).join(" ") : null)
  const paused = new Set([...pausedRows, ...pausedDone])
  const list = useRef<HTMLDivElement>(null)
  const [tab, setTab] = useState<Tab>("inbox")
  const opened = useOpened(tab)
  // the brand's click opens Preview, whether it came before this mounted or after
  useEffect(() => {
    const open = () => {
      if (takePreview()) setTab("preview")
    }
    open()
    window.addEventListener(OPEN_PREVIEW, open)
    return () => window.removeEventListener(OPEN_PREVIEW, open)
  }, [])
  const taken = useRef<string[]>([])
  const pillButton = useRef<HTMLButtonElement>(null)
  const take = () => {
    setTab("inbox")
    taken.current = held.map((item) => item.id)
    setOrder([...taken.current, ...kept])
  }
  // the pill's click asks for the first card it takes, as a link would, so the list scrolls past any pinned card to it
  const takeToCard = () => {
    const id = pillTarget(held)
    if (id) targetNeedsYou(id)
    else take()
  }
  useLayoutEffect(() => {
    const at = takenSpan(rowIds, taken.current)
    if (at === null) return
    glide(list.current, at)
    focusAfterTake(
      pillButton.current,
      document.activeElement,
      (list.current?.children[at.first] ?? null) as HTMLElement | null,
    )?.focus({ preventScroll: true })
    taken.current = []
  })
  // the card asked for last, unfolded before the list scrolls to it, so the scroll lands on its full height
  const [unfolded, setUnfolded] = useState<string | null>(null)
  // a link to an item (its #iN, a Waiting on your inbox badge, Playground's row, the Inbox square, the pill) scrolls the list to it once it is read, past any pinned card, each step but the scroll tried again on the next render
  useNeedsYouTarget(data !== undefined, (anchor, source) => {
    const step = targetStep(anchor, source, {
      active: tab === "preview" ? null : tab,
      held,
      shelves: [["inbox", rows], ...shelves],
      unfolded,
    })
    if (step === "take") take()
    else if (step === "unfold") setUnfolded(anchor)
    else if (step !== "scroll") setTab(step.shelf)
    if (step !== "scroll") return false
    const row = document.getElementById(anchor)
    // a row in a hidden tab cannot scroll yet, so it is tried again once its tab shows
    if (row === null || row.offsetParent === null) return false
    void scrollToCard(row)
    setUnfolded(null)
    return true
  })
  const reply = useTypedReply()
  // a failed read keeps the list and its cards on the page, so the error stands alone only while no read has landed
  if (!data)
    return error ? <p className="text-destructive text-sm">{error.message}</p> : <InboxLoading />
  const summary = inboxSummary(shown)
  // what Mark all as read marks: every unread update, ask and draft on screen, each staying in the list as it is until done
  const toRead = unreadIds(rows)
  const clearing = toRead.length
  // Done reads muted once none of it is unread, and tells a screen reader how many are
  const doneRow = shelfRow("done", done)
  const counts: Partial<Record<Shelf, number>> = {
    inbox: shown.length,
    ...Object.fromEntries(shelves.map(([place, shelf]) => [place, shelf.length])),
  }
  const bulk = (write: () => Promise<unknown>) =>
    runWrite(write, {
      after: () => queryClient.invalidateQueries({ queryKey: INBOX_QUERY_KEY }),
      setError: setBulkError,
      setPending: setBulkPending,
    })
  // the Inbox tab's own clicks: the new pill, then Mark all as read, an icon alone: the card's ✓ while anything is unread, its muted ✓✓ once all is read
  const listActions = (pill || rows.length > 0) && (
    <>
      {pill && (
        <NewPill ref={pillButton} count={pill.count} leaving={pill.leaving} onTake={takeToCard} />
      )}
      {config.hosted ? null : clearing === 0 ? (
        <span className="text-muted-foreground grid size-6 place-items-center">
          <RiCheckDoubleLine className="size-3" aria-label="All read" />
        </span>
      ) : (
        <Hint content={`Mark all as read: ${clearing} stay in the list until done`}>
          <Button
            aria-label="Mark all as read"
            size="icon-xs"
            variant="ghost"
            className="text-muted-foreground hover:text-foreground hover:bg-transparent dark:hover:bg-transparent"
            disabled={bulkPending}
            onClick={() => void bulk(() => markRead(toRead))}
          >
            <RiCheckLine />
          </Button>
        </Hint>
      )}
    </>
  )
  // Archive's one click dismisses each card in turn, as each card's own Dismiss; Done's marks what settled on its own read, typing nothing into any session
  const shelfActions = (place: Exclude<Shelf, "inbox">, shelf: readonly InboxItem[]) => {
    const { bulk: sweep } = shelfRow(place, [...shelf])
    if (!sweep || config.hosted) return null
    const label = SHELF_LABELS[place]
    return (
      <ShelfDismiss
        disabled={bulkPending}
        ids={sweep.ids}
        label={sweep.each ? `Dismiss all in ${label}` : `Mark all in ${label} as read`}
        onDismiss={(ids) =>
          void bulk(() =>
            sweep.each
              ? dismissEach(shelf.filter((item) => ids.includes(item.id)))
              : dismissItems(ids),
          )
        }
      />
    )
  }
  const onShelf = shelves.find(([place]) => place === tab)
  const actions = tab === "inbox" ? listActions : onShelf && shelfActions(onShelf[0], onShelf[1])
  return (
    <InboxRefsContext value={cardOf}>
      <section aria-label="Inbox" className="@container flex flex-col gap-3">
        {!writes.send && <ReadOnlyLine />}
        {/* no gap under the tab row, so each panel's pt-8 alone sets where its cards start */}
        <Tabs
          className="gap-0"
          value={tab}
          // the three tabs pick themselves; More's shelves come from its menu alone
          onValueChange={(value: string) => {
            if ((TABS as readonly string[]).includes(value)) setTab(value as Tab)
          }}
        >
          <TabRow
            actions={actions || null}
            counts={counts}
            doneMuted={doneRow.muted}
            doneUnread={doneRow.unread}
            onPick={setTab}
            tab={tab}
          />
          {bulkError && <p className="text-destructive pt-4 text-xs">{bulkError}</p>}
          {/* no height of its own, its line in the pt-8 each panel keeps above its cards, so none moves as it comes and goes; Preview shows no list */}
          <div role="status" className="relative h-0">
            {error && tab !== "preview" && (
              <LastReadLine className="absolute inset-x-0 top-2 truncate" />
            )}
          </div>
          {/* every panel stays mounted while another shows, so a card once drawn keeps what it holds: a draft typed, a picked option, a half-set Later, a reopened card */}
          <TabsContent value="inbox" keepMounted className={SHELF_PANEL}>
            <span className="sr-only">{summary ?? "All caught up"}</span>
            {rows.length === 0 ? (
              <ShelfEmpty place="inbox" />
            ) : (
              <SortableCards rows={rows}>
                <div ref={list} role="list" className="flex flex-col gap-6 pt-8 pb-3">
                  {rows.map((item) => (
                    <ListCard
                      key={item.id}
                      focusHeld={quiet.has(item.id)}
                      item={item}
                      marked={item.ref === reply?.ref}
                      now={now}
                      paused={paused.has(item.id)}
                      toChat={toChat}
                      unfold={unfolded === needsYouAnchor(item.id)}
                      updated={updated(item)}
                    />
                  ))}
                </div>
              </SortableCards>
            )}
          </TabsContent>
          {shelves.map(([place, shelf]) => (
            <TabsContent key={place} value={place} keepMounted className={SHELF_PANEL}>
              {shelf.length === 0 ? (
                <ShelfEmpty place={place} />
              ) : !opened.includes(place) ? null : (
                <SortableCards rows={shelf}>
                  <div role="list" className="flex flex-col gap-3 pt-8 pb-3">
                    {shelf.map((item) => (
                      <ListCard
                        key={item.id}
                        item={item}
                        marked={item.ref === reply?.ref}
                        now={now}
                        paused={paused.has(item.id)}
                        onBack={setBack}
                        shelf={place}
                        toChat={toChat}
                        unfold={unfolded === needsYouAnchor(item.id)}
                        updated={updated(item)}
                      />
                    ))}
                  </div>
                </SortableCards>
              )}
            </TabsContent>
          ))}
          {/* Preview, from More's menu, there whether or not the Inbox holds anything: a live page from a dev stack or Previews, the pane's room below it as a browser */}
          <TabsContent value="preview" className={SHELF_PANEL}>
            <div className="pt-3">
              <PreviewPane />
            </div>
          </TabsContent>
        </Tabs>
      </section>
    </InboxRefsContext>
  )
}
