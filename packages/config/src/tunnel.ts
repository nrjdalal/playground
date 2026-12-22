// The loopback ports the ssh tunnel opens on the far machine by default, apart from org.ts since the web's client graph reads them through the env's keys and takes no schema with them.
export const TUNNEL_PORTS = { api: 14000, web: 13000 }

// Pure: the one origin the dashboard has through the tunnel, plain http on the tunnel's web port, since the far machine's end is its own loopback; none without a name.
export const tunnelOrigin = (
  host: string | undefined,
  port: number | string | undefined,
): string | undefined => (host ? `http://${host}:${Number(port || TUNNEL_PORTS.web)}` : undefined)
