import nx from "@nx/eslint-plugin"
import baseConfig from "../../eslint.config.mjs"

export default [
  ...baseConfig,
  ...nx.configs["flat/react"],
  // The iOS project holds a copy of the built site.
  { ignores: ["ios"] }
]
