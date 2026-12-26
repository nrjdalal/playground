import { WhatsappView } from "@/app/(protected)/dashboard/apps/whatsapp/components/whatsapp-view"
import { PageShell } from "@/components/shell/page-shell"

export default function Page() {
  return (
    <PageShell className="@container/whatsapp flex h-full flex-col">
      <WhatsappView />
    </PageShell>
  )
}
