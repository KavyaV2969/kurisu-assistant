import { Exit, Option, Schema } from "effect"
import {
  ActivityPage,
  ExecutionLimits,
  type Excerpt,
  type Observation,
  type RunId,
  type SessionID,
} from "../contract"

const encoder = new TextEncoder()

export const fitsPayload = <T>(value: T): boolean =>
  encoder.encode(JSON.stringify(value)).byteLength <= ExecutionLimits.payloadBytes

export const fits = fitsPayload

export function bounded(text: string, max: number, fallback: string): string {
  return text.slice(0, max) || fallback
}

export function excerpt(
  text: string,
  total = text.length,
  max: number = ExecutionLimits.excerpt,
): Excerpt {
  return total <= max && text.length === total
    ? { text, complete: true }
    : { text: text.slice(0, max), complete: false, total }
}

export type ToolSummaryInput = {
  readonly command?: unknown
  readonly path?: unknown
  readonly [key: string]: unknown
}

export function toolSummary(name: string, input: ToolSummaryInput | unknown): Excerpt | undefined {
  if (name !== "shell" && !["read", "write", "edit", "glob", "grep"].includes(name)) return undefined
  if (!input || typeof input !== "object") return undefined

  const record = input as Record<string, unknown>
  const target = name === "shell" ? record.command : record.path
  const text = Option.getOrUndefined(Schema.decodeUnknownOption(Schema.NonEmptyString)(target))

  return text ? excerpt(text, text.length, ExecutionLimits.label) : undefined
}

export function contentText(content: ReadonlyArray<{ readonly type: string; readonly text?: string }>): string {
  return content.flatMap((item) => (item.type === "text" && item.text ? [item.text] : [])).join("\n")
}

export function phaseOf(
  status: "streaming" | "running" | "completed" | "error",
): "called" | "progress" | "succeeded" | "failed" {
  if (status === "completed") return "succeeded"
  if (status === "error") return "failed"
  if (status === "running") return "progress"
  return "called"
}

export function shorten(observation: Observation, limit: number): Observation {
  if (!("content" in observation) || !observation.content || observation.content.text.length <= limit)
    return observation

  const content = observation.content
  return {
    ...observation,
    content: { text: content.text.slice(0, limit), complete: false, total: content.total ?? content.text.length },
  }
}

export type FitPageResult =
  | { readonly result: "available"; readonly page: ActivityPage }
  | { readonly result: "failed"; readonly error: "unsupported-response" }

export function fitActivityPage(input: {
  readonly run: RunId
  readonly session: SessionID
  readonly items: readonly Observation[]
  readonly next?: string
}): FitPageResult {
  const omitted = Math.max(0, input.items.length - ExecutionLimits.activityPage)
  const kept = input.items.slice(omitted)
  const next = input.next && input.next.length <= ExecutionLimits.label ? input.next : undefined

  for (const limit of [ExecutionLimits.excerpt, 1_024, 256, 0]) {
    const items = kept.map((item) => shorten(item, limit))
    const page: ActivityPage = {
      run: input.run,
      session: input.session,
      items,
      omitted,
      complete:
        omitted === 0 && items.every((item) => !("content" in item) || !item.content || item.content.complete),
      next,
    }

    if (Exit.isSuccess(Schema.encodeUnknownExit(ActivityPage)(page)) && fitsPayload({ result: "available", page }))
      return { result: "available", page }
  }

  return { result: "failed", error: "unsupported-response" }
}
