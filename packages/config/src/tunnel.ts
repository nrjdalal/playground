// The loopback ports the ssh tunnel opens on the far machine by default, apart from org.ts since the web's client graph reads them through the env's keys and takes no schema with them.
export const TUNNEL_PORTS = { api: 14000, web: 13000 }

// Pure: the one origin the dashboard has through the tunnel, plain http on the tunnel's web port, since the far machine's end is its own loopback; none without a name.
export const tunnelOrigin = (
  host: string | undefined,
  port: number | string | undefined,
): string | undefined => (host ? `http://${host}:${Number(port || TUNNEL_PORTS.web)}` : undefined)

// Pure: whether a request names the tunnel: its Host, or a host a proxy forwarded it for, is the tunnel's name or its API's (portless's `api` label).
export const namesTunnel = (
  tunnel: string | undefined,
  ...hosts: (string | null | undefined)[]
): boolean =>
  Boolean(tunnel) &&
  hosts
    .flatMap((value) => (value ?? "").split(","))
    .some((value) => {
      const host = value.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "")
      return host === tunnel || host === `api.${tunnel}` || host.replace(".api.", ".") === tunnel
    })
