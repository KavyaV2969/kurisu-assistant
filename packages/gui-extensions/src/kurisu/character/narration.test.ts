import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import type { ServerEndpoints } from "../../sdk/main"
import {
  ExecutionSnapshot,
  Observation,
  Report,
  ReportId,
  RunId,
  ServerId,
  SubmissionId,
  type CharacterNarration,
  type CharacterProviderConfig,
  type GetReportReply,
  type Report as ReportType,
} from "../contract"
import type { LoadedPack } from "./pack"
import {
  FINAL_AUTOMATIC_VERSIONS,
  NARRATION_CALLS,
  createNarration,
  type NarrationInput,
} from "./narration"
import { createGenerationSlots } from "./scheduler"

const config: CharacterProviderConfig = {
  providerID: "provider",
  modelID: "model",
  pack: { id: "kurisu", version: "0.1.0" },
  revision: 0,
}

const pack: LoadedPack = {
  root: "/pack",
  manifest: {
    schemaVersion: 1,
    id: "kurisu",
    name: "Kurisu",
    version: "0.1.0",
    expressions: { neutral: "expressions/neutral.png" },
    fallbackExpression: "neutral",
    prompts: { core: "core.md", chat: "chat.md", live: "live.md", final: "final.md" },
  },
  prompts: { core: "CORE", chat: "CHAT", live: "LIVE", final: "FINAL" },
}

const reply = (text = '{"segments":[{"text":"still working","expression":"neutral"}]}') => ({
  text,
  requestId: "knr_test",
})

const commentary = (
  message: string,
  text = "I am editing the file now.",
  options: {
    readonly phase?: "partial" | "final"
    readonly ordinal?: number
    readonly origin?: Observation["origin"]
    readonly submission?: string
    readonly run?: string
    readonly session?: string
    readonly delivery?: "live" | "recovered"
  } = {},
): Observation =>
  Schema.decodeUnknownSync(Observation)({
    kind: "commentary",
    id: `kob_${message}`,
    revision: 1,
    at: 1,
    association: {
      run: options.run ?? "krn_1",
      submission: options.submission ?? "ksb_1",
      certainty: "exact",
    },
    source: { server: "sidecar", session: options.session ?? "ses_1" },
    attribution: { session: options.session ?? "ses_1", role: "run", certainty: "exact" },
    activity: "continuing",
    delivery: options.delivery ?? "live",
    origin: options.origin ?? "kurisu",
    message: `msg_${message}`,
    ordinal: options.ordinal ?? 0,
    range: { start: 0, end: text.length },
    phase: options.phase ?? "final",
    content: { text, complete: true },
  })

const failedTool = (options: { readonly run?: string; readonly submission?: string; readonly session?: string } = {}) => {
  const value = commentary("tool", "trace", options)

  if (value.kind !== "commentary") throw new Error("unreachable")

  return Schema.decodeUnknownSync(Observation)({
    ...value,
    kind: "tool",
    tool: {
      server: "sidecar",
      session: options.session ?? "ses_1",
      message: `msg_tool_${options.submission ?? "ksb_1"}`,
      call: "call_1",
    },
    name: "shell",
    phase: "failed",
    error: { type: "CommandFailed", message: "declined" },
  })
}

const base = {
  revision: 7,
  at: 1,
  task: "ktk_1",
  run: "krn_1",
  native: { server: "sidecar", session: "ses_1" },
  requested: {
    target: { backend: "opencode", server: "sidecar", environment: "local" },
    workspace: "E:\\workspace",
    agent: "build",
    model: { providerID: "provider", id: "model" },
    permissions: [],
  },
  preparation: { state: "ready", at: 1 },
  submission: {
    id: "ksb_1",
    key: "key",
    prompt: "msg_prompt",
    admission: { state: "accepted", at: 1, source: "reply" },
    delivery: { state: "delivered", at: 1, source: "event" },
  },
  execution: { state: "running", since: 1, lastObservedAt: 1 },
  connection: { state: "connected", since: 1 },
  observation: {
    readiness: "ready",
    reconciliation: { state: "current", at: 1 },
    origin: "managed",
    pendingInput: 0,
    eligibility: { state: "eligible" },
  },
  interactions: [],
  interactionTotal: 0,
  report: { state: "none" },
  gaps: [],
  assessment: { state: "unassessed" },
}

const running = (): ExecutionSnapshot => Schema.decodeUnknownSync(ExecutionSnapshot)(base)

const revised = (revision: number): ExecutionSnapshot => Schema.decodeUnknownSync(ExecutionSnapshot)({ ...base, revision })

const terminal = (): ExecutionSnapshot =>
  Schema.decodeUnknownSync(ExecutionSnapshot)({
    ...base,
    execution: { state: "ended", at: 2, lastObservedAt: 2, end: { kind: "completed" } },
  })

const interaction = (): ExecutionSnapshot =>
  Schema.decodeUnknownSync(ExecutionSnapshot)({
    ...base,
    interactions: [
      {
        kind: "permission",
        server: "sidecar",
        session: "ses_1",
        request: "perm_1",
        action: "write",
        resources: ["a.txt"],
        attribution: { session: "ses_1", role: "run", certainty: "exact" },
        status: { state: "pending", since: 2 },
        observedAt: 2,
        complete: true,
      },
    ],
    interactionTotal: 1,
  })

const otherSnapshot = (): ExecutionSnapshot =>
  Schema.decodeUnknownSync(ExecutionSnapshot)({
    ...base,
    task: "ktk_2",
    run: "krn_2",
    native: { server: "sidecar", session: "ses_2" },
    submission: {
      id: "ksb_2",
      key: "key-2",
      prompt: "msg_prompt_2",
      admission: { state: "accepted", at: 2, source: "reply" },
      delivery: { state: "delivered", at: 2, source: "event" },
    },
  })

const report = (version: number, options: { readonly run?: string; readonly submission?: string } = {}): ReportType =>
  Schema.decodeUnknownSync(Report)({
    id: `krp_${options.submission ?? "ksb_1"}`,
    version,
    at: 10 + version,
    task: "ktk_1",
    run: options.run ?? "krn_1",
    submission: options.submission ?? "ksb_1",
    revision: 1,
    responses: [],
    tools: [],
    changes: [],
    verification: [],
    agentAssessment: [],
    outstanding: [],
    residual: { state: "none-known", items: [] },
    gaps: [],
    complete: true,
    assessment: { state: "unassessed" },
  })

const announcement = (
  version: number,
  options: { readonly run?: string; readonly submission?: string; readonly session?: string } = {},
): Observation =>
  Schema.decodeUnknownSync(Observation)({
    kind: "report",
    id: `kob_report_${version}`,
    revision: version,
    at: 10 + version,
    association: {
      run: options.run ?? "krn_1",
      submission: options.submission ?? "ksb_1",
      certainty: "exact",
    },
    source: { server: "sidecar", session: options.session ?? "ses_1" },
    attribution: { session: options.session ?? "ses_1", role: "run", certainty: "exact" },
    activity: "ended",
    delivery: "live",
    origin: "kurisu",
    report: `krp_${options.submission ?? "ksb_1"}`,
    version,
    status: { state: "ready", report: `krp_${options.submission ?? "ksb_1"}`, version },
  })

const endpoints: ServerEndpoints = { get: () => undefined }

const server = ServerId.make("sidecar")

type Harness = {
  readonly owner: ReturnType<typeof createNarration>
  readonly slots: ReturnType<typeof createGenerationSlots>
  readonly snapshots: CharacterNarration[]
  readonly prompts: string[]
  readonly calls: () => number
  target(target?: { readonly run?: string; readonly submission?: string; readonly generation?: number }): void
  clock: number
  reports: Map<number, ReportType>
}

const harness = (
  options: {
    readonly answer?: (request: { readonly prompt: string; readonly requestId?: string }) => Promise<{
      text: string
      requestId: string
    }>
  } = {},
): Harness => {
  const snapshots: CharacterNarration[] = []
  const prompts: string[] = []
  const reports = new Map<number, ReportType>()
  const slots = createGenerationSlots({ limit: 2 })
  let calls = 0
  let clock = 1_000_000

  const input: NarrationInput = {
    endpoints,
    server,
    signal: new AbortController().signal,
    log: { write: () => undefined },
    config: () => config,
    pack: () => pack,
    slots,
    report: (request): GetReportReply => {
      const found = reports.get(request.version ?? 0)

      if (found) return { result: "available", report: found }

      return { result: "unavailable", reason: "version-missing" }
    },
    publish: (value) => snapshots.push(value),
    now: () => clock,
    generate: async (request) => {
      calls += 1
      prompts.push(request.prompt)

      return options.answer ? options.answer(request) : reply()
    },
  }

  const owner = createNarration(input)

  return {
    owner,
    slots,
    snapshots,
    prompts,
    reports,
    calls: () => calls,
    target: (target = {}) =>
      owner.target({
        mode: "agent",
        run: RunId.make(target.run ?? "krn_1"),
        submission: SubmissionId.make(target.submission ?? "ksb_1"),
        generation: target.generation ?? 1,
      }),
    get clock() {
      return clock
    },
    set clock(next) {
      clock = next
    },
  }
}

const flush = async () => {
  for (let index = 0; index < 12; index += 1) await Promise.resolve()
}

describe("live narration", () => {
  test("partial and routine observations generate nothing; one completed commentary generates one call", async () => {
    const host = harness()
    host.target()
    host.owner.track(running())
    host.owner.observe(commentary("m1", "partial", { phase: "partial" }))
    host.owner.observe(commentary("m2", "trace", { origin: "unknown" }))
    await flush()

    expect(host.calls()).toBe(0)

    host.owner.observe(commentary("m3"))
    await flush()
    await flush()

    expect(host.calls()).toBe(1)
    expect(host.snapshots.at(-1)).toMatchObject({
      state: "ready",
      run: "krn_1",
      submission: "ksb_1",
      source: { kind: "live", message: "msg_m3", ordinal: 0 },
    })
    expect(host.prompts[0]).toContain("LIVE")
    expect(host.prompts[0]).toContain("I am editing the file now.")
  })

  test("source identity deduplicates while identical text in another message stays distinct", async () => {
    const host = harness()
    host.target()
    host.owner.track(running())
    host.owner.observe(commentary("m1", "same text"))
    await flush()
    await flush()

    host.owner.observe(commentary("m1", "same text"))
    host.clock += 5_000
    host.owner.observe(commentary("m2", "same text"))
    await flush()
    await flush()

    expect(host.calls()).toBe(2)
    expect(host.snapshots.at(-1)).toMatchObject({ source: { message: "msg_m2" } })
  })

  test("a flood during a held request stays at one in-flight plus the newest pending candidate", async () => {
    const held = Promise.withResolvers<{ text: string; requestId: string }>()
    const host = harness({ answer: () => held.promise })
    host.target()
    host.owner.track(running())
    host.owner.observe(commentary("m1", "first"))
    await flush()

    host.owner.observe(commentary("m2", "second"))
    host.owner.observe(commentary("m3", "third"))
    host.clock += 5_000
    held.resolve(reply())
    await flush()
    await flush()
    await flush()

    expect(host.calls()).toBe(2)
    expect(host.prompts[1]).toContain("third")
    expect(host.prompts[1]).not.toContain("second")
  })

  test("terminal execution, a pending interaction and a failed tool beat a delayed answer", async () => {
    for (const change of ["terminal", "interaction", "failure"] as const) {
      const held = Promise.withResolvers<{ text: string; requestId: string }>()
      const host = harness({ answer: () => held.promise })
      host.target()
      host.owner.track(running())
      host.owner.observe(commentary("m1"))
      await flush()

      if (change === "terminal") host.owner.track(terminal())

      if (change === "interaction") host.owner.track(interaction())

      if (change === "failure") host.owner.observe(failedTool())

      held.resolve(reply())
      await flush()
      await flush()
      await flush()

      expect(host.snapshots.some((item) => item.state === "ready")).toBe(false)
      expect(host.snapshots.at(-1)).toMatchObject({ state: "invalidated" })
    }
  })

  test("routine revisions do not starve commentary; the per-submission budget is bounded and reported", async () => {
    const host = harness()
    host.target()
    host.owner.track(running())

    for (let index = 0; index < NARRATION_CALLS; index += 1) {
      host.owner.track(revised(100 + index * 3))
      host.owner.observe(commentary(`m${index}`))
      await flush()
      await flush()
      host.clock += 5_000
    }

    expect(host.calls()).toBe(NARRATION_CALLS)

    host.owner.track(revised(999))
    host.owner.observe(commentary("over-budget"))
    await flush()

    expect(host.calls()).toBe(NARRATION_CALLS)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "skipped", reason: "budget" })
  })

  test("a non-target task never generates and cannot select itself by arriving", async () => {
    const host = harness()
    host.target()
    host.owner.track(running())
    host.owner.observe(commentary("m1"))
    await flush()
    await flush()

    // Task B arrives while task A is presented: B's state is kept, but nothing is generated or selected.
    host.owner.track(otherSnapshot())
    host.owner.observe(commentary("m2", "other task", { run: "krn_2", submission: "ksb_2", session: "ses_2" }))
    await flush()
    await flush()

    expect(host.calls()).toBe(1)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "ready", run: "krn_1", submission: "ksb_1" })

    // Presenting B selects it explicitly.
    host.target({ run: "krn_2", submission: "ksb_2", generation: 2 })
    host.owner.observe(commentary("m3", "other task", { run: "krn_2", submission: "ksb_2", session: "ses_2" }))
    await flush()
    await flush()
    expect(host.calls()).toBe(2)

    // A routine snapshot from task B never resets task A's dedupe or budget when A is presented again.
    host.target({ generation: 3 })
    host.owner.observe(commentary("m1"))
    host.clock += 5_000
    await flush()
    await flush()

    expect(host.calls()).toBe(2)
    expect(host.snapshots.at(-1)).toMatchObject({ run: "krn_1", submission: "ksb_1" })
  })

  test("a failed tool from another submission never contaminates the presented task's prompt", async () => {
    const host = harness()
    host.target()
    host.owner.track(running())
    host.owner.track(otherSnapshot())
    host.owner.observe(commentary("m1"))
    await flush()
    await flush()

    const ready = host.snapshots.at(-1)
    host.owner.observe(failedTool({ run: "krn_2", submission: "ksb_2", session: "ses_2" }))
    host.clock += 5_000
    host.owner.observe(commentary("m2", "Continuing with another approach."))
    await flush()
    await flush()

    expect(host.prompts[1]).not.toContain("CommandFailed")
    expect(host.prompts[1]).not.toContain("declined")
    // The unrelated failure neither invalidated nor replaced task A's current text before its own next line.
    expect(ready).toMatchObject({ state: "ready", run: "krn_1" })
  })

  test("cancellation invalidates logically but the physical slot stays occupied until the transport settles", async () => {
    const held = Promise.withResolvers<{ text: string; requestId: string }>()
    const host = harness({ answer: () => held.promise })
    host.target()
    host.owner.track(running())
    host.owner.observe(commentary("m1"))
    await flush()

    expect(host.slots.occupied("live")).toBe(1)

    host.owner.yieldToChat()
    await flush()

    expect(host.snapshots.at(-1)).toMatchObject({ state: "invalidated", reason: "contended" })
    expect(host.slots.occupied("live")).toBe(1)
    expect(host.owner.running()).toBe(true)

    held.resolve(reply())
    await flush()
    await flush()

    expect(host.slots.occupied("live")).toBe(0)
    expect(host.owner.running()).toBe(false)
    expect(host.snapshots.some((item) => item.state === "ready")).toBe(false)
  })

  test("invalid live output is skipped without a repair request", async () => {
    const host = harness({ answer: async () => reply("not json") })
    host.target()
    host.owner.track(running())
    host.owner.observe(commentary("m1"))
    await flush()
    await flush()

    expect(host.calls()).toBe(1)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "skipped", reason: "invalid-output" })
  })

  test("a configuration change invalidates current text and a delayed answer is not published", async () => {
    let revision = 0
    const held = Promise.withResolvers<{ text: string; requestId: string }>()
    const snapshots: CharacterNarration[] = []
    const slots = createGenerationSlots({ limit: 2 })

    const owner = createNarration({
      endpoints,
      server,
      signal: new AbortController().signal,
      log: { write: () => undefined },
      slots,
      report: () => ({ result: "unavailable", reason: "version-missing" }),
      publish: (value) => snapshots.push(value),
      now: () => 1_000_000,
      pack: () => pack,
      config: () => ({ ...config, revision }),
      generate: () => held.promise,
    })

    owner.target({ mode: "agent", run: RunId.make("krn_1"), submission: SubmissionId.make("ksb_1"), generation: 1 })
    owner.track(running())
    owner.observe(commentary("m1"))
    await flush()
    revision = 1
    owner.configurationChanged()
    held.resolve(reply())
    await flush()
    await flush()

    expect(snapshots.at(-1)).toMatchObject({ state: "invalidated", reason: "configuration-changed" })
    expect(snapshots.some((item) => item.state === "ready")).toBe(false)
  })

  test("an obsolete continuation publishes nothing after a replacement or disposal", async () => {
    const held = Promise.withResolvers<{ text: string; requestId: string }>()

    let calls = 0

    const host = harness({
      answer: () => {
        calls += 1

        return calls === 1
          ? held.promise
          : Promise.resolve(reply('{"segments":[{"text":"second task","expression":"neutral"}]}'))
      },
    })

    host.target()
    host.owner.track(running())
    host.owner.observe(commentary("m1"))
    await flush()

    // A new submission supersedes the first; its target becomes current and produces its own answer.
    host.owner.track(otherSnapshot())
    host.target({ run: "krn_2", submission: "ksb_2", generation: 2 })
    host.owner.observe(commentary("m2", "second task", { run: "krn_2", submission: "ksb_2", session: "ses_2" }))
    await flush()
    await flush()
    expect(host.snapshots.at(-1)).toMatchObject({ state: "ready", run: "krn_2", submission: "ksb_2" })

    const before = host.snapshots.length
    held.resolve(reply())
    await flush()
    await flush()
    expect(host.snapshots.length).toBe(before)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "ready", run: "krn_2" })

    // Disposal after an answer similarly publishes nothing.
    const late = Promise.withResolvers<{ text: string; requestId: string }>()
    const disposed = harness({ answer: () => late.promise })
    disposed.target()
    disposed.owner.track(running())
    disposed.owner.observe(commentary("m3"))
    await flush()
    const count = disposed.snapshots.length
    disposed.owner.dispose()
    late.resolve(reply())
    await flush()
    await flush()
    expect(disposed.snapshots.length).toBe(count)
  })
})

describe("final narration", () => {
  test("one report announcement explains that exact version once, even when repeated", async () => {
    const host = harness()
    host.reports.set(1, report(1))
    host.target()
    host.owner.track(terminal())
    host.owner.observe(announcement(1))
    host.owner.observe(announcement(1))
    await flush()
    await flush()

    expect(host.calls()).toBe(1)
    expect(host.prompts[0]).toContain("FINAL")
    expect(host.prompts[0]).toContain('"version":1')
    expect(host.prompts[0]).toContain("krp_ksb_1")
    expect(host.snapshots.at(-1)).toMatchObject({
      state: "ready",
      source: { kind: "final", report: "krp_ksb_1", version: 1 },
    })
  })

  test("a newer report version supersedes an in-flight one; only the newest becomes current", async () => {
    const held = Promise.withResolvers<{ text: string; requestId: string }>()
    const host = harness({ answer: async (request) => (request.requestId?.endsWith("/1") ? held.promise : reply("{\"segments\":[{\"text\":\"version two\",\"expression\":\"neutral\"}]}")) })
    host.reports.set(1, report(1))
    host.reports.set(2, report(2))
    host.target()
    host.owner.track(terminal())
    host.owner.observe(announcement(1))
    await flush()

    host.owner.observe(announcement(2))
    await flush()
    held.resolve(reply("{\"segments\":[{\"text\":\"version one\",\"expression\":\"neutral\"}]}"))
    await flush()
    await flush()
    await flush()

    expect(host.calls()).toBe(2)
    expect(host.snapshots.some((item) => item.state === "ready" && item.source?.kind === "final" && item.source.version === 1)).toBe(false)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "ready", source: { kind: "final", version: 2 } })
    expect(host.snapshots.at(-1)?.dialogue?.segments[0]?.text).toBe("version two")
  })

  test("an out-of-order older report announcement cannot replace the newer current version", async () => {
    const host = harness()
    host.reports.set(1, report(1))
    host.reports.set(2, report(2))
    host.target()
    host.owner.track(terminal())
    host.owner.observe(announcement(2))
    await flush()
    await flush()
    expect(host.snapshots.at(-1)).toMatchObject({ state: "ready", source: { kind: "final", version: 2 } })

    host.owner.observe(announcement(1))
    await flush()
    await flush()

    expect(host.calls()).toBe(1)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "ready", source: { kind: "final", version: 2 } })
  })

  test("automatic final versions are bounded; a later version exposes exhaustion", async () => {
    const host = harness()

    for (let version = 1; version <= FINAL_AUTOMATIC_VERSIONS + 1; version += 1) host.reports.set(version, report(version))

    host.target()
    host.owner.track(terminal())

    for (let version = 1; version <= FINAL_AUTOMATIC_VERSIONS; version += 1) {
      host.owner.observe(announcement(version))
      await flush()
      await flush()
      expect(host.snapshots.at(-1)).toMatchObject({ state: "ready", source: { kind: "final", version } })
    }

    host.owner.observe(announcement(FINAL_AUTOMATIC_VERSIONS + 1))
    await flush()

    expect(host.calls()).toBe(FINAL_AUTOMATIC_VERSIONS)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "skipped", reason: "budget" })
  })

  test("a missing exact version is an explicit skip, never a silent fallback to the latest", async () => {
    const host = harness()
    host.reports.set(2, report(2))
    host.target()
    host.owner.track(terminal())
    host.owner.observe(announcement(1))
    await flush()

    expect(host.calls()).toBe(0)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "skipped", reason: "source-unavailable" })
  })

  test("invalid final output gets exactly one repair, and the malformed body is never echoed", async () => {
    let calls = 0

    const host = harness({
      answer: async () => {
        calls += 1

        return calls === 1 ? reply('{"segments":[{"text":"","expression":"neutral"}]}') : reply()
      },
    })

    host.reports.set(1, report(1))
    host.target()
    host.owner.track(terminal())
    host.owner.observe(announcement(1))
    await flush()
    await flush()
    await flush()

    expect(host.calls()).toBe(2)
    expect(host.prompts[1]).toContain("did not satisfy")
    expect(host.prompts[1]).not.toContain('"segments":[{"text":""')
    expect(host.snapshots.at(-1)).toMatchObject({ state: "ready", source: { kind: "final", version: 1 } })
  })

  test("an explicit request is idempotent while pending and replays once ready", async () => {
    const held = Promise.withResolvers<{ text: string; requestId: string }>()
    const host = harness({ answer: () => held.promise })
    host.reports.set(1, report(1))
    host.target()
    host.owner.track(terminal())
    host.owner.observe(announcement(1))
    await flush()

    // The automatic attempt already owns version 1; a deliberate retry is the same version's new bounded attempt.
    const request = {
      run: RunId.make("krn_1"),
      submission: SubmissionId.make("ksb_1"),
      report: ReportId.make("krp_ksb_1"),
      version: 1,
      requestKey: "explicit-1",
    }

    expect(host.owner.request(request)).toBe("started")
    expect(host.owner.request(request)).toBe("pending")
    held.resolve(reply())
    await flush()
    await flush()

    expect(host.snapshots.at(-1)).toMatchObject({ state: "ready", source: { kind: "final", version: 1 } })
  })
})
