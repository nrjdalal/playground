import { useForm } from "@tanstack/react-form"
import { useMutation, useQueryClient } from "@tanstack/react-query"

import { KIND_ORDER, KINDS } from "@/app/(protected)/dashboard/apps/vault/components/mark"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { LOCKED_COPY_KEY } from "@/lib/locked-copy"
import {
  type Details,
  detailsSchema,
  foldersIn,
  saveDetails,
  VAULT_KEY,
  type VaultItem,
  type VaultKind,
} from "@/lib/vault"

const TEXT = [
  { label: "Name", name: "name", placeholder: undefined },
  { label: "Folder", name: "folder", placeholder: undefined },
  { label: "Website", name: "website", placeholder: "https://postbox.example" },
  { label: "Username", name: "login", placeholder: undefined },
] as const

// What the Vault knows of an item beside its value, which this form neither shows nor changes.
export function EditItem({
  item,
  items,
  onClose,
}: {
  item: VaultItem
  items: VaultItem[]
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const save = useMutation({
    mutationFn: (details: Details) => saveDetails(item, details),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: VAULT_KEY })
      void queryClient.invalidateQueries({ queryKey: LOCKED_COPY_KEY })
      toast.add({ title: "Saved", type: "success" })
      onClose()
    },
  })
  const { folder, kind, login, name, notes, website } = item
  const form = useForm({
    defaultValues: { folder, kind, login, name, notes, website } as Details,
    onSubmit: ({ value }) => save.mutate(value),
    validators: { onSubmit: detailsSchema },
  })
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="ph-no-capture max-h-[calc(100svh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto]"
        render={
          <form
            autoComplete="off"
            onSubmit={(event) => {
              event.preventDefault()
              void form.handleSubmit()
            }}
          />
        }
      >
        <DialogHeader>
          <DialogTitle>Edit {item.name}</DialogTitle>
          <DialogDescription className="sr-only">
            Its name, folder, kind, website, username and notes. Its value stays as it is.
          </DialogDescription>
        </DialogHeader>
        <FieldGroup className="-mx-1 min-h-0 gap-4 overflow-y-auto px-1">
          {TEXT.map(({ label, name, placeholder }) => (
            <form.Field key={name} name={name}>
              {(field) => (
                <Field data-invalid={!field.state.meta.isValid}>
                  <FieldLabel htmlFor={`vault-${name}`}>{label}</FieldLabel>
                  <Input
                    id={`vault-${name}`}
                    aria-invalid={!field.state.meta.isValid}
                    autoComplete="off"
                    data-1p-ignore
                    data-lpignore="true"
                    list={name === "folder" ? "vault-folders" : undefined}
                    placeholder={placeholder}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(event) => field.handleChange(event.target.value)}
                  />
                  {name === "folder" && (
                    <datalist id="vault-folders">
                      {foldersIn(items).map((one) => (
                        <option key={one} value={one} />
                      ))}
                    </datalist>
                  )}
                  {name === "folder" && (
                    <FieldDescription className="text-xs">
                      A new name makes a folder. Items with it in their stored name join by
                      themselves, and lose it from their plain name.
                    </FieldDescription>
                  )}
                  <FieldError errors={field.state.meta.errors} />
                </Field>
              )}
            </form.Field>
          ))}
          <form.Field name="kind">
            {(field) => (
              <Field>
                <FieldLabel htmlFor="vault-kind">Kind</FieldLabel>
                <NativeSelect
                  id="vault-kind"
                  className="w-full"
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value as VaultKind)}
                >
                  {KIND_ORDER.map((one) => (
                    <NativeSelectOption key={one} value={one}>
                      {KINDS[one].one}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            )}
          </form.Field>
          <form.Field name="notes">
            {(field) => (
              <Field data-invalid={!field.state.meta.isValid}>
                <FieldLabel htmlFor="vault-notes">Notes</FieldLabel>
                <Textarea
                  id="vault-notes"
                  aria-invalid={!field.state.meta.isValid}
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                />
                <FieldDescription className="text-xs">
                  Shown in plain text, so keep passwords out of it.
                </FieldDescription>
                <FieldError errors={field.state.meta.errors} />
              </Field>
            )}
          </form.Field>
          {save.error && <FieldError>{save.error.message}</FieldError>}
        </FieldGroup>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={save.isPending}>
            {save.isPending && <Spinner />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
