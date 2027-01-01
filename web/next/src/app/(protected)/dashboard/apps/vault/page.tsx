import { VaultView } from "@/app/(protected)/dashboard/apps/vault/components/vault-view"
import { PageShell } from "@/components/shell/page-shell"

export default function Page() {
  return (
    <PageShell size="lg" className="h-full">
      <VaultView />
    </PageShell>
  )
}
