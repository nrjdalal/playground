"use client"

import { RouteError, type RouteErrorProps } from "@/components/common/route-error"

import "@/app/globals.css"

export default function GlobalError(props: RouteErrorProps) {
  return (
    <html lang="en">
      <body className="flex min-h-svh flex-col">
        <RouteError {...props} className="flex-1" />
      </body>
    </html>
  )
}
