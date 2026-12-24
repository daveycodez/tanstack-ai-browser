import { execFileSync } from "node:child_process"
import { cloudflare } from "@cloudflare/vite-plugin"
import { tanstackStart } from "@tanstack/react-start/plugin/vite"
import react from "@vitejs/plugin-react"
import {
  defaultClientConditions,
  defaultServerConditions,
  defineConfig
} from "vite"

const revision = execFileSync("git", ["rev-parse", "HEAD"], {
  encoding: "utf8"
}).trim()
const dirty =
  execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], {
    encoding: "utf8"
  }).trim().length > 0

export default defineConfig(({ isPreview }) => ({
  define: {
    __CHESS_BENCH_REVISION__: JSON.stringify(
      `${revision}${dirty ? "-dirty" : ""}`
    )
  },
  resolve: {
    conditions: ["@tanstack-ai-browser/source", ...defaultClientConditions]
  },
  ssr: {
    resolve: {
      conditions: ["@tanstack-ai-browser/source", ...defaultServerConditions]
    }
  },
  worker: { format: "es" },
  plugins: [
    cloudflare({
      viteEnvironment: { name: "ssr" },
      // The Worker uses no bindings, and the Workers runtime types clash with the
      // browser's (DOM).
      types: { generate: false },
      // No Workers debugger in preview servers, which include the one the
      // prerender starts: the plugin picks the first free port from 9229 up
      // and binds it later, so builds running in parallel can pick the same
      // port, and the loser's server answers every page with a 500
      // (EADDRINUSE). `cf dev` keeps the debugger.
      inspectorPort: isPreview ? false : undefined
    }),
    tanstackStart({
      prerender: { enabled: true, crawlLinks: true, failOnError: true }
    }),
    react()
  ]
}))
