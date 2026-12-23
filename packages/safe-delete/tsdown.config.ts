import { defineConfig } from "tsdown"

// The types read config's built kinds, since TypeScript 7.0 wrote a file it compiled from outside the package beside that file's source, which 7.1 does not.
export default defineConfig({
  dts: { tsconfig: "tsconfig.build.json" },
  entry: ["src/index.ts"],
  minify: true,
  outDir: "dist",
})
