"use client"

import dynamic from "next/dynamic"

import { Spinner } from "@/components/ui/spinner"
import { type ChangeRead, fileFacts } from "@/lib/accept-change"

// The patch view's package loads only when an accept card shows a change, as the viewer loads it.
const TextChange = dynamic(
  () => import("@/components/dashboard/viewer/patch-view").then((view) => view.TextChange),
  { loading: () => <Spinner />, ssr: false },
)

// What accepting one proposal changes, file by file, whole: each file's name and facts over its lines, or why the change cannot be shown.
export function AcceptChange({ read }: { read: ChangeRead | undefined }) {
  if (!read) return null
  if (read.error) return <p className="text-destructive">Approve is off: {read.error.message}</p>
  if (!read.data) return <Spinner />
  if (read.data.files.length === 0) return <p>It reads the same as the accepted copy.</p>
  return (
    <div className="flex min-w-0 flex-col gap-3" data-slot="accept-change">
      {read.data.files.map((file, at) => {
        const [was, is] = [file.was?.text ?? null, file.is?.text ?? null]
        return (
          <div key={`${at} ${file.name}`} className="min-w-0 overflow-hidden rounded-md border">
            <p className="bg-muted/50 px-3 py-1.5 text-xs">
              <code className="text-foreground font-mono break-all">{file.name}</code>{" "}
              {fileFacts(file)}
            </p>
            {was !== is && (
              <div className="max-h-[32rem] overflow-y-auto border-t">
                <TextChange
                  fallback={
                    <pre className="p-3 font-mono text-xs break-words whitespace-pre-wrap">
                      {was !== null && `Before:\n${was}\n\n`}
                      {is !== null && `After:\n${is}`}
                    </pre>
                  }
                  is={is}
                  name={file.name}
                  was={was}
                />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
