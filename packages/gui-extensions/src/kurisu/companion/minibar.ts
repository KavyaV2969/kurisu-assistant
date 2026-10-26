import type { PendingInteraction, RunCard } from "../agent"
import type { DialogueEntry, Mode } from "../model"
import type { CompanionView } from "./contract"

type Line =
  | { kind: "none"; text?: never; full?: never; expression?: never }
  | { kind: "error" | "thinking" | "reply" | "task"; text: string; full: string; expression?: string }
  | { kind: "waiting"; text: string; full: string; expression: string; request: PendingInteraction }

/** Selects one collapsed-bar output, with bounded visible text and the original text for its tooltip. */
export function minibarLine(input: {
  mode: Mode | undefined
  error?: string
  pending?: string
  shown?: Pick<RunCard, "run" | "submission" | "interactions">
  narration?: CompanionView["narration"]
  activity?: string
  entries: readonly DialogueEntry[]
  thinking: boolean
  status: string
  waiting: (title: string) => string
  thinkingText: string
  failure: (notice: Extract<DialogueEntry, { kind: "notice" }>) => string
}): Line {
  const line = (kind: "error" | "thinking" | "reply" | "task", full: string, expression?: string): Line => ({
    kind,
    full,
    text: shorten(full),
    expression,
  })

  if (input.error || input.pending) return line("error", input.error ?? input.pending ?? "", "worried")
  const request = input.shown?.interactions[0]

  if (request) {
    const full = input.waiting(request.title)

    return { kind: "waiting", full, text: shorten(full), expression: "worried", request }
  }

  if (input.mode === "agent" && input.shown) {
    const narration = input.narration

    const current =
      narration?.state === "ready" &&
      input.shown.submission !== undefined &&
      narration.run === input.shown.run &&
      narration.submission === input.shown.submission

    const text = current ? narration.text : input.activity

    return line("task", [input.status, text].filter(Boolean).join(" · "), current ? narration.expression : undefined)
  }

  if (input.mode !== "chat") return { kind: "none" }

  if (input.thinking) return line("thinking", input.thinkingText, "thinking")
  // The newest outcome: a failed reply must not leave an older reply, or nothing, on the bar.
  const reply = input.entries.findLast((entry) => entry.kind === "character" || entry.kind === "notice")

  if (reply?.kind === "notice") return line("error", input.failure(reply), "worried")

  const segment = reply?.kind === "character" ? reply.segments[0] : undefined

  return reply?.kind === "character" && segment
    ? line("reply", reply.segments.map((item) => item.text).join(" "), reply.current ? segment.expression : undefined)
    : { kind: "none" }
}

function shorten(text: string) {
  const compact = text.replace(/\s+/g, " ").trim()

  return compact.length > 360 ? `${compact.slice(0, 359)}…` : compact
}
