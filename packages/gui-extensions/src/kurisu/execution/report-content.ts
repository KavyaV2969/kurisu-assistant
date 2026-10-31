import { Option, Schema } from "effect"
import {
  ExecutionLimits,
  Report,
  type ExecutionSnapshot,
  type NativeMessageRef,
  type ObservationGap,
  type ToolOutcome,
} from "../contract"
import type { NativeMessage } from "../native"
import type { RunRecord, SubmissionRecord } from "./references"

export const REPORT_FORMAT = 1

export const REPORT_ITEMS = 64

export const ShellMetadata = Schema.Struct({
  exit: Schema.optional(Schema.Number),
  signal: Schema.optional(Schema.String),
  truncated: Schema.optional(Schema.Boolean),
  timeout: Schema.optional(Schema.Boolean),
  status: Schema.optional(Schema.Literals(["completed", "running"])),
  shellID: Schema.optional(Schema.String),
})

export const ShellNotice = Schema.Struct({
  source: Schema.Literal("shell"),
  shellID: Schema.String,
  state: Schema.Literals(["completed", "cancelled", "error"]),
})

export type ReportContent = Omit<Report, "id" | "version" | "at" | "revision">

export const outcomePhases = {
  completed: "succeeded",
  error: "failed",
  running: "unknown",
  streaming: "unknown",
} as const

export function isReportable(snapshot: ExecutionSnapshot): boolean {
  const submission = snapshot.submission
  const reconciliation = snapshot.observation.reconciliation

  if (!submission) return false

  if (submission.end)
    return (
      submission.released !== undefined ||
      (reconciliation.state === "current" && reconciliation.at >= submission.end.at)
    )

  return submission.delivery.state === "delivered" && snapshot.execution.state === "suspended"
}

export function reportSources(
  record: RunRecord,
  submission: SubmissionRecord,
  content: ReportContent,
): NativeMessageRef[] {
  const server = record.configuration.target.server

  const refs = [
    { server, session: record.session, message: submission.prompt },
    ...content.responses,
    ...content.tools.map((tool) => ({ server: tool.ref.server, session: tool.ref.session, message: tool.ref.message })),
    ...content.changes.map((change) => change.step),
  ]

  return [...new Map(refs.map((ref) => [ref.message, ref])).values()].slice(0, ExecutionLimits.list)
}

export function reportExcerpt(text: string) {
  return {
    text: text.slice(0, ExecutionLimits.excerpt),
    complete: text.length <= ExecutionLimits.excerpt,
    total: text.length,
  }
}

type ToolPart = Extract<Extract<NativeMessage, { type: "assistant" }>["content"][number], { type: "tool" }>

export function outcomeTool(
  ref: NativeMessageRef,
  part: ToolPart,
  attribution: ToolOutcome["attribution"],
  settledShells: ReadonlySet<string>,
) {
  const state = part.state
  const metadata = "metadata" in state ? state.metadata : undefined

  const shell =
    part.name === "shell" ? Option.getOrUndefined(Schema.decodeUnknownOption(ShellMetadata)(metadata ?? {})) : undefined

  const text =
    "content" in state && state.content
      ? state.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n")
      : undefined

  const background = shell?.status === "running"
  const name = part.name.slice(0, ExecutionLimits.label) || "unknown"
  const call = part.id.slice(0, 256) || "unknown"

  const tool: ToolOutcome = {
    ref: { ...ref, call },
    name,
    status: outcomePhases[state.status],
    error:
      state.status === "error"
        ? {
            type: state.error.type.slice(0, ExecutionLimits.label) || "error",
            message: state.error.message.slice(0, ExecutionLimits.excerpt),
          }
        : undefined,
    excerpt:
      text === undefined
        ? undefined
        : { ...reportExcerpt(text), complete: text.length <= ExecutionLimits.excerpt && !shell?.truncated },
    attribution,
    shell: shell && {
      exit: shell.exit,
      signal: shell.signal?.slice(0, ExecutionLimits.label),
      truncated: shell.truncated,
      timeout: shell.timeout,
      background: background || undefined,
    },
  }

  const unsettled = state.status === "running" || state.status === "streaming"
  const detached = background && !(shell?.shellID && settledShells.has(shell.shellID))

  return {
    outcome: tool,
    residual:
      unsettled || detached
        ? `${name} ${call}: ${detached ? "moved to the background with no completion notice" : "had not finished"}`
        : undefined,
  }
}

const encoder = new TextEncoder()

export function constructReportContent(
  record: RunRecord,
  submission: SubmissionRecord,
  snapshot: ExecutionSnapshot,
  messages: readonly NativeMessage[],
  complete: boolean,
): ReportContent {
  const ordered = messages.toReversed()
  const start = ordered.findIndex((message) => message.id === submission.prompt && message.type === "user")
  const after = start < 0 ? [] : ordered.slice(start + 1)
  const stop = after.findIndex((message) => message.type === "user" || message.type === "shell")
  const range = stop < 0 ? after : after.slice(0, stop)
  const intruded = stop >= 0 && !range.some((message) => message.type === "idle")
  const current = snapshot.submission?.id === submission.id
  const server = record.configuration.target.server
  const attribution = { session: record.session, role: "run" as const, certainty: "exact" as const }

  const settledShells = new Set(
    ordered.flatMap((message) =>
      message.type === "synthetic"
        ? Option.toArray(Schema.decodeUnknownOption(ShellNotice)(message.metadata)).map((notice) => notice.shellID)
        : [],
    ),
  )

  const assistants = range.filter((message) => message.type === "assistant")
  const responses: NativeMessageRef[] = []
  const tools: ToolOutcome[] = []
  const changes: Report["changes"][number][] = []
  const outstanding: Report["outstanding"][number][] = []
  const residual: string[] = []

  assistants.forEach((message) => {
    const ref = { server, session: record.session, message: message.id }

    if (message.content.some((part) => part.type === "text")) responses.push(ref)

    if (message.error)
      outstanding.push({ kind: "failure", summary: message.error.message.slice(0, ExecutionLimits.label) })

    if (message.snapshot) {
      const files = message.snapshot.files ?? []

      changes.push({
        step: ref,
        files: files.slice(0, REPORT_ITEMS),
        complete: files.length <= REPORT_ITEMS,
        attribution: "agent-step",
        snapshot: {
          start: message.snapshot.start?.slice(0, ExecutionLimits.label),
          end: message.snapshot.end?.slice(0, ExecutionLimits.label),
        },
      })
    }

    message.content.forEach((part) => {
      if (part.type !== "tool") return
      const tool = outcomeTool(ref, part, attribution, settledShells)
      tools.push(tool.outcome)

      if (tool.outcome.status === "failed")
        outstanding.push({
          kind: "failure",
          summary: tool.outcome.error?.message.slice(0, 512) || "failed",
          ref: tool.outcome.ref,
        })

      if (tool.residual) residual.push(tool.residual)
    })
  })

  const final = assistants.findLast((message) => message.content.some((part) => part.type === "text"))

  const agentAssessment = final
    ? [
        {
          ref: { server, session: record.session, message: final.id },
          excerpt: reportExcerpt(final.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")),
        },
      ]
    : []

  if (current)
    snapshot.interactions
      .filter((item) => item.status.state === "pending")
      .forEach((item) =>
        outstanding.push({
          kind: item.kind,
          summary: (item.kind === "permission" ? item.action : item.title).slice(0, ExecutionLimits.label),
          interaction:
            item.kind === "permission"
              ? { kind: "permission", server: item.server, session: item.session, request: item.request }
              : { kind: item.kind, server: item.server, session: item.session, form: item.form },
        }),
      )

  if (current && !submission.end)
    residual.push(`Native execution is ${snapshot.execution.state}; it has not been observed to end.`)

  if (current && snapshot.observation.pendingInput > 0)
    residual.push("Native inbox input is still pending; stopping execution did not cancel it.")

  const gaps: ObservationGap[] = [
    ...snapshot.gaps.filter(
      (gap) =>
        (gap.until ?? Number.MAX_SAFE_INTEGER) >= submission.created &&
        (gap.from ?? 0) <= (submission.end?.at ?? Number.MAX_SAFE_INTEGER),
    ),
    ...(start < 0 || !complete
      ? [{ source: "report-source" as const, description: "The submission's prompt was not reached in native history" }]
      : []),
    ...(intruded
      ? [
          {
            source: "change-attribution" as const,
            description:
              "Other native input arrived before this busy period ended; its work is excluded and the end may cover it",
          },
        ]
      : []),
    ...(submission.end
      ? []
      : [{ source: "report-source" as const, description: "No ending was observed; the session may still resume" }]),
    ...(snapshot.observation.origin === "external"
      ? [{ source: "change-attribution" as const, description: "External activity was observed in the run's session" }]
      : []),
  ]

  const truncated = [responses, tools, changes, outstanding, residual].some((items) => items.length > REPORT_ITEMS)
  const settled = current ? submission.released !== undefined : true

  const whole =
    start >= 0 &&
    complete &&
    submission.end !== undefined &&
    !intruded &&
    !truncated &&
    snapshot.observation.origin !== "external"

  const state = residual.length > 0 ? "known" : whole && settled ? "none-known" : "unknown"

  const content = (count: number): ReportContent => ({
    task: record.task,
    run: record.run,
    submission: submission.id,
    end: submission.end && { reason: submission.end.end, ref: submission.end.ref },
    responses: responses.slice(-count),
    tools: tools.slice(0, count),
    changes: changes.slice(0, count),
    verification: [],
    agentAssessment,
    outstanding: outstanding.slice(0, count),
    residual: { state, items: residual.slice(0, count).map((item) => item.slice(0, ExecutionLimits.label)) },
    gaps: [
      ...gaps,
      ...(truncated || count < REPORT_ITEMS
        ? [
            {
              source: "report-source" as const,
              description: "Report lists were shortened; the rest is in native history",
            },
          ]
        : []),
    ].slice(-ExecutionLimits.list),
    complete: whole && count === REPORT_ITEMS,
    assessment: { state: "unassessed" },
  })

  const fit = (count: number): ReportContent =>
    count > 1 && encoder.encode(JSON.stringify(content(count))).byteLength > ExecutionLimits.payloadBytes - 4_096
      ? fit(Math.floor(count / 2))
      : content(count)

  return fit(REPORT_ITEMS)
}
