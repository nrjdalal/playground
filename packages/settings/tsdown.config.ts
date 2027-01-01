import { defineConfig } from "tsdown"

export default defineConfig({
  dts: {},
  entry: ["src/index.ts", "src/locked-copy.ts", "src/secret-store.ts", "src/vault-details.ts"],
  minify: true,
  outDir: "dist",
})
