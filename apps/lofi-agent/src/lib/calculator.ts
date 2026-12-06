/**
 * The built-in calculator (./calculator-server.ts: mcp-server-calculator's
 * `calculate`, run in the page), and whether models get it.
 */
import { setting } from "#/lib/settings"

export { calculatorTool } from "#/lib/calculator-server"

/** Whether models get the calculator. On unless turned off in Settings. */
export const calculatorToolSetting = setting("calculatorTool", true)
