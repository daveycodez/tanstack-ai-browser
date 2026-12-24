import { defineConfig } from "cf/config"

export default defineConfig({
  worker: {
    name: "checkers",
    // Can be advanced up to the date of the workerd version in the monorepo lockfile.
    compatibilityDate: "2026-10-26",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "@tanstack/react-start/server-entry",
    assets: { htmlHandling: "drop-trailing-slash" },
    observability: {
      enabled: true,
      traces: { enabled: true, headSamplingRate: 0.01 }
    }
  }
})
