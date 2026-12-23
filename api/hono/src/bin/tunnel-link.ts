import { tunnelOrigin } from "@packages/config/tunnel"

import { org } from "@/lib/org"
import { dataDir } from "@/lib/sessions/paths"
import { LINK_TTL_MS, linkUrl, mintLink } from "@/lib/tunnel-link"

// `bun run tunnel:link`: makes the one-time sign-in link the owner opens while a tunnel is set, replacing any unused one.
const origin = tunnelOrigin(org.tunnel.host, org.tunnel.web)
if (!origin) {
  console.error(
    "No tunnel is set (PLAYGROUND_TUNNEL_HOST), so this machine signs its owner in by itself",
  )
  process.exit(1)
}

const token = mintLink(dataDir())
console.log(`One use, ${LINK_TTL_MS / 60_000} minutes. Through the tunnel:
  ${linkUrl(origin, token)}
On this machine, its own web address followed by:
  ${linkUrl("", token)}`)
