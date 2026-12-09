/**
 * Tool-call arguments as a tool's input schema leaves them, shared by every
 * adapter: `declaredArguments` for one call's arguments, `withDeclaredArguments`
 * for an adapter's stream.
 */
export { declaredArguments } from "./arguments.js"
export { withDeclaredArguments } from "./stream.js"
