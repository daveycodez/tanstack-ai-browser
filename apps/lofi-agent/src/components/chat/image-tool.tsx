/**
 * The built-in image tool's widget (lib/image.ts): the drawn images in a
 * row, in place of the usual tool row, scaled up with their pixels kept
 * sharp, then the model's message, as plain text in the reply's style. A
 * line while it draws (with the model's download, the first time), and a
 * short line if it fails or stops.
 */
import { Spinner, Typography } from "@heroui/react"
import type { ToolProps } from "@tanstack/ai-react/ui"
import { useContext } from "react"

import type { chatOptions } from "#/chat/options"
import { imageDownload, imagesOf, pickedImageModel } from "#/lib/image"
import { errorOf, statusOf } from "./mcp-tool"
import { ReplyContext } from "./thread-context"

export function ImageTool({ part, result }: ToolProps<typeof chatOptions>) {
  const reply = useContext(ReplyContext)
  const download = imageDownload.use()
  const model = pickedImageModel()
  const input = (part.input ?? {}) as { prompt?: unknown; message?: unknown }
  const prompt = typeof input.prompt === "string" ? input.prompt : undefined
  const message = typeof input.message === "string" ? input.message.trim() : ""
  const images = imagesOf(part.output ?? result?.content)
  if (images.length > 0) {
    return (
      <div className="flex flex-col gap-3">
        <div role="group" aria-label={prompt ? `Images of ${prompt}` : "Images"} className="flex flex-wrap gap-2">
          {images.map((src, i) => (
            <img
              key={i}
              src={src}
              alt={prompt ?? "Generated image"}
              width={16}
              height={16}
              className="size-32 rounded-md bg-surface-secondary [image-rendering:pixelated]"
            />
          ))}
        </div>
        {/* Plain text, not markdown: the message can't hold an image or link. */}
        {message && (
          <div className="prose prose-sm max-w-none wrap-break-word">
            <p>{message}</p>
          </div>
        )}
      </div>
    )
  }

  const status = statusOf(part, result, reply)
  if (status === "error") {
    return (
      <Typography type="body-xs" className="text-danger">
        Couldn&apos;t draw{prompt ? ` ${prompt}` : " the image"}. {errorOf(part, result)}
      </Typography>
    )
  }
  // No result and no reply running: stopped, or the page was ended mid-drawing (iOS ends
  // a tab past its memory limit, and the chat comes back with the call but no result).
  if (status === "stopped") {
    return (
      <Typography type="body-xs" color="muted">
        Drawing didn&apos;t finish.
      </Typography>
    )
  }
  if (status === "approval") {
    return (
      <Typography type="body-xs" color="muted">
        Waiting to draw{prompt ? ` ${prompt}` : ""}.
      </Typography>
    )
  }
  return (
    <Typography type="body-xs" color="muted" className="flex items-center gap-2">
      <Spinner size="sm" color="current" />
      {download !== undefined
        ? `Downloading ${model?.name ?? "the image model"}… ${Math.round(download * 100)}%`
        : prompt
          ? `Drawing ${prompt}…`
          : "Drawing…"}
    </Typography>
  )
}
