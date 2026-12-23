import { DocsLayout } from "fumadocs-ui/layouts/docs"
import { RootProvider } from "fumadocs-ui/provider/next"

import { DocsFooter, DocsNav, DocsSearch } from "@/components/docs/sidebar"
import { SidebarFloatingTrigger } from "@/components/shell/sidebar-floating-trigger"
import { SidebarToggleRail } from "@/components/shell/sidebar-toggle-rail"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarProvider,
} from "@/components/ui/sidebar"
import { contentSource } from "@/lib/content"
import { resolveDocsNav } from "@/lib/docs"
import { baseOptions } from "@/lib/fumadocs"

const docs = contentSource("docs")

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <SidebarProvider>
      <Sidebar className="md:pt-12" collapsible="offcanvas">
        <SidebarHeader className="mt-2.5">
          <DocsSearch />
        </SidebarHeader>
        <SidebarContent>
          <DocsNav groups={resolveDocsNav("docs")} />
        </SidebarContent>
        <SidebarFooter className="border-t">
          <DocsFooter />
        </SidebarFooter>
        <SidebarToggleRail />
      </Sidebar>
      {/* on a phone the button's row sticks under the site header, so the contents bar sticks 40px lower and a linked heading rests below both */}
      <main className="max-md:[--fd-banner-height:6rem] max-md:[&_:is(h2,h3,h4,h5,h6)]:scroll-mt-38">
        <div className="bg-background sticky top-14 z-20 flex h-10 items-center border-b px-4 md:contents">
          <SidebarFloatingTrigger className="max-md:static max-md:m-0 max-md:-ml-3" />
        </div>
        <RootProvider
          theme={{
            enabled: false,
          }}
        >
          <DocsLayout
            {...baseOptions()}
            nav={{ enabled: false }}
            sidebar={{ enabled: false }}
            tree={docs.tree()}
          >
            {children}
          </DocsLayout>
        </RootProvider>
      </main>
    </SidebarProvider>
  )
}
