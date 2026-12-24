"use client"

import { features, type Feature, site } from "@packages/config/site"
import {
  RiArrowRightUpLine,
  RiDiscordFill,
  RiGithubFill,
  RiMenuLine,
  RiTwitterXFill,
} from "@remixicon/react"
import { cn } from "cn"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { useEffect, useState } from "react"

import { ModeToggle } from "@/components/common/mode-toggle"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { authClient } from "@/lib/auth/client"
import { config } from "@/lib/config"
import { isActive } from "@/lib/utils"

const socialLinks = [
  {
    href: site.social.discord,
    icon: RiDiscordFill,
    label: "Discord",
  },
  {
    href: site.social.github,
    icon: RiGithubFill,
    label: "GitHub",
  },
  {
    href: site.social.x,
    icon: RiTwitterXFill,
    label: "X",
  },
]

function SocialLinks({ onClick }: { onClick?: () => void }) {
  return (
    <div className="flex items-center gap-5 lg:gap-3">
      {socialLinks
        .filter((link) => link.href)
        .map((link) => (
          <Tooltip key={link.href}>
            <TooltipTrigger
              render={
                <a
                  href={link.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-foreground/60 hover:text-foreground transition-colors"
                  aria-label={link.label}
                  onClick={onClick}
                />
              }
            >
              <link.icon className="size-6" aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent>{link.label}</TooltipContent>
          </Tooltip>
        ))}
    </div>
  )
}

export function Navbar() {
  const pathname = usePathname()
  const [leaving, setLeaving] = useState(false)
  const [isOpen, setIsOpen] = useState(false)

  useEffect(() => {
    setLeaving(false)
  }, [pathname])

  if (["/console", "/dashboard", "/yard"].some((area) => pathname?.startsWith(area))) return null

  // A link with a `feature` is shown only when that feature is enabled; /hire has none, so it always shows (and is stripped from forks by the CLI).
  const allNavLinks: { href: string; label: string; external?: boolean; feature?: Feature }[] = [
    { href: "/docs", label: "Documentation", feature: "docs" },
    { href: "/api/docs", label: "API Docs", external: true, feature: "apiDocs" },
    { href: "/blog", label: "Blog", feature: "blog" },
  ]
  const navLinks = allNavLinks.filter((link) => !link.feature || features[link.feature])

  return (
    <header className="bg-background fixed top-0 left-0 z-50 w-full border-b">
      <div className="flex min-h-14 items-center justify-between pr-5 pl-3.5">
        <Link href="/" className="flex items-center gap-2 font-bold">
          {site.name}
        </Link>
        <div className="flex items-center gap-2.5">
          {/* Desktop Navigation */}
          <nav aria-label="Main navigation" className="mx-5 hidden items-center gap-8 lg:flex">
            {navLinks.map((link) => {
              const active = !link.external && isActive(pathname, link.href, { exact: false })
              if (link.external) {
                return (
                  <a
                    key={link.href}
                    href={link.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-foreground/60 hover:text-foreground/80 font-medium transition-colors"
                  >
                    {link.label}
                    <RiArrowRightUpLine className="-mt-3 inline size-3.5" />
                  </a>
                )
              }
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  className={cn(
                    "font-medium transition-colors",
                    active ? "text-foreground" : "hover:text-foreground/80 text-foreground/60",
                  )}
                >
                  {link.label}
                </Link>
              )
            })}
          </nav>

          {/* Social Links */}
          <div className="mr-5 hidden items-center gap-2.5 lg:flex">
            <SocialLinks />
          </div>

          {/* The dashboard signs this Mac's owner in by itself, so there is no Login: a visit with no session gets /dashboard's first-run pane, which signs the owner in. The hosted build has no dashboard pages, and a member signs in with GitHub. */}
          {config.hosted ? (
            <Button
              variant="outline"
              onClick={() => {
                setLeaving(true)
                void authClient.signIn.social({
                  callbackURL: config.app.url,
                  errorCallbackURL: config.app.url,
                  provider: "github",
                })
              }}
            >
              {leaving ? <Spinner /> : <RiGithubFill aria-hidden="true" />}
              Sign in with GitHub
            </Button>
          ) : (
            <Button
              role="link"
              className="w-24"
              variant="outline"
              onClick={() => setLeaving(true)}
              render={<Link href="/dashboard" />}
            >
              {leaving ? <Spinner /> : "Dashboard"}
            </Button>
          )}

          <div className="lg:-mr-2.5">
            <ModeToggle />
          </div>

          {/* Mobile Navigation */}
          <Sheet open={isOpen} onOpenChange={setIsOpen}>
            <SheetTrigger
              render={
                <Button
                  className="-mr-2.5 size-8 lg:hidden [&_svg]:size-4!"
                  aria-label="Open menu"
                  size="sm"
                  variant="outline"
                />
              }
            >
              <RiMenuLine aria-hidden="true" />
            </SheetTrigger>
            <SheetContent side="right">
              <SheetHeader>
                <SheetTitle
                  render={
                    <Link
                      href="/"
                      className="-mt-1 flex items-center gap-2 text-2xl font-bold"
                      onClick={() => setIsOpen(false)}
                    />
                  }
                >
                  {site.name}
                </SheetTitle>
              </SheetHeader>
              <nav className="ml-4 flex flex-col gap-5">
                {navLinks.map((link) => {
                  const active = !link.external && isActive(pathname, link.href, { exact: false })
                  if (link.external) {
                    return (
                      <a
                        key={link.href}
                        href={link.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-foreground/60 hover:text-foreground/80 font-medium transition-colors"
                        onClick={() => setIsOpen(false)}
                      >
                        {link.label}
                        <RiArrowRightUpLine className="-mt-3 inline size-3.5" />
                      </a>
                    )
                  }
                  return (
                    <Link
                      key={link.href}
                      href={link.href}
                      className={cn(
                        "font-medium transition-colors",
                        active ? "text-foreground" : "hover:text-foreground/80 text-foreground/60",
                      )}
                      onClick={() => setIsOpen(false)}
                    >
                      {link.label}
                    </Link>
                  )
                })}
                {site.social.github && (
                  <Button
                    role="link"
                    size="sm"
                    className="mt-2 w-fit"
                    onClick={() => setIsOpen(false)}
                    render={
                      <a href={site.social.github} target="_blank" rel="noopener noreferrer" />
                    }
                  >
                    <RiGithubFill className="size-4" />
                    Get {site.name}
                  </Button>
                )}
              </nav>
              {/* Mobile Social Links */}
              <div className="mt-2.5 ml-4 flex items-center gap-2.5">
                <SocialLinks onClick={() => setIsOpen(false)} />
              </div>
            </SheetContent>
          </Sheet>
        </div>
      </div>
    </header>
  )
}
