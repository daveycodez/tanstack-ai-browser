import nx from "@nx/eslint-plugin"
import baseConfig from "../../eslint.config.mjs"

export default [
  ...baseConfig,
  ...nx.configs["flat/react"],
  // The Xcode and Android projects, with Capacitor's copies of the built site in them.
  { ignores: ["ios", "android"] }
]
