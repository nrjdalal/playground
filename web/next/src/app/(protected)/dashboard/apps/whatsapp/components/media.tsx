import {
  RiFilePdf2Line,
  RiImageLine,
  RiMapPin2Line,
  RiMicLine,
  RiVideoLine,
} from "@remixicon/react"

import { Runs } from "@/app/(protected)/dashboard/apps/whatsapp/components/runs"
import { type FileInfo, sizeLabel } from "@/lib/whatsapp-chat"

const KINDS = {
  image: { icon: RiImageLine, label: "Photo" },
  pdf: { icon: RiFilePdf2Line, label: "PDF" },
  video: { icon: RiVideoLine, label: "Video" },
  voice: { icon: RiMicLine, label: "Voice note" },
} as const

// A file the chat holds, by its kind, name and size: the record keeps no bytes, so the tile names the file rather than showing it.
export function FileTile({ caption, file }: { caption?: string; file: FileInfo }) {
  const { icon: Icon, label } = KINDS[file.kind]
  return (
    <span className="flex flex-col gap-1">
      <span className="bg-muted flex items-center gap-2 rounded-md px-2 py-2">
        <Icon className="text-muted-foreground size-4 shrink-0" />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-xs font-medium">{file.name}</span>
          <span className="text-2xs text-muted-foreground">
            {label} · {sizeLabel(file.size)}
          </span>
        </span>
      </span>
      {caption ? (
        <span className="whitespace-pre-wrap">
          <Runs text={caption} />
        </span>
      ) : null}
    </span>
  )
}

// A shared location, by its name and its coordinates.
export function LocationTile({
  latitude,
  longitude,
  name,
}: {
  latitude: number
  longitude: number
  name?: string
}) {
  return (
    <span className="bg-muted flex items-center gap-2 rounded-md px-2 py-2">
      <RiMapPin2Line className="text-muted-foreground size-4 shrink-0" />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-xs font-medium">{name ?? "Location"}</span>
        <span className="text-2xs text-muted-foreground font-mono tabular-nums">
          {latitude}, {longitude}
        </span>
      </span>
    </span>
  )
}
