import { PageHeader } from "@/components/shell/page-header"
import { PageShell } from "@/components/shell/page-shell"
import { assertConsoleAccess } from "@/lib/auth/console"

export default async function Page() {
  await assertConsoleAccess()
  return (
    <PageShell>
      <PageHeader title="Console" description="Admin tools, in the sidebar for admins." />
    </PageShell>
  )
}
