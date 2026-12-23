import type { InboxItem, InboxProposal } from "@api/hono"
import { useQueries } from "@tanstack/react-query"

import { apiClient, unwrap } from "@/lib/api/client"
import { byteLabel } from "@/lib/attachments"
import { config } from "@/lib/config"

export const CHANGE_QUERY_KEY = ["accept-change"] as const

async function fetchChange({ key, kind, rev, scope }: InboxProposal) {
  const { data, error } = await unwrap(
    apiClient.v1.ext.items[":scope"][":kind"][":key"].change.$get({
      param: { key, kind, scope },
      query: { rev },
    }),
  )
  if (error) throw new Error(error.message)
  return data
}

type Change = Awaited<ReturnType<typeof fetchChange>>
export type ChangedFile = Change["files"][number]
export type ChangeRead = { data?: Change; error: Error | null }

// Pure: the proposals an open accept card shows the change of, in the order Approve accepts them; none for any other card, nor on the hosted build, whose relay carries no accept.
export const shownProposals = (item: InboxItem, hosted = config.hosted): InboxProposal[] =>
  item.kind === "decision" && item.preview.type === "accept" && item.status === "open" && !hosted
    ? [item.preview, ...(item.preview.more ?? [])]
    : []

// Pure: why an accept card's Approve is off, or null when every change on it is read.
export const approveOff = (reads: ChangeRead[]): string | null => {
  const failed = reads.find((read) => read.error)
  if (failed) return `Approve is off: ${failed.error!.message}`
  return reads.every((read) => read.data) ? null : "Approve is off until the change is read"
}

// What an accept card's proposals change, each read from the store at the rev the card names, never from its poster's words.
export function useAcceptChanges(item: InboxItem): ChangeRead[] {
  return useQueries({
    queries: shownProposals(item).map((proposal) => ({
      queryFn: () => fetchChange(proposal),
      queryKey: [...CHANGE_QUERY_KEY, proposal.scope, proposal.kind, proposal.key, proposal.rev],
      // a read with no change drops its reason for a spinner while it runs again, so the window's focus leaves one alone
      refetchOnWindowFocus: ({ state }: { state: { error: Error | null } }) => state.error === null,
      retry: false,
    })),
  })
}

const LINK = "120000"
const RUNS = "100755"

// Pure: what becomes of a file beyond its text, which the lines drawn under it do not say: that it is new or goes, runs, is a link or a picture, and a picture's size.
export const fileFacts = ({ is, was }: ChangedFile): string => {
  const [now, before] = [is?.mode, was?.mode]
  const sizes = [was, is].flatMap((copy) =>
    copy && copy.text === null ? [byteLabel(copy.bytes)] : [],
  )
  return [
    !was ? "new" : !is ? "removed" : "changed",
    now === RUNS && (was && before !== RUNS ? "runs from now on" : "runs"),
    is && now !== RUNS && before === RUNS && "no longer runs",
    now === LINK && "a link to the path below",
    is && now !== LINK && before === LINK && "no longer a link",
    sizes.length > 0 && `a picture, ${sizes.join(" to ")}`,
    (is ?? was)?.bytes === 0 && "empty",
  ]
    .filter(Boolean)
    .join(", ")
}
