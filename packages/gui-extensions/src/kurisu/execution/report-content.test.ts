import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { SessionID } from "@opencode/schema/session-id"
import { SessionMessage } from "@opencode/schema/session-message"
import {
  ExecutionLimits,
  ExecutionSnapshot,
  ReportId,
  RunConfiguration,
  RunId,
  ServerId,
  SubmissionId,
  SubmissionKey,
  TaskId,
} from "../contract"
import type { NativeMessage } from "../native"
import type { RunRecord, SubmissionRecord } from "./references"
import {
  REPORT_FORMAT,
  REPORT_ITEMS,
  constructReportContent,
  isReportable,
  outcomePhases,
  outcomeTool,
  reportExcerpt,
  reportSources,
} from "./report-content"

const server = ServerId.make("sidecar")
const session = SessionID.make("ses_01")
const run = RunId.make("krn_01")
const task = TaskId.make("ktk_01")
const prompt = SessionMessage.ID.make("msg_kurisu_0001")
const submissionId = SubmissionId.make("ksb_01")

const configuration = Schema.decodeUnknownSync(RunConfiguration)({
  target: { backend: "opencode", server, environment: "local" },
  workspace: "C:\\work\\game",
  agent: "build",
  model: { providerID: "kurisu-mock", id: "scripted" },
  permissions: [],
})

const baseSubmission = {
  id: submissionId,
  key: SubmissionKey.make("key-1"),
  prompt,
  fingerprint: {
    version: 1,
    sha256: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  },
  created: 900,
  admission: { state: "accepted", at: 900, source: "event" },
  delivery: { state: "delivered", at: 950, source: "event" },
} as const

const baseSnapshot = {
  revision: 3,
  at: 1_000,
  task,
  run,
  native: { server, session },
  requested: configuration,
  preparation: { state: "ready", at: 800 },
  submission: baseSubmission,
  execution: { state: "running", since: 940, lastObservedAt: 1_000 },
  connection: { state: "connected", since: 100 },
  observation: {
    readiness: "ready",
    reconciliation: { state: "current", at: 990 },
    origin: "managed",
    pendingInput: 0,
    eligibility: { state: "withheld", reason: "native-busy" },
  },
  interactions: [],
  interactionTotal: 0,
  report: { state: "none" },
  gaps: [],
  assessment: { state: "unassessed" },
} satisfies typeof ExecutionSnapshot.Encoded

const snapshotOf = (fields: Partial<typeof ExecutionSnapshot.Encoded> = {}): ExecutionSnapshot =>
  Schema.decodeUnknownSync(ExecutionSnapshot)({ ...baseSnapshot, ...fields })

const recordOf = (submissionRecord: SubmissionRecord): RunRecord => ({
  run,
  task,
  configuration,
  session,
  created: 500,
  preparation: { state: "ready", at: 800 },
  reserved: 10,
  gaps: [],
  submissions: [submissionRecord],
})

describe("isReportable", () => {
  test("returns false when submission is missing", () => {
    const snapshot = snapshotOf({ submission: undefined })
    expect(isReportable(snapshot)).toBe(false)
  })

  test("returns true when submission is ended and released", () => {
    const snapshot = snapshotOf({
      submission: {
        ...baseSubmission,
        end: { at: 1_200, end: { kind: "completed" }, source: "event" },
        released: 1_250,
      },
    })
    expect(isReportable(snapshot)).toBe(true)
  })

  test("returns true when submission is ended and reconciliation is current and at/after end time", () => {
    const snapshot = snapshotOf({
      submission: {
        ...baseSubmission,
        end: { at: 1_200, end: { kind: "completed" }, source: "event" },
      },
      observation: {
        readiness: "ready",
        reconciliation: { state: "current", at: 1_200 },
        origin: "managed",
        pendingInput: 0,
        eligibility: { state: "withheld", reason: "native-busy" },
      },
    })
    expect(isReportable(snapshot)).toBe(true)
  })

  test("returns false when submission is ended without released and reconciliation is behind", () => {
    const snapshot = snapshotOf({
      submission: {
        ...baseSubmission,
        end: { at: 1_200, end: { kind: "completed" }, source: "event" },
      },
      observation: {
        readiness: "ready",
        reconciliation: { state: "current", at: 1_199 },
        origin: "managed",
        pendingInput: 0,
        eligibility: { state: "withheld", reason: "native-busy" },
      },
    })
    expect(isReportable(snapshot)).toBe(false)
  })

  test("returns false when submission is ended without released and reconciliation is not current", () => {
    const snapshot = snapshotOf({
      submission: {
        ...baseSubmission,
        end: { at: 1_200, end: { kind: "completed" }, source: "event" },
      },
      observation: {
        readiness: "ready",
        reconciliation: { state: "stale", since: 1_100 },
        origin: "managed",
        pendingInput: 0,
        eligibility: { state: "withheld", reason: "native-busy" },
      },
    })
    expect(isReportable(snapshot)).toBe(false)
  })

  test("returns true for unended submission when delivered and execution is suspended", () => {
    const snapshot = snapshotOf({
      execution: { state: "suspended", since: 1_100, lastObservedAt: 1_100, cause: "native-shutdown" },
      submission: {
        ...baseSubmission,
        delivery: { state: "delivered", at: 950, source: "event" },
      },
    })
    expect(isReportable(snapshot)).toBe(true)
  })

  test("returns false for unended submission when delivery is not delivered", () => {
    const snapshot = snapshotOf({
      execution: { state: "suspended", since: 1_100, lastObservedAt: 1_100, cause: "native-shutdown" },
      submission: {
        ...baseSubmission,
        delivery: { state: "pending", source: "event" },
      },
    })
    expect(isReportable(snapshot)).toBe(false)
  })

  test("returns false for unended submission when execution is not suspended", () => {
    const snapshot = snapshotOf({
      execution: { state: "running", since: 940, lastObservedAt: 1_000 },
      submission: {
        ...baseSubmission,
        delivery: { state: "delivered", at: 950, source: "event" },
      },
    })
    expect(isReportable(snapshot)).toBe(false)
  })
})

describe("reportExcerpt", () => {
  test("formats text within excerpt limit as complete", () => {
    const excerpt = reportExcerpt("short text")
    expect(excerpt).toEqual({
      text: "short text",
      complete: true,
      total: 10,
    })
  })

  test("truncates text exceeding excerpt limit as incomplete", () => {
    const longText = "a".repeat(ExecutionLimits.excerpt + 50)
    const excerpt = reportExcerpt(longText)
    expect(excerpt.complete).toBe(false)
    expect(excerpt.text.length).toBe(ExecutionLimits.excerpt)
    expect(excerpt.total).toBe(ExecutionLimits.excerpt + 50)
  })
})

describe("outcomeTool", () => {
  const ref = { server, session, message: prompt }
  const attribution = { session, role: "run" as const, certainty: "exact" as const }

  test("extracts completed tool call with succeeded status", () => {
    const res = outcomeTool(
      ref,
      {
        type: "tool",
        id: "call_1",
        name: "file_read",
        state: {
          status: "completed",
          content: [{ type: "text", text: "file content" }],
        },
      },
      attribution,
      new Set(),
    )

    expect(res.outcome).toMatchObject({
      name: "file_read",
      status: "succeeded",
      attribution,
      excerpt: { text: "file content", complete: true },
    })
    expect(res.residual).toBeUndefined()
  })

  test("extracts error tool call with failed status and error details", () => {
    const res = outcomeTool(
      ref,
      {
        type: "tool",
        id: "call_err",
        name: "build",
        state: {
          status: "error",
          error: { type: "BuildError", message: "compilation failed" },
        },
      },
      attribution,
      new Set(),
    )

    expect(res.outcome).toMatchObject({
      name: "build",
      status: "failed",
      error: { type: "BuildError", message: "compilation failed" },
    })
    expect(res.residual).toBeUndefined()
  })

  test("extracts running tool call with unknown status and residual", () => {
    const res = outcomeTool(
      ref,
      {
        type: "tool",
        id: "call_run",
        name: "test_runner",
        state: { status: "running" },
      },
      attribution,
      new Set(),
    )

    expect(res.outcome.status).toBe("unknown")
    expect(res.residual).toBe("test_runner call_run: had not finished")
  })

  test("handles running background shell without completion notice as detached", () => {
    const res = outcomeTool(
      ref,
      {
        type: "tool",
        id: "shell_1",
        name: "shell",
        state: {
          status: "completed",
          metadata: { status: "running", shellID: "sh_42", exit: 0 },
        },
      },
      attribution,
      new Set(),
    )

    expect(res.outcome.shell?.background).toBe(true)
    expect(res.residual).toBe("shell shell_1: moved to the background with no completion notice")
  })

  test("handles running background shell with settled notice without residual", () => {
    const res = outcomeTool(
      ref,
      {
        type: "tool",
        id: "shell_1",
        name: "shell",
        state: {
          status: "completed",
          metadata: { status: "running", shellID: "sh_42" },
        },
      },
      attribution,
      new Set(["sh_42"]),
    )

    expect(res.outcome.shell?.background).toBe(true)
    expect(res.residual).toBeUndefined()
  })

  test("marks excerpt incomplete when shell metadata indicates truncated", () => {
    const res = outcomeTool(
      ref,
      {
        type: "tool",
        id: "shell_trunc",
        name: "shell",
        state: {
          status: "completed",
          metadata: { status: "completed", truncated: true },
          content: [{ type: "text", text: "partial output" }],
        },
      },
      attribution,
      new Set(),
    )

    expect(res.outcome.excerpt?.complete).toBe(false)
  })
})

describe("reportSources", () => {
  const submissionRecord: SubmissionRecord = {
    ...baseSubmission,
    end: { at: 1_200, end: { kind: "completed" }, source: "event" },
  }
  const runRecord = recordOf(submissionRecord)

  test("deduplicates message references across prompt, responses, tools, and changes", () => {
    const content = {
      task,
      run,
      submission: submissionId,
      responses: [{ server, session, message: prompt }],
      tools: [
        {
          ref: { server, session, message: prompt, call: "c1" },
          name: "tool1",
          status: "succeeded" as const,
          attribution: { session, role: "run" as const, certainty: "exact" as const },
        },
        {
          ref: { server, session, message: SessionMessage.ID.make("msg_tool"), call: "c2" },
          name: "tool2",
          status: "succeeded" as const,
          attribution: { session, role: "run" as const, certainty: "exact" as const },
        },
      ],
      changes: [
        {
          step: { server, session, message: SessionMessage.ID.make("msg_step") },
          files: ["a.ts"],
          complete: true,
          attribution: "agent-step" as const,
        },
      ],
      verification: [],
      agentAssessment: [],
      outstanding: [],
      residual: { state: "none-known" as const, items: [] },
      gaps: [],
      complete: true,
      assessment: { state: "unassessed" as const },
    }

    const sources = reportSources(runRecord, submissionRecord, content)
    expect(sources).toHaveLength(3)
    expect(sources.map((s) => s.message)).toEqual([prompt, "msg_tool", "msg_step"])
  })
})

describe("constructReportContent", () => {
  const submissionRecord: SubmissionRecord = {
    ...baseSubmission,
    end: { at: 1_200, end: { kind: "completed" }, source: "event" },
    released: 1_250,
  }
  const runRecord = recordOf(submissionRecord)

  test("constructs complete report when evidence range is orderly", () => {
    const messages: NativeMessage[] = [
      {
        id: SessionMessage.ID.make("msg_idle"),
        sessionID: session,
        type: "idle",
        content: [],
        time: { created: 1_100 },
      },
      {
        id: SessionMessage.ID.make("msg_assistant_1"),
        sessionID: session,
        type: "assistant",
        content: [
          { type: "text", text: "I did the work" },
          {
            type: "tool",
            id: "t_1",
            name: "read_code",
            state: { status: "completed", content: [{ type: "text", text: "ok" }] },
          },
        ],
        snapshot: {
          files: ["src/index.ts"],
          start: "snap1",
          end: "snap2",
        },
        time: { created: 1_000 },
      },
      {
        id: prompt,
        sessionID: session,
        type: "user",
        content: [{ type: "text", text: "start task" }],
        time: { created: 950 },
      },
    ]

    const snapshot = snapshotOf({
      submission: {
        ...baseSubmission,
        end: { at: 1_200, end: { kind: "completed" }, source: "event" },
        released: 1_250,
      },
    })

    const report = constructReportContent(runRecord, submissionRecord, snapshot, messages, true)

    expect(report.complete).toBe(true)
    expect(report.task).toBe(task)
    expect(report.run).toBe(run)
    expect(report.submission).toBe(submissionId)
    expect(report.responses).toHaveLength(1)
    expect(report.tools).toHaveLength(1)
    expect(report.changes).toHaveLength(1)
    expect(report.changes[0]?.files).toEqual(["src/index.ts"])
    expect(report.agentAssessment).toHaveLength(1)
    expect(report.agentAssessment[0]?.excerpt.text).toBe("I did the work")
    expect(report.residual.state).toBe("none-known")
    expect(report.gaps).toEqual([])
  })

  test("adds gap when submission prompt is missing in history", () => {
    const messages: NativeMessage[] = [
      {
        id: SessionMessage.ID.make("msg_other"),
        sessionID: session,
        type: "assistant",
        content: [{ type: "text", text: "unrelated" }],
        time: { created: 1_000 },
      },
    ]

    const snapshot = snapshotOf()
    const report = constructReportContent(runRecord, submissionRecord, snapshot, messages, true)

    expect(report.complete).toBe(false)
    expect(report.gaps.some((gap) => gap.description.includes("prompt was not reached"))).toBe(true)
  })

  test("adds gap when native input intrudes before busy period ended", () => {
    const messages: NativeMessage[] = [
      {
        id: SessionMessage.ID.make("msg_intrusive"),
        sessionID: session,
        type: "user",
        content: [{ type: "text", text: "interrupted" }],
        time: { created: 1_000 },
      },
      {
        id: prompt,
        sessionID: session,
        type: "user",
        content: [{ type: "text", text: "first" }],
        time: { created: 950 },
      },
    ]

    const snapshot = snapshotOf()
    const report = constructReportContent(runRecord, submissionRecord, snapshot, messages, true)

    expect(report.complete).toBe(false)
    expect(report.gaps.some((gap) => gap.description.includes("Other native input arrived"))).toBe(true)
  })

  test("adds gap when no ending was observed", () => {
    const unendedSubmissionRecord: SubmissionRecord = {
      ...baseSubmission,
    }
    const unendedRecord = recordOf(unendedSubmissionRecord)
    const messages: NativeMessage[] = [
      {
        id: prompt,
        sessionID: session,
        type: "user",
        content: [{ type: "text", text: "first" }],
        time: { created: 950 },
      },
    ]

    const snapshot = snapshotOf({
      submission: unendedSubmissionRecord,
    })

    const report = constructReportContent(unendedRecord, unendedSubmissionRecord, snapshot, messages, true)

    expect(report.complete).toBe(false)
    expect(report.gaps.some((gap) => gap.description.includes("No ending was observed"))).toBe(true)
  })

  test("adds gap when observation origin is external", () => {
    const messages: NativeMessage[] = [
      {
        id: prompt,
        sessionID: session,
        type: "user",
        content: [{ type: "text", text: "first" }],
        time: { created: 950 },
      },
    ]

    const snapshot = snapshotOf({
      observation: {
        readiness: "ready",
        reconciliation: { state: "current", at: 990 },
        origin: "external",
        pendingInput: 0,
        eligibility: { state: "withheld", reason: "native-busy" },
      },
    })

    const report = constructReportContent(runRecord, submissionRecord, snapshot, messages, true)

    expect(report.complete).toBe(false)
    expect(report.gaps.some((gap) => gap.description.includes("External activity was observed"))).toBe(true)
  })

  test("records pending interactions in outstanding for current submission", () => {
    const messages: NativeMessage[] = [
      {
        id: prompt,
        sessionID: session,
        type: "user",
        content: [{ type: "text", text: "first" }],
        time: { created: 950 },
      },
    ]

    const snapshot = snapshotOf({
      interactions: [
        {
          kind: "permission",
          server,
          session,
          request: "per_req_1",
          action: "read directory",
          resources: [],
          attribution: { session, role: "run", certainty: "exact" },
          status: { state: "pending", since: 960 },
          created: 960,
          observedAt: 960,
          complete: true,
        },
      ],
    })

    const report = constructReportContent(runRecord, submissionRecord, snapshot, messages, true)

    expect(report.outstanding).toContainEqual({
      kind: "permission",
      summary: "read directory",
      interaction: { kind: "permission", server, session, request: "per_req_1" },
    })
  })

  test("records question interaction in outstanding", () => {
    const messages: NativeMessage[] = [
      {
        id: prompt,
        sessionID: session,
        type: "user",
        content: [{ type: "text", text: "first" }],
        time: { created: 950 },
      },
    ]

    const snapshot = snapshotOf({
      interactions: [
        {
          kind: "question",
          server,
          session,
          form: "frm_1",
          title: "Select environment",
          questions: [],
          attribution: { session, role: "run", certainty: "exact" },
          status: { state: "pending", since: 960 },
          created: 960,
          observedAt: 960,
          complete: true,
        },
      ],
    })

    const report = constructReportContent(runRecord, submissionRecord, snapshot, messages, true)

    expect(report.outstanding).toContainEqual({
      kind: "question",
      summary: "Select environment",
      interaction: { kind: "question", server, session, form: "frm_1" },
    })
  })

  test("records failed assistant message error in outstanding", () => {
    const messages: NativeMessage[] = [
      {
        id: SessionMessage.ID.make("msg_failed"),
        sessionID: session,
        type: "assistant",
        content: [],
        error: { message: "Internal service error" },
        time: { created: 1_000 },
      },
      {
        id: prompt,
        sessionID: session,
        type: "user",
        content: [{ type: "text", text: "first" }],
        time: { created: 950 },
      },
    ]

    const snapshot = snapshotOf()
    const report = constructReportContent(runRecord, submissionRecord, snapshot, messages, true)

    expect(report.outstanding).toContainEqual({
      kind: "failure",
      summary: "Internal service error",
    })
  })

  test("records failed tool outcome in outstanding", () => {
    const messages: NativeMessage[] = [
      {
        id: SessionMessage.ID.make("msg_tool_fail"),
        sessionID: session,
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "call_failed_tool",
            name: "compile",
            state: {
              status: "error",
              error: { type: "CompileError", message: "syntax error on line 4" },
            },
          },
        ],
        time: { created: 1_000 },
      },
      {
        id: prompt,
        sessionID: session,
        type: "user",
        content: [{ type: "text", text: "first" }],
        time: { created: 950 },
      },
    ]

    const snapshot = snapshotOf()
    const report = constructReportContent(runRecord, submissionRecord, snapshot, messages, true)

    expect(report.outstanding).toContainEqual({
      kind: "failure",
      summary: "syntax error on line 4",
      ref: { server, session, message: "msg_tool_fail", call: "call_failed_tool" },
    })
  })

  test("includes pending input residual and submission gaps", () => {
    const messages: NativeMessage[] = [
      {
        id: prompt,
        sessionID: session,
        type: "user",
        content: [{ type: "text", text: "first" }],
        time: { created: 950 },
      },
    ]

    const snapshot = snapshotOf({
      observation: {
        readiness: "ready",
        reconciliation: { state: "current", at: 990 },
        origin: "managed",
        pendingInput: 2,
        eligibility: { state: "withheld", reason: "native-busy" },
      },
      gaps: [
        {
          source: "event-stream",
          from: 920,
          until: 1_100,
          description: "event stream reconnect",
        },
      ],
    })

    const report = constructReportContent(runRecord, submissionRecord, snapshot, messages, true)

    expect(report.residual.items).toContain("Native inbox input is still pending; stopping execution did not cancel it.")
    expect(report.gaps.some((g) => g.description === "event stream reconnect")).toBe(true)
  })

  test("recognizes settled shells from synthetic notices", () => {
    const messages: NativeMessage[] = [
      {
        id: SessionMessage.ID.make("msg_notice"),
        sessionID: session,
        type: "synthetic",
        metadata: { source: "shell", shellID: "sh_bg_1", state: "completed" },
        content: [],
        time: { created: 1_050 },
      },
      {
        id: SessionMessage.ID.make("msg_shell"),
        sessionID: session,
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "call_sh",
            name: "shell",
            state: { status: "completed", metadata: { status: "running", shellID: "sh_bg_1" } },
          },
        ],
        time: { created: 1_000 },
      },
      {
        id: prompt,
        sessionID: session,
        type: "user",
        content: [{ type: "text", text: "first" }],
        time: { created: 950 },
      },
    ]

    const snapshot = snapshotOf()
    const report = constructReportContent(runRecord, submissionRecord, snapshot, messages, true)

    expect(report.tools[0]?.shell?.background).toBe(true)
    expect(report.residual.items.some((item) => item.includes("sh_bg_1"))).toBe(false)
  })

  test("truncates lists and shortens reports when items exceed REPORT_ITEMS", () => {
    const manyAssistants: NativeMessage[] = Array.from({ length: REPORT_ITEMS + 5 }, (_, i) => ({
      id: SessionMessage.ID.make(`msg_asst_${i}`),
      sessionID: session,
      type: "assistant",
      content: [{ type: "text", text: `Response ${i}` }],
      time: { created: 1_000 + i },
    }))

    const messages: NativeMessage[] = [
      ...manyAssistants.toReversed(),
      {
        id: prompt,
        sessionID: session,
        type: "user",
        content: [{ type: "text", text: "first" }],
        time: { created: 950 },
      },
    ]

    const snapshot = snapshotOf()
    const report = constructReportContent(runRecord, submissionRecord, snapshot, messages, true)

    expect(report.complete).toBe(false)
    expect(report.responses.length).toBe(REPORT_ITEMS)
    expect(report.gaps.some((g) => g.description.includes("Report lists were shortened"))).toBe(true)
  })

  test("recursively halves list count when encoded payload exceeds byte budget", () => {
    const hugeFiles = Array.from({ length: REPORT_ITEMS }, (_, i) => `path/to/very/long/nested/directory/structure/file_${"x".repeat(600)}_${i}.ts`)
    const largeAssistants: NativeMessage[] = Array.from({ length: REPORT_ITEMS }, (_, i) => ({
      id: SessionMessage.ID.make(`msg_large_${i}`),
      sessionID: session,
      type: "assistant",
      content: [{ type: "text", text: `Msg ${i}` }],
      snapshot: {
        files: hugeFiles,
        start: "s",
        end: "e",
      },
      time: { created: 1_000 + i },
    }))

    const messages: NativeMessage[] = [
      ...largeAssistants.toReversed(),
      {
        id: prompt,
        sessionID: session,
        type: "user",
        content: [{ type: "text", text: "first" }],
        time: { created: 950 },
      },
    ]

    const snapshot = snapshotOf()
    const report = constructReportContent(runRecord, submissionRecord, snapshot, messages, true)

    expect(report.changes.length).toBeLessThan(REPORT_ITEMS)
  })
})
