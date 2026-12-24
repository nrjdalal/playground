"use client"

import { useRef } from "react"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"

// One confirm for every "are you sure" in the app, because the scaffold is the part that drifts: the pending state opens it, preventDefault keeps it open while the work runs, and every control disables so a second click cannot fire the same mutation twice.
export function ConfirmDialog({
  action,
  description,
  onConfirm,
  onOpenChange,
  open,
  pending = false,
  title,
  variant,
}: {
  action: string
  description: React.ReactNode
  onConfirm: () => void
  onOpenChange: (open: boolean) => void
  open: boolean
  pending?: boolean
  title: React.ReactNode
  variant?: "default" | "destructive"
}) {
  // a caller clears what the dialog names as it closes, so the last open words hold while it fades
  const shown = useRef({ action, description, title, variant })
  if (open) shown.current = { action, description, title, variant }
  const words = shown.current

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{words.title}</AlertDialogTitle>
          <AlertDialogDescription>{words.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant={words.variant}
            disabled={pending}
            onClick={(event) => {
              // The dialog would close on click and take the pending state with it, so the mutation would lose what it was acting on.
              event.preventDefault()
              onConfirm()
            }}
          >
            {words.action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
