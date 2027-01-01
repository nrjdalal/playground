import type { Sock, Upsert } from "./bridge"

// The sandbox's WhatsApp: a socket of the bridge's Sock shape held in memory, which gives each send an id and delivers it nowhere, and hands the bridge what the owner does through say.
export function simSocket(user: string) {
  let sends = 0
  let heard = 0
  let upsert: (arg: Upsert) => void = () => {}
  const sock: Sock = {
    ev: {
      emit: (_, arg) => upsert(arg as Upsert),
      on: (name, fn) => {
        if (name === "messages.upsert") upsert = fn as typeof upsert
      },
    },
    groupFetchAllParticipating: async () => ({}),
    sendMessage: async () => ({ key: { id: `sim-out-${++sends}` } }),
    updateProfilePicture: async () => {
      throw new Error("the sandbox has no profile photo")
    },
    user: { id: user },
  }
  return {
    say: (from: string, message: Record<string, unknown>) =>
      sock.ev.emit("messages.upsert", {
        messages: [{ key: { fromMe: false, id: `sim-in-${++heard}`, remoteJid: from }, message }],
        type: "notify",
      }),
    sock,
  }
}
