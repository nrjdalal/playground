import { DocsLayout } from "fumadocs-ui/layouts/docs"
import { RootProvider } from "fumadocs-ui/provider/next"

import { assertConsoleAccess } from "@/lib/auth/console"
import { contentSource } from "@/lib/content"
import { baseOptions } from "@/lib/fumadocs"

const consoleDocs = contentSource("console")

// The tree holds every doc's title, so this layout asserts too, as its page does: layouts and pages render in parallel, so neither can lean on the Console's.
export default async function Layout({ children }: { children: React.ReactNode }) {
  await assertConsoleAccess()
  return (
    <main className="console-docs">
      <RootProvider
        theme={{
          enabled: false,
        }}
        search={{
          options: {
            api: "/api/console/search",
          },
        }}
      >
        <DocsLayout
          {...baseOptions()}
          nav={{ enabled: false }}
          sidebar={{ enabled: false }}
          tree={consoleDocs.tree()}
        >
          {children}
        </DocsLayout>
      </RootProvider>
    </main>
  )
}
