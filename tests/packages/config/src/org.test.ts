import { describe, expect, test } from "bun:test"

import { orgOf } from "../../../../packages/config/src/org"

describe("orgOf", () => {
  test("with nothing set, every value is a generic default, and no integration is read", () => {
    expect(orgOf({})).toEqual({
      cluster: { key: undefined, peers: [] },
      ledger: { title: "Firefighting" },
      local: { models: [], url: "http://127.0.0.1:18000" },
      owner: { name: "Owner" },
      sessions: { names: undefined, products: undefined },
      tunnel: { api: 14000, host: undefined, target: "mac", web: 13000 },
      work: { label: "Work", org: undefined },
    })
  })

  test("refuses a tunnel target that reads as a flag and a port out of range", () => {
    expect(() => orgOf({ PLAYGROUND_TUNNEL_TARGET: "-oProxyCommand=x" })).toThrow()
    expect(() => orgOf({ PLAYGROUND_TUNNEL_WEB_PORT: "80" })).toThrow()
  })

  test("a full config reads every key", () => {
    expect(
      orgOf({
        PLAYGROUND_LEDGER_TITLE: "Ledger",
        PLAYGROUND_LOCAL_MODEL_URL: "http://127.0.0.1:18001",
        PLAYGROUND_LOCAL_MODELS: "M=qwen4-35b-a3b-nvfp4-redhat",
        PLAYGROUND_ORG_NAMES: "zephyrco|zephyr-labs",
        PLAYGROUND_ORG_PRODUCTS: "^grade the quokka tickets",
        PLAYGROUND_OWNER_NAME: "Merritt",
        PLAYGROUND_PEER_KEY: "/home/you/.ssh/cluster",
        PLAYGROUND_PEERS: "machine-b=you@10.0.0.2",
        PLAYGROUND_TUNNEL_API_PORT: "14001",
        PLAYGROUND_TUNNEL_TARGET: "you@machine-c",
        PLAYGROUND_TUNNEL_WEB_PORT: "13001",
        WORK_GITHUB_ORG: "example",
        WORK_LABEL: "Day job",
      }),
    ).toEqual({
      cluster: {
        key: "/home/you/.ssh/cluster",
        peers: [{ name: "machine-b", target: "you@10.0.0.2" }],
      },
      ledger: { title: "Ledger" },
      local: {
        models: [{ id: "qwen4-35b-a3b-nvfp4-redhat", label: "M" }],
        url: "http://127.0.0.1:18001",
      },
      owner: { name: "Merritt" },
      sessions: { names: "zephyrco|zephyr-labs", products: "^grade the quokka tickets" },
      tunnel: { api: 14001, host: undefined, target: "you@machine-c", web: 13001 },
      work: { label: "Day job", org: "example" },
    })
  })

  test("an empty value reads as unset", () => {
    expect(
      orgOf({
        PLAYGROUND_OWNER_NAME: "",
        WORK_GITHUB_ORG: "",
      }),
    ).toMatchObject({
      owner: { name: "Owner" },
      work: { org: undefined },
    })
  })

  test("an org pattern that is no regex is refused", () => {
    expect(() => orgOf({ PLAYGROUND_ORG_NAMES: "zephyr(" })).toThrow()
    expect(() => orgOf({ PLAYGROUND_ORG_PRODUCTS: "[quokka" })).toThrow()
  })

  test("an org pattern holding PostgreSQL's \\m or \\M word boundary is refused with the \\b fix, and an escaped backslash before m reads", () => {
    expect(() => orgOf({ PLAYGROUND_ORG_NAMES: "\\mzephyr\\M" })).toThrow(/\\b/)
    expect(() => orgOf({ PLAYGROUND_ORG_PRODUCTS: "^grade\\M" })).toThrow(/\\b/)
    expect(orgOf({ PLAYGROUND_ORG_NAMES: "\\bzephyr\\b|a\\\\m" }).sessions.names).toBe(
      "\\bzephyr\\b|a\\\\m",
    )
  })

  test("peers are a comma list of name=user@host, each read in its order, spaces around an entry dropped", () => {
    expect(
      orgOf({ PLAYGROUND_PEERS: "machine-b=you@10.0.0.2, machine-c=me@machine-c" }).cluster.peers,
    ).toEqual([
      { name: "machine-b", target: "you@10.0.0.2" },
      { name: "machine-c", target: "me@machine-c" },
    ])
  })

  test("a peer that could become an ssh flag or a second argument, or has no name, is refused, and so is a key that is not an absolute path", () => {
    for (const peers of [
      "machine-b=-oProxyCommand=x@h",
      "machine-b=you@-h",
      "machine-b=you @h",
      "you@10.0.0.2",
      "-b=you@h",
      "machine-b=host",
    ]) {
      expect(() => orgOf({ PLAYGROUND_PEERS: peers })).toThrow()
    }
    expect(() => orgOf({ PLAYGROUND_PEER_KEY: "~/.ssh/cluster" })).toThrow()
  })

  test("local models are a comma list of label=model-id, each read in its order", () => {
    expect(
      orgOf({ PLAYGROUND_LOCAL_MODELS: "M=qwen4-35b-a3b-nvfp4-redhat, K=qwen4-35b-a3b-nvfp4" })
        .local.models,
    ).toEqual([
      { id: "qwen4-35b-a3b-nvfp4-redhat", label: "M" },
      { id: "qwen4-35b-a3b-nvfp4", label: "K" },
    ])
  })

  test("a local model id that could become a flag, one with no label, and a server url that is not http are refused", () => {
    for (const env of [
      { PLAYGROUND_LOCAL_MODELS: "M=-x" },
      { PLAYGROUND_LOCAL_MODELS: "M=a b" },
      { PLAYGROUND_LOCAL_MODELS: "qwen4" },
      { PLAYGROUND_LOCAL_MODELS: "-M=qwen4" },
      { PLAYGROUND_LOCAL_MODEL_URL: "file:///etc/passwd" },
    ])
      expect(() => orgOf(env)).toThrow()
  })

  // a peer's password item takes its name lowercased, so two names equal but for case would share one (#2535)
  test("two peers whose names differ only in case are refused, and so is a name listed twice", () => {
    expect(() =>
      orgOf({ PLAYGROUND_PEERS: "Spark-9DFB=you@10.0.0.2, spark-9dfb=me@10.0.0.3" }),
    ).toThrow("each peer name is listed once, in any case")
    expect(() =>
      orgOf({ PLAYGROUND_PEERS: "machine-b=you@10.0.0.2, machine-b=me@10.0.0.3" }),
    ).toThrow()
    expect(
      orgOf({ PLAYGROUND_PEERS: "machine-b=you@10.0.0.2, machine-c=you@10.0.0.2" }).cluster.peers,
    ).toHaveLength(2)
  })

  test("a work org that is not a GitHub login is refused, so it adds nothing to the search", () => {
    expect(() => orgOf({ WORK_GITHUB_ORG: "example is:closed" })).toThrow()
  })

  test("the tunnel names no host by default and its far machine mac, and refuses values that could become a flag or an origin", () => {
    expect(orgOf({}).tunnel).toEqual({ api: 14000, host: undefined, target: "mac", web: 13000 })
    expect(orgOf({ PLAYGROUND_TUNNEL_HOST: "spark.playground.localhost" }).tunnel.host).toBe(
      "spark.playground.localhost",
    )
    for (const env of [
      { PLAYGROUND_TUNNEL_HOST: "https://spark.playground.localhost" },
      { PLAYGROUND_TUNNEL_HOST: "a,b" },
      { PLAYGROUND_TUNNEL_TARGET: "-oProxyCommand=x" },
    ])
      expect(() => orgOf(env)).toThrow()
  })
})
