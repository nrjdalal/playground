import type { ReactNode } from "react"

// The phone the chat sits in: a 420 by 812 shape as large as its cell's height and width allow, whose body, side edge and island are decoration. In a pane under 12rem wide that shape would leave the chat no height, so the phone takes its cell's. A window under the `framed` variant's size, a real phone's, draws none of it, and the chat fills the cell.
export function PhoneFrame({ children }: { children: ReactNode }) {
  return (
    <div
      data-slot="phone-frame"
      className="framed:@container-size col-span-full min-h-0 min-w-0 self-stretch @max-3xs/whatsapp:row-start-3 @md/whatsapp:[grid-area:1/2/-1/3]"
    >
      <div className="framed:aspect-[420/812] framed:h-[min(812px,100cqh,100cqw*812/420)] framed:p-2.5 @max-[12rem]/whatsapp:framed:aspect-auto @max-[12rem]/whatsapp:framed:h-full relative mx-auto h-full min-w-0">
        <span
          aria-hidden="true"
          data-part="edge"
          className="bg-border framed:block absolute top-[22%] -right-0.5 hidden h-[9%] w-1 rounded-r-sm"
        />
        <span
          aria-hidden="true"
          data-part="body"
          className="bg-muted framed:block absolute inset-0 hidden rounded-[2.75rem] border"
        />
        <div className="bg-background framed:rounded-[2.125rem] @container relative flex h-full flex-col overflow-hidden rounded-xl border">
          <span
            aria-hidden="true"
            data-part="island"
            className="bg-card framed:flex hidden h-7 shrink-0 items-end justify-center"
          >
            <span className="bg-foreground dark:bg-background h-5 w-20 rounded-full" />
          </span>
          {children}
        </div>
      </div>
    </div>
  )
}
