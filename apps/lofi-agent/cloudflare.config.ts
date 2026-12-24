import { defineConfig } from "cf/config"

export default defineConfig({
  worker: {
    name: "lofi-agent",
    compatibilityDate: "2025-09-02",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "@tanstack/react-start/server-entry",
    // Pages are served without a trailing slash: /about/ redirects to /about.
    assets: { htmlHandling: "drop-trailing-slash" }
  }
})
