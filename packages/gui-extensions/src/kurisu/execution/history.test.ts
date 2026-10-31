import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { OpenCode } from "@opencode/client/promise"
import { SessionID } from "@opencode/schema/session-id"
import { SessionMessage } from "@opencode/schema/session-message"
import {
  ExecutionLimits,
  Observation,
  RunConfiguration,
  RunId,
  SubmissionId,
  SubmissionKey,
  TaskId,
  type Execution,
} from "../contract"
import { NativeMessage, type NativeConnection } from "../native"
import {
  bounded,
  contentText,
  continuation,
  excerpt,
  idleEnd,
  isActivity,
  isTurn,
  lastOf,
  messageOwners,
  nativeError,
  phaseOf,
  readHistory,
  shorten,
  toolSummary,
} from "./history"
import type { RunRecord } from "./references"

const decodeMessage = (raw: unknown): NativeMessage => Schema.decodeUnknownSync(NativeMessage)(raw)

const wireUser = (id: string, text = "prompt") => ({
  id,
  type: "user" as const,
  time: { created: 1_700_000_000_000 },
  text,
})

const wireAssistant = (id: string, text = "reply") => ({
  id,
  type: "assistant" as const,
  time: { created: 1_700_000_000_000 },
  agent: "build",
  model: { providerID: "kurisu-mock", id: "scripted" },
  content: [{ type: "text" as const, text }],
})

const userMessage = (id: string, text = "prompt") => decodeMessage(wireUser(id, text))

const assistantMessage = (id: string, text = "reply") => decodeMessage(wireAssistant(id, text))

const idleMessage = (
  id: string,
  outcome: "succeeded" | "failed" | "interrupted",
  error?: { type: string; message: string },
) => {
  const decoded = decodeMessage({
    id,
    type: "idle",
    time: { created: 1_700_000_000_000 },
    outcome,
    ...(error ? { error } : {}),
  })

  if (decoded.type !== "idle") throw new Error("Expected idle message")

  return decoded
}

const mockConnection = (handler: () => Promise<Response>): NativeConnection => ({
  local: true,
  fingerprint: "fp",
  client: OpenCode.make({
    baseUrl: "http://127.0.0.1:1",
    fetch: () => handler(),
  }),
})

const makeRunRecord = (submissions: RunRecord["submissions"] = []): RunRecord => ({
  run: RunId.make("krn_1"),
  task: TaskId.make("ktk_1"),
  session: SessionID.make("ses_01H00000000000000000000001"),
  created: 1_700_000_000_000,
  configuration: Schema.decodeUnknownSync(RunConfiguration)({
    target: { backend: "opencode", server: "sidecar", environment: "local" },
    workspace: "C:\\work\\game",
    agent: "build",
    model: { providerID: "kurisu-mock", id: "scripted" },
    permissions: [],
  }),
  preparation: { state: "ready", at: 1_700_000_000_000 },
  reserved: 0,
  gaps: [],
  submissions,
  interruptions: [],
  reports: [],
})

describe("bounded and excerpt helpers", () => {
  test("bounded slices text at max and falls back when empty", () => {
    expect(bounded("hello", 10, "fallback")).toBe("hello")
    expect(bounded("hello", 5, "fallback")).toBe("hello")
    expect(bounded("hello!", 5, "fallback")).toBe("hello")
    expect(bounded("", 5, "fallback")).toBe("fallback")
    expect(bounded("hello", 0, "fallback")).toBe("fallback")
  })

  test("excerpt marks complete only when text length matches total within max", () => {
    expect(excerpt("abc", 3, 5)).toEqual({ text: "abc", complete: true })
    expect(excerpt("abcde", 5, 5)).toEqual({ text: "abcde", complete: true })
    expect(excerpt("abcdef", 6, 5)).toEqual({ text: "abcde", complete: false, total: 6 })
    expect(excerpt("abc", 6, 5)).toEqual({ text: "abc", complete: false, total: 6 })
  })
})

describe("execution state projection helpers", () => {
  test("continuation maps execution lifecycle states to activity phases", () => {
    expect(continuation({ state: "running", since: 1, lastObservedAt: 1 })).toBe("continuing")
    expect(continuation({ state: "starting", since: 1, lastObservedAt: 1 })).toBe("continuing")
    expect(continuation({ state: "suspended", since: 1, lastObservedAt: 1, reason: "interaction-pending" })).toBe(
      "suspended",
    )
    expect(continuation({ state: "ended", at: 1, lastObservedAt: 1, end: { kind: "completed" } })).toBe("ended")
    expect(continuation({ state: "not-started", lastObservedAt: 1 })).toBe("unknown")
    expect(continuation({ state: "unknown", since: 1, reason: "disconnected" })).toBe("unknown")
  })

  test("lastOf preserves prior observation when state is unknown and captures current state otherwise", () => {
    const unknownExec: Execution = {
      state: "unknown",
      since: 10,
      reason: "disconnected",
      lastObserved: "running",
      lastObservedAt: 5,
    }
    expect(lastOf(unknownExec)).toEqual({ lastObserved: "running", lastObservedAt: 5 })

    const runningExec: Execution = { state: "running", since: 10, lastObservedAt: 12 }
    expect(lastOf(runningExec)).toEqual({ lastObserved: "running", lastObservedAt: 12 })
  })

  test("nativeError bounds error type and message", () => {
    expect(nativeError({ type: "", message: "bad" })).toEqual({ type: "error", message: "bad" })
    expect(
      nativeError({
        type: "t".repeat(ExecutionLimits.label + 10),
        message: "m".repeat(ExecutionLimits.excerpt + 10),
      }),
    ).toEqual({
      type: "t".repeat(ExecutionLimits.label),
      message: "m".repeat(ExecutionLimits.excerpt),
    })
  })

  test("toolSummary extracts bounded command or path for recognised tools only", () => {
    expect(toolSummary("webfetch", { command: "ls", path: "/a" })).toBeUndefined()
    expect(toolSummary("shell", { command: "bun test" })).toEqual({ text: "bun test", complete: true })
    expect(toolSummary("shell", { command: "" })).toBeUndefined()
    expect(toolSummary("shell", {})).toBeUndefined()

    for (const tool of ["read", "write", "edit", "glob", "grep"]) {
      expect(toolSummary(tool, { path: "src/index.ts" })).toEqual({ text: "src/index.ts", complete: true })
      expect(toolSummary(tool, { path: "" })).toBeUndefined()
    }
  })

  test("contentText joins non-empty text blocks with newlines", () => {
    expect(
      contentText([
        { type: "text", text: "line 1" },
        { type: "image", text: "ignored" },
        { type: "text", text: "" },
        { type: "text" },
        { type: "text", text: "line 2" },
      ]),
    ).toBe("line 1\nline 2")
  })

  test("phaseOf maps native tool statuses to observation tool phases", () => {
    expect(phaseOf("completed")).toBe("succeeded")
    expect(phaseOf("error")).toBe("failed")
    expect(phaseOf("running")).toBe("progress")
    expect(phaseOf("streaming")).toBe("called")
  })

  test("shorten truncates observation content exceeding limit and leaves others unchanged", () => {
    const connectionObs = Schema.decodeUnknownSync(Observation)({
      kind: "connection",
      id: "kob_conn",
      revision: 1,
      at: 1,
      association: { run: "krn_1", certainty: "exact" },
      source: { server: "sidecar", session: "ses_1" },
      attribution: { session: "ses_1", role: "run", certainty: "exact" },
      activity: "continuing",
      delivery: "live",
      origin: "kurisu",
      change: "connected",
    })
    expect(shorten(connectionObs, 5)).toEqual(connectionObs)

    const commentaryObs = Schema.decodeUnknownSync(Observation)({
      kind: "commentary",
      id: "kob_comm",
      revision: 1,
      at: 1,
      association: { run: "krn_1", certainty: "exact" },
      source: { server: "sidecar", session: "ses_1" },
      attribution: { session: "ses_1", role: "run", certainty: "exact" },
      activity: "continuing",
      delivery: "live",
      origin: "kurisu",
      message: "msg_1",
      ordinal: 0,
      range: { start: 0, end: 10 },
      phase: "final",
      content: { text: "0123456789", complete: true },
    })

    expect(shorten(commentaryObs, 10)).toEqual(commentaryObs)

    const shortened = shorten(commentaryObs, 4)
    expect(shortened.kind === "commentary" && shortened.content).toEqual({
      text: "0123",
      complete: false,
      total: 10,
    })

    const alreadyPartial = shorten(shortened, 2)
    expect(alreadyPartial.kind === "commentary" && alreadyPartial.content).toEqual({
      text: "01",
      complete: false,
      total: 10,
    })
  })

  test("idleEnd maps idle outcomes to EndReason variants", () => {
    expect(idleEnd(idleMessage("msg_01H00000000000000000000001", "succeeded"))).toEqual({ kind: "completed" })
    expect(
      idleEnd(idleMessage("msg_01H00000000000000000000002", "failed", { type: "Crash", message: "boom" })),
    ).toEqual({
      kind: "error",
      error: { type: "Crash", message: "boom" },
    })
    expect(idleEnd(idleMessage("msg_01H00000000000000000000003", "failed"))).toEqual({
      kind: "error",
      error: { type: "error", message: "" },
    })
    expect(idleEnd(idleMessage("msg_01H00000000000000000000004", "interrupted"))).toEqual({
      kind: "interrupted",
      by: "unknown",
    })
  })

  test("isTurn and isActivity classify message types", () => {
    const u = userMessage("msg_01H00000000000000000000001")
    const a = assistantMessage("msg_01H00000000000000000000002")
    const i = idleMessage("msg_01H00000000000000000000003", "succeeded")

    expect(isTurn(u)).toBe(true)
    expect(isTurn(a)).toBe(false)
    expect(isTurn(i)).toBe(false)

    expect(isActivity(u)).toBe(true)
    expect(isActivity(a)).toBe(true)
    expect(isActivity(i)).toBe(true)
  })
})

describe("messageOwners and readHistory", () => {
  test("messageOwners attributes assistant messages to preceding user turn in chronological order", () => {
    const prompt1 = SessionMessage.ID.make("msg_01H00000000000000000000001")
    const reply1 = SessionMessage.ID.make("msg_01H00000000000000000000002")
    const extPrompt = SessionMessage.ID.make("msg_01H00000000000000000000003")
    const extReply = SessionMessage.ID.make("msg_01H00000000000000000000004")
    const orphanReply = SessionMessage.ID.make("msg_01H00000000000000000000000")

    const subId = SubmissionId.make("ksb_1")
    const record = makeRunRecord([
      {
        id: subId,
        key: SubmissionKey.make("key_1"),
        prompt: prompt1,
        fingerprint: { version: 1, sha256: "a".repeat(64) },
        created: 1,
        attempted: 1,
        admission: { state: "admitted", at: 1 },
        delivery: { state: "delivered", at: 1, source: "live" },
      },
    ])

    const messagesDesc = [
      assistantMessage(extReply),
      userMessage(extPrompt),
      assistantMessage(reply1),
      userMessage(prompt1),
      assistantMessage(orphanReply),
    ]

    const owners = messageOwners(record, messagesDesc)

    expect(owners.get(orphanReply)).toBeUndefined()
    expect(owners.get(prompt1)).toBe(subId)
    expect(owners.get(reply1)).toBe(subId)
    expect(owners.get(extPrompt)).toBe("external")
    expect(owners.get(extReply)).toBe("external")
  })

  test("readHistory pages backwards until through message and its user turn are found", async () => {
    const idUser = SessionMessage.ID.make("msg_01H00000000000000000000001")
    const idTarget = SessionMessage.ID.make("msg_01H00000000000000000000002")
    const idNewest = SessionMessage.ID.make("msg_01H00000000000000000000003")

    const pages = [
      { data: [wireAssistant(idNewest), wireAssistant(idTarget)], cursor: { next: "page2" } },
      { data: [wireUser(idUser)], cursor: { next: null } },
    ]
    let calls = 0

    const connection = mockConnection(async () => Response.json(pages[calls++] ?? { data: [], cursor: { next: null } }))

    const result = await readHistory({
      connection,
      session: SessionID.make("ses_01H00000000000000000000001"),
      signal: new AbortController().signal,
      through: idTarget,
    })

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.complete).toBe(true)
      expect(result.value.messages.map((m) => m.id)).toEqual([idNewest, idTarget, idUser])
    }
  })

  test("readHistory returns incomplete when history ends before finding a turn", async () => {
    const idTarget = SessionMessage.ID.make("msg_01H00000000000000000000002")

    const connection = mockConnection(async () =>
      Response.json({ data: [wireAssistant(idTarget)], cursor: { next: null } }),
    )

    const result = await readHistory({
      connection,
      session: SessionID.make("ses_01H00000000000000000000001"),
      signal: new AbortController().signal,
      through: idTarget,
    })

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.complete).toBe(false)
      expect(result.value.messages.map((m) => m.id)).toEqual([idTarget])
    }
  })

  test("readHistory propagates failure when client call fails", async () => {
    const connection = mockConnection(async () => new Response("error", { status: 503 }))

    const result = await readHistory({
      connection,
      session: SessionID.make("ses_01H00000000000000000000001"),
      signal: new AbortController().signal,
      through: SessionMessage.ID.make("msg_01H00000000000000000000002"),
    })

    expect(result.ok).toBe(false)
  })
})
