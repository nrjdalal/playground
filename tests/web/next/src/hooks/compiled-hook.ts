import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

// The web app builds every component and hook through the React Compiler (next.config.ts's reactCompiler), which keeps a value read in render for as long as its inputs stand. So a hook runs here as that build makes it: compiled by the same plugin, then rendered by a small stand-in for React's useState, useEffect and memo cache.
export const web = join(import.meta.dir, "../../../../../web/next")

const REACT = `
let current = null
export function mount(hook, arg) {
  const inst = { arg, caches: [], effects: [], pending: [], states: [] }
  inst.render = () => {
    current = inst
    inst.si = inst.ei = inst.ci = 0
    inst.value = hook(inst.arg)
    current = null
    for (const e of inst.pending.splice(0)) {
      e.cleanup?.()
      e.cleanup = e.create() ?? undefined
    }
  }
  inst.give = (next) => {
    inst.arg = next
    inst.render()
  }
  inst.render()
  return inst
}
export function useState(init) {
  const inst = current, i = inst.si++
  if (!(i in inst.states)) inst.states[i] = typeof init === "function" ? init() : init
  const set = (v) => {
    const next = typeof v === "function" ? v(inst.states[i]) : v
    if (Object.is(next, inst.states[i])) return
    inst.states[i] = next
    inst.render()
  }
  return [inst.states[i], set]
}
export function useEffect(create, deps) {
  const inst = current, i = inst.ei++
  const prev = inst.effects[i]
  if (prev && deps.every((d, k) => Object.is(d, prev.deps[k]))) return
  const e = prev ?? {}
  e.create = create
  e.deps = deps
  inst.effects[i] = e
  inst.pending.push(e)
}
export function c(n) {
  const inst = current, i = inst.ci++
  return (inst.caches[i] ??= Array.from({ length: n }, () => Symbol.for("react.memo_cache_sentinel")))
}
`

type Mounted<A, V> = { give: (arg: A) => void; value: V }

// The hook in src/hooks/<file>.ts, compiled, with each import it names in `imports` given as a file.
export const compiledHook = async <A, V>(
  file: string,
  name: string,
  imports: Record<string, string> = {},
): Promise<{ code: string; mount: (arg: A) => Mounted<A, V> }> => {
  const source = join(web, `src/hooks/${file}.ts`)
  const plugin = Bun.resolveSync("babel-plugin-react-compiler", web)
  const babel = (await import(Bun.resolveSync("@babel/core", import.meta.dir))) as {
    transformAsync: (code: string, options: object) => Promise<{ code: string }>
  }
  const typescript = Bun.resolveSync("@babel/plugin-syntax-typescript", import.meta.dir)
  const { code } = await babel.transformAsync(await Bun.file(source).text(), {
    babelrc: false,
    configFile: false,
    filename: source,
    plugins: [typescript, plugin],
  })
  const dir = await mkdtemp(join(tmpdir(), "compiled-hook-"))
  try {
    const react = join(dir, "react.js")
    await Bun.write(react, REACT)
    let built = new Bun.Transpiler({ loader: "ts" })
      .transformSync(code)
      .replaceAll(/"react(?:\/compiler-runtime)?"/g, JSON.stringify(react))
    for (const [from, to] of Object.entries(imports))
      built = built.replaceAll(JSON.stringify(from), JSON.stringify(to))
    await Bun.write(join(dir, "hook.js"), built)
    const { mount } = (await import(react)) as {
      mount: (hook: (arg: A) => V, arg: A) => Mounted<A, V>
    }
    const hook = ((await import(join(dir, "hook.js"))) as Record<string, (arg: A) => V>)[name]!
    return { code, mount: (arg) => mount(hook, arg) }
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
}
