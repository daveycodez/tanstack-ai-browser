import type { ToolCallPart, ToolResultPart } from "@tanstack/ai"
import type { ToolProps } from "@tanstack/ai-react/ui"
import { useContext, useMemo } from "react"

import type { chatOptions } from "#/chat/options"
import {
  Tool,
  ToolApproval,
  ToolContent,
  ToolHeader,
  ToolInput,
  ToolOutput
} from "#/components/ai/tool"
import type { ToolStatus } from "#/components/ai/tool"
import { approvedCalls, mcpStatusStore, mcpToolProblem } from "#/lib/mcp"
import { ReplyContext } from "./thread-context"
import type { ReplyState } from "./thread-context"
import { useChatContext } from "./ui-components"

const asText = (value: unknown) =>
  typeof value === "string" ? value : JSON.stringify(value, null, 2)

/** Whether the user rejected the call when it asked: it's recorded as failed, with why. */
const wasRejected = (part: ToolCallPart) => part.approval?.approved === false

/** Why a call failed, if it did. A rejected call didn't fail: it didn't run. */
export function errorOf(part: ToolCallPart, result?: ToolResultPart) {
  if (wasRejected(part)) return undefined
  if (result && (result.error || result.state === "error")) {
    return result.error ?? asText(result.content)
  }
  return part.state === "error" ? "The tool failed." : undefined
}

/**
 * Where a call is, from its state, as TanStack's example reads it. A call
 * with no result waits while another one in its message asks for approval:
 * it runs once that's answered.
 */
export function statusOf(
  part: ToolCallPart,
  result: ToolResultPart | undefined,
  { isRunning, isPaused }: Pick<ReplyState, "isRunning" | "isPaused">
): ToolStatus {
  if (wasRejected(part)) return "rejected"
  if (errorOf(part, result)) return "error"
  if (part.state === "approval-requested") return "approval"
  if (part.output !== undefined || result) return "done"
  if (isPaused) return "approval"
  if (part.state === "awaiting-input" || part.state === "input-streaming") {
    return isRunning ? "preparing" : "stopped"
  }
  return isRunning ? "running" : "stopped"
}

/** An approval's status while it still asks: not answered yet, or answered and not gone through. */
const isAsking = (status: string) => status === "pending" || status === "error"

/**
 * The chat's tool approvals, among its interrupts. Only MCP servers' tools
 * ask first, and useChat has no definition of them (thread.tsx), so each is
 * a "server-tool-approval".
 */
function useToolApprovals() {
  const { interrupts } = useChatContext()
  return interrupts.filter((interrupt) => interrupt.kind === "server-tool-approval")
}

/**
 * The ids of the tool calls that wait for an answer: each call's own card
 * asks (see McpTool).
 */
export function useCallsAsking(): ReadonlySet<string> {
  const ids = useToolApprovals()
    .filter((approval) => isAsking(approval.status))
    .map((approval) => approval.toolCallId)
  // The same set while the ids are the same, for the hooks that depend on it.
  const key = ids.join("\n")
  return useMemo(() => new Set(key ? key.split("\n") : []), [key])
}

const PROBLEMS = {
  changed: "This tool isn't the one that asked, so it can't be approved.",
  missing: "This tool isn't connected. Rejecting it ends the reply."
}

/**
 * Any MCP server's tool: its name and status, its arguments and result
 * inside. While its call waits for approval (src/lib/mcp.ts decides which
 * do), the card is the question, with Reject and Approve, as in HeroUI
 * Pro's chat: one box where the call is, not a second one under the reply.
 */
export function McpTool({ part, result }: ToolProps<typeof chatOptions>) {
  const reply = useContext(ReplyContext)
  const { resuming, messages, setMessages } = useChatContext()
  // Renders again when a server connects or goes, for mcpToolProblem.
  mcpStatusStore.use()
  const approval = useToolApprovals().find((interrupt) => interrupt.toolCallId === part.id)
  if (approval && isAsking(approval.status)) {
    const problem = mcpToolProblem(part.name, approval.binding.inputSchemaHash)
    // The run can't go on without the tool, not even to say it was rejected.
    // It ends here: setMessages drops what it waits for, and every call that
    // still asks is saved as a run saves a rejected one.
    const endRun = () =>
      setMessages(
        messages.map((message) => ({
          ...message,
          parts: message.parts.flatMap((p) => {
            if (p.type !== "tool-call" || p.state !== "approval-requested" || !p.approval) return [p]
            const error = "User declined tool execution"
            const output = { error }
            return [
              { ...p, state: "error" as const, approval: { ...p.approval, approved: false }, output },
              {
                type: "tool-result" as const,
                toolCallId: p.id,
                content: JSON.stringify(output),
                state: "error" as const,
                outcome: "denied" as const,
                error
              }
            ]
          })
        }))
      )
    return (
      <ToolApproval
        name={part.name}
        input={approval.originalArgs}
        isDisabled={!approval.canResolve || resuming}
        problem={problem && PROBLEMS[problem]}
        onApprove={() => {
          approvedCalls.set(part.id, approval.binding.inputSchemaHash)
          approval.resolveInterrupt(true)
        }}
        onDeny={() => (problem === "missing" ? endRun() : approval.resolveInterrupt(false))}
      />
    )
  }
  const status = statusOf(part, result, reply)
  const errorText = errorOf(part, result)
  // A rejected call has nothing to show but its arguments: it didn't run.
  const output =
    status === "rejected"
      ? undefined
      : (part.output ?? (typeof result?.content === "string" ? result.content : undefined))
  return (
    <Tool isFailed={status === "error" || status === "rejected"}>
      <ToolHeader name={part.name} status={status} />
      <ToolContent>
        <ToolInput input={part.input ?? part.arguments} />
        <ToolOutput output={output} errorText={errorText} />
      </ToolContent>
    </Tool>
  )
}
