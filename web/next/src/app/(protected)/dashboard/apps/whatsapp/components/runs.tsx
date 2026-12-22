import { type Run, runsOf } from "@/lib/whatsapp-chat"

const TAGS = { bold: "strong", italic: "em", strike: "s" } as const

// WhatsApp's formatting as the phone draws it: bold, italic, strike, inline code and a monospace run.
export function Runs({ text }: { text: string }) {
  return <>{runsOf(text).map(draw)}</>
}

function draw(run: Run, key: number): React.ReactNode {
  if (typeof run === "string") return run
  if (run.style === "code" || run.style === "mono") {
    return (
      <code key={key} className="bg-muted rounded px-1 font-mono text-xs">
        {run.children.map(draw)}
      </code>
    )
  }
  const Tag = TAGS[run.style]
  return <Tag key={key}>{run.children.map(draw)}</Tag>
}
