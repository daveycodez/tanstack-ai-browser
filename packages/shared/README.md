# @tanstack-ai-browser/shared

Code every `@tanstack-ai-browser` adapter shares. Today that is the tool-call argument repair, so each one hands `chat()` the same arguments for the same model output.

At every level a tool's input schema closes with `additionalProperties: false`:

1. A declared key (in `properties`, or matching a `patternProperties` pattern) stays.
2. An undeclared key that clearly means exactly one declared property becomes that property, where the call doesn't set it already: the same without case, `_` or `-` (`card_name` becomes `cardName`), or a small typo, within an edit distance of 2 of a property name of 4 or more letters (`baord` becomes `board`). A key near two properties is not renamed.
3. Every other undeclared key goes: keys the model made up (small on-device models, such as Gemini Nano in Chrome and ML Kit, and Apple's Foundation Models, write arguments into calls to tools that take none), and copies of the schema's own keywords (Gemini Nano copied a schema's `"required": ["edits"]` into a call).

A schema that doesn't close keeps every key. The repair reads into `properties`, `patternProperties`, an `additionalProperties` schema, `items`, `prefixItems`, a tuple's `additionalItems` and `allOf`; not `anyOf`, `oneOf` or `$ref`, where which branch a value takes isn't known.

```ts
import {
  declaredArguments,
  withDeclaredArguments
} from "@tanstack-ai-browser/shared"

// One call's arguments: { args: {}, repaired: true }
declaredArguments(
  { type: "object", properties: {}, additionalProperties: false },
  { cardName: "Brainstorm" }
)

// An adapter's stream: each TOOL_CALL_END's input and args, repaired for its tool.
yield * withDeclaredArguments(stream, options.tools)
```
