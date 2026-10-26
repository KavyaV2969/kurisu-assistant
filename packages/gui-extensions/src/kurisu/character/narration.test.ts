import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from "bun:test"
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
  defaultCharacterSettings,
  type CharacterNarration,
  type CharacterProviderConfig,
  type CharacterSettings,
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
import { createCharacterUsage } from "./usage"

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

/** One loopback generate route reply carrying a JSON character body. */
const body = (text: string) =>
  new Response(JSON.stringify({ data: { text } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })

const reply = (text = '{"segments":[{"text":"still working","expression":"neutral"}]}') => body(text)

/** Answers only once the test opens the gate, with a fresh response per request. */
const gated = (gate: Promise<void>, text?: string) => async () => {
  await gate

  return reply(text)
}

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

// Main-process code runs on the runtime's own fetch, Response and AbortSignal, as Electron's main process does.
beforeAll(() => GlobalRegistrator.unregister())

const servers: Array<ReturnType<typeof Bun.serve>> = []

// A loopback target that completes a request, so the event loop runs network work without relying on a timer.
const ticker = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") })

afterAll(() => {
  ticker.stop(true)
  GlobalRegistrator.register()
})

afterEach(() => {
  servers.splice(0).forEach((server) => server.stop(true))
  jest.useRealTimers()
})

const server = ServerId.make("sidecar")

type GeneratedBody = { readonly prompt: string }

/** A loopback OpenCode service exposing only the generate route, recording what the client actually sent. */
const standFor = (answer: (body: GeneratedBody, call: number) => Response | Promise<Response>) => {
  const requests: GeneratedBody[] = []

  const stand = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (incoming) => {
      if (new URL(incoming.url).pathname !== "/api/experimental/generate")
        return new Response("not found", { status: 404 })

      // SAFETY: the loopback test server receives the client's own request body, whose shape this test controls.
      const request = (await incoming.json()) as GeneratedBody
      requests.push(request)

      return answer(request, requests.length)
    },
  })

  servers.push(stand)

  return {
    url: stand.url.origin,
    prompts: () => requests.map((request) => request.prompt),
    calls: () => requests.length,
  }
}

const endpointsFor = (url: string): ServerEndpoints => ({
  get: (id) =>
    id === "sidecar" ? { id, url, headers: { authorization: "Bearer test" }, local: true } : undefined,
})

type Harness = {
  readonly owner: ReturnType<typeof createNarration>
  readonly slots: ReturnType<typeof createGenerationSlots>
  readonly snapshots: CharacterNarration[]
  readonly prompts: readonly string[]
  readonly calls: () => number
  target(target?: { readonly run?: string; readonly submission?: string; readonly generation?: number }): void
  reports: Map<number, ReportType>
  /** Replaces the narration switches and tells the narrator, as main's `setCharacterSettings` does. */
  configure(next: CharacterSettings): void
}

const harness = (
  options: {
    readonly answer?: (request: GeneratedBody, call: number) => Response | Promise<Response>
  } = {},
): Harness => {
  const snapshots: CharacterNarration[] = []
  const reports = new Map<number, ReportType>()
  const slots = createGenerationSlots({ limit: 2 })
  const stand = standFor(options.answer ?? (() => reply()))
  let settings: CharacterSettings = defaultCharacterSettings

  const input: NarrationInput = {
    endpoints: endpointsFor(stand.url),
    server,
    signal: new AbortController().signal,
    log: { write: () => undefined },
    config: () => config,
    pack: () => pack,
    slots,
    settings: () => settings,
    usage: createCharacterUsage({ limit: () => settings.hourlyRequestLimit }),
    report: (request): GetReportReply => {
      const found = reports.get(request.version ?? 0)

      if (found) return { result: "available", report: found }

      return { result: "unavailable", reason: "version-missing" }
    },
    publish: (value) => snapshots.push(value),
  }

  const owner = createNarration(input)

  return {
    owner,
    slots,
    snapshots,
    get prompts() {
      return stand.prompts()
    },
    reports,
    calls: stand.calls,
    target: (target = {}) =>
      owner.target({
        mode: "agent",
        run: RunId.make(target.run ?? "krn_1"),
        submission: SubmissionId.make(target.submission ?? "ksb_1"),
        generation: target.generation ?? 1,
      }),
    configure: (next) => {
      settings = next
      owner.settingsChanged()
    },
  }
}

const flush = async () => {
  for (let index = 0; index < 6; index += 1) {
    await Promise.resolve()
    await fetch(`http://127.0.0.1:${ticker.port}/`)
  }
}

/** Moves fake time and runs the narrator's timer callbacks; only used by tests that opt into fake timers. */
const advance = async (ms = 5_000) => {
  jest.setSystemTime(Date.now() + ms)
  jest.advanceTimersByTime(ms)
  await flush()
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

  test("switching live narration off stops a held request and queues nothing new", async () => {
    const held = Promise.withResolvers<void>()
    const host = harness({ answer: gated(held.promise) })
    host.target()
    host.owner.track(running())
    host.owner.observe(commentary("m1"))
    await flush()

    expect(host.calls()).toBe(1)

    host.configure({ ...defaultCharacterSettings, liveNarration: false })
    held.resolve()
    await flush()
    await flush()

    expect(host.snapshots.at(-1)).toMatchObject({ state: "invalidated", reason: "disabled" })

    host.owner.observe(commentary("m2"))
    await flush()
    await flush()

    expect(host.calls()).toBe(1)
    expect(host.snapshots.some((value) => value.state === "ready")).toBe(false)
  })

  test("source identity deduplicates while identical text in another message stays distinct", async () => {
    jest.useFakeTimers({ now: 1_000_000 })
    const host = harness()
    host.target()
    host.owner.track(running())
    host.owner.observe(commentary("m1", "same text"))
    await flush()
    await flush()

    host.owner.observe(commentary("m1", "same text"))
    await advance()
    host.owner.observe(commentary("m2", "same text"))
    await flush()
    await flush()

    expect(host.calls()).toBe(2)
    expect(host.snapshots.at(-1)).toMatchObject({ source: { message: "msg_m2" } })
  })

  test("queued sections translate separately in order and include earlier dialogue as context", async () => {
    jest.useFakeTimers({ now: 1_000_000 })
    const held = Promise.withResolvers<void>()
    const host = harness({ answer: gated(held.promise) })
    host.target()
    host.owner.track(running())
    host.owner.observe(commentary("m1", "first"))
    await flush()

    host.owner.observe(commentary("m2", "second"))
    host.owner.observe(commentary("m3", "third"))
    held.resolve()
    await flush()
    await flush()
    await advance()
    await flush()
    await flush()

    expect(host.calls()).toBe(3)
    expect(host.prompts[1]).toContain("second")
    expect(host.prompts[1]).not.toContain("third")
    expect(host.prompts[1]).not.toContain(`"text":"first"`)
    expect(host.prompts[2]).toContain("third")
    expect(host.prompts[2]).toContain('"previousNarration":["still working","still working"]')
  })

  test("interruption, a pending interaction and a failed tool beat a delayed answer", async () => {
    for (const change of ["interruption", "interaction", "failure"] as const) {
      const held = Promise.withResolvers<void>()
      const host = harness({ answer: gated(held.promise) })
      host.target()
      host.owner.track(running())
      host.owner.observe(commentary("m1"))
      await flush()

      if (change === "interruption") host.owner.track(Schema.decodeUnknownSync(ExecutionSnapshot)({
        ...base,
        execution: { state: "ended", at: 2, lastObservedAt: 2, end: { kind: "interrupted", by: "user" } },
      }))

      if (change === "interaction") host.owner.track(interaction())

      if (change === "failure") host.owner.observe(failedTool())

      held.resolve()
      await flush()
      await flush()
      await flush()

      expect(host.snapshots.some((item) => item.state === "ready")).toBe(false)
      expect(host.snapshots.at(-1)).toMatchObject({ state: "invalidated" })
    }
  })

  test("routine revisions do not starve commentary; the per-submission budget is bounded and reported", async () => {
    jest.useFakeTimers({ now: 1_000_000 })
    const host = harness()
    host.target()
    host.owner.track(running())

    for (let index = 0; index < NARRATION_CALLS; index += 1) {
      host.owner.track(revised(100 + index * 3))
      host.owner.observe(commentary(`m${index}`))
      await flush()
      await flush()
      await advance()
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
    await flush()
    await flush()

    expect(host.calls()).toBe(2)
    expect(host.snapshots.at(-1)).toMatchObject({ run: "krn_1", submission: "ksb_1" })
  })

  test("a failed tool from another submission never contaminates the presented task's prompt", async () => {
    jest.useFakeTimers({ now: 1_000_000 })
    const host = harness()
    host.target()
    host.owner.track(running())
    host.owner.track(otherSnapshot())
    host.owner.observe(commentary("m1"))
    await flush()
    await flush()

    const ready = host.snapshots.at(-1)
    host.owner.observe(failedTool({ run: "krn_2", submission: "ksb_2", session: "ses_2" }))
    await advance()
    host.owner.observe(commentary("m2", "Continuing with another approach."))
    await flush()
    await flush()

    expect(host.prompts[1]).not.toContain("CommandFailed")
    expect(host.prompts[1]).not.toContain("declined")
    // The unrelated failure neither invalidated nor replaced task A's current text before its own next line.
    expect(ready).toMatchObject({ state: "ready", run: "krn_1" })
  })

  test("cancellation invalidates logically and the slot is released only when the transport settles", async () => {
    const held = Promise.withResolvers<void>()
    const host = harness({ answer: gated(held.promise) })
    host.target()
    host.owner.track(running())
    host.owner.observe(commentary("m1"))
    await flush()

    expect(host.slots.occupied("live")).toBe(1)

    host.owner.yieldToChat()

    // Cancellation is intent only: the physical slot and the running flag wait for the transport finalizer.
    expect(host.snapshots.at(-1)).toMatchObject({ state: "invalidated", reason: "contended" })
    expect(host.slots.occupied("live")).toBe(1)
    expect(host.owner.running()).toBe(true)

    held.resolve()
    await flush()
    await flush()

    expect(host.slots.occupied("live")).toBe(0)
    expect(host.owner.running()).toBe(false)
    expect(host.snapshots.some((item) => item.state === "ready")).toBe(false)
  })

  test("the next section starts immediately and the previous line remains visible while it translates", async () => {
    jest.useFakeTimers({ now: 1_000_000 })
    const held = Promise.withResolvers<void>()

    const host = harness({
      answer: async (_, call) => {
        if (call === 2) await held.promise

        return reply()
      },
    })

    host.target()
    host.owner.track(running())
    host.owner.observe(commentary("m1", "first"))
    await flush()
    await flush()

    expect(host.calls()).toBe(1)

    host.owner.observe(commentary("m2", "second"))
    await flush()
    expect(host.calls()).toBe(2)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "ready", source: { message: "msg_m1" } })
    expect(host.prompts[1]).toContain("second")

    held.resolve()
    await flush()
    await flush()

    expect(host.snapshots.at(-1)).toMatchObject({ state: "ready", source: { message: "msg_m2" } })
  })

  test("streamed paragraphs translate before the block ends, then drain before the closing report", async () => {
    const held = Promise.withResolvers<void>()
    const host = harness({ answer: gated(held.promise) })
    host.reports.set(1, report(1))
    host.target()
    host.owner.track(running())
    host.owner.observe(commentary("stream", "First result.\n\nStill checking", { phase: "partial" }))
    await flush()

    expect(host.calls()).toBe(1)
    expect(host.prompts[0]).toContain("First result.")
    expect(host.prompts[0]).not.toContain("Still checking")

    host.owner.observe(commentary("stream", "First result.\n\nSecond result."))
    host.owner.track(terminal())
    host.owner.observe(announcement(1))
    await flush()

    expect(host.calls()).toBe(1)

    held.resolve()
    await flush()
    await flush()
    await flush()
    await flush()

    expect(host.calls()).toBe(3)
    expect(host.snapshots.filter((value) => value.state === "ready").map((value) => value.source?.kind))
      .toEqual(["live", "live", "final"])
    expect(host.prompts[1]).toContain("Second result.")
    expect(host.prompts[1]).not.toContain("First result.")
    expect(host.prompts[1]).toContain("Execution has ended.")
    expect(host.prompts[2]).toContain("FINAL")
    expect(host.prompts[2]).toContain('"previousNarration":["still working","still working"]')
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
    const held = Promise.withResolvers<void>()
    const stand = standFor(gated(held.promise))
    const snapshots: CharacterNarration[] = []
    const slots = createGenerationSlots({ limit: 2 })

    const owner = createNarration({
      endpoints: endpointsFor(stand.url),
      server,
      signal: new AbortController().signal,
      log: { write: () => undefined },
      slots,
      settings: () => defaultCharacterSettings,
      usage: createCharacterUsage({ limit: () => 0 }),
      report: () => ({ result: "unavailable", reason: "version-missing" }),
      publish: (value) => snapshots.push(value),
      pack: () => pack,
      config: () => ({ ...config, revision }),
    })

    owner.target({ mode: "agent", run: RunId.make("krn_1"), submission: SubmissionId.make("ksb_1"), generation: 1 })
    owner.track(running())
    owner.observe(commentary("m1"))
    await flush()
    revision = 1
    owner.configurationChanged()
    held.resolve()
    await flush()
    await flush()

    expect(snapshots.at(-1)).toMatchObject({ state: "invalidated", reason: "configuration-changed" })
    expect(snapshots.some((item) => item.state === "ready")).toBe(false)
  })

  test("an obsolete continuation publishes nothing after a replacement or disposal", async () => {
    const held = Promise.withResolvers<void>()

    let calls = 0

    const host = harness({
      answer: async () => {
        calls += 1

        if (calls === 1) {
          await held.promise

          return reply()
        }

        return reply('{"segments":[{"text":"second task","expression":"neutral"}]}')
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
    held.resolve()
    await flush()
    await flush()
    expect(host.snapshots.length).toBe(before)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "ready", run: "krn_2" })

    // Disposal after an answer similarly publishes nothing.
    const late = Promise.withResolvers<void>()
    const disposed = harness({ answer: gated(late.promise) })
    disposed.target()
    disposed.owner.track(running())
    disposed.owner.observe(commentary("m3"))
    await flush()
    const count = disposed.snapshots.length
    disposed.owner.dispose()
    late.resolve()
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
    const held = Promise.withResolvers<void>()

    const host = harness({
      answer: async (request) => {
        if (request.prompt.includes('"version":1')) {
          await held.promise

          return reply('{"segments":[{"text":"version one","expression":"neutral"}]}')
        }

        return reply('{"segments":[{"text":"version two","expression":"neutral"}]}')
      },
    })

    host.reports.set(1, report(1))
    host.reports.set(2, report(2))
    host.target()
    host.owner.track(terminal())
    host.owner.observe(announcement(1))
    await flush()

    host.owner.observe(announcement(2))
    await flush()
    held.resolve()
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
    const held = Promise.withResolvers<void>()
    const host = harness({ answer: gated(held.promise) })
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
    held.resolve()
    await flush()
    await flush()

    expect(host.snapshots.at(-1)).toMatchObject({ state: "ready", source: { kind: "final", version: 1 } })
  })

  test("switching final narration off skips automatic attempts while a deliberate request still runs", async () => {
    const host = harness()
    host.reports.set(1, report(1))
    host.configure({ ...defaultCharacterSettings, finalNarration: false })
    host.target()
    host.owner.track(terminal())
    host.owner.observe(announcement(1))
    await flush()
    await flush()

    expect(host.calls()).toBe(0)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "skipped", reason: "disabled" })

    const request = {
      run: RunId.make("krn_1"),
      submission: SubmissionId.make("ksb_1"),
      report: ReportId.make("krp_ksb_1"),
      version: 1,
      requestKey: "explicit-off",
    }

    expect(host.owner.request(request)).toBe("started")
    await flush()
    await flush()

    expect(host.calls()).toBe(1)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "ready", source: { kind: "final", version: 1 } })
  })

  test("the hourly request limit stops a final attempt before anything reaches the provider", async () => {
    const host = harness()
    host.reports.set(1, report(1))
    host.configure({ ...defaultCharacterSettings, hourlyRequestLimit: 1 })
    host.target()
    host.owner.track(running())
    host.owner.observe(commentary("m1"))
    await flush()
    await flush()

    expect(host.calls()).toBe(1)

    host.owner.track(terminal())
    host.owner.observe(announcement(1))
    await flush()
    await flush()

    expect(host.calls()).toBe(1)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "skipped", reason: "limit-reached" })
  })

  test("leaving a task mid-explanation never leaves it pending; returning tries that version once more", async () => {
    let call = 0
    const held = Promise.withResolvers<void>()

    const host = harness({
      answer: async () => {
        call += 1

        if (call === 1) await held.promise

        return reply()
      },
    })

    host.reports.set(1, report(1))
    host.target()
    host.owner.track(terminal())
    host.owner.observe(announcement(1))
    await flush()

    expect(host.calls()).toBe(1)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "pending" })

    // The view goes away while the provider is still answering; the late answer is never published.
    host.owner.target(undefined)
    held.resolve()
    await flush()
    await flush()

    expect(host.owner.get({ run: RunId.make("krn_1"), submission: SubmissionId.make("ksb_1") }).state).not.toBe(
      "pending",
    )

    host.target({ generation: 2 })
    await flush()
    await flush()

    expect(host.calls()).toBe(2)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "ready", source: { kind: "final", version: 1 } })
  })

  test("hiding the view repeatedly mid-explanation never spends the automatic budget", async () => {
    let call = 0
    const held = Promise.withResolvers<void>()

    const host = harness({
      answer: async () => {
        call += 1

        if (call < 4) await held.promise

        return reply()
      },
    })

    host.reports.set(1, report(1))
    host.target()
    host.owner.track(terminal())
    host.owner.observe(announcement(1))
    await flush()

    // Three hide/show cycles, each cutting the attempt short before the provider answers.
    for (const generation of [2, 3, 4]) {
      host.owner.target(undefined)
      await flush()
      host.target({ generation })
      await flush()
    }

    held.resolve()
    await flush()
    await flush()

    expect(host.calls()).toBe(4)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "ready", source: { kind: "final", version: 1 } })
    expect(host.snapshots.some((value) => value.reason === "budget")).toBe(false)
  })

  test("a task that finished in the background gets one final attempt when it is presented again", async () => {
    const host = harness()
    host.reports.set(1, report(1))
    host.target()
    host.owner.track(running())

    // Another task is presented while this one finishes and announces its exact report.
    host.owner.target({
      mode: "agent",
      run: RunId.make("krn_2"),
      submission: SubmissionId.make("ksb_2"),
      generation: 2,
    })
    host.owner.track(terminal())
    host.owner.observe(announcement(1))
    await flush()
    await flush()

    expect(host.calls()).toBe(0)

    // Returning selects it and enqueues one automatic attempt for that exact version.
    host.owner.target(undefined)
    host.target({ generation: 3 })
    await flush()
    await flush()

    expect(host.calls()).toBe(1)
    expect(host.prompts[0]).toContain("FINAL")
    expect(host.snapshots.at(-1)).toMatchObject({
      state: "ready",
      source: { kind: "final", report: "krp_ksb_1", version: 1 },
    })

    // Leaving and returning is history, not a replay: the attempted version is never retried automatically.
    host.owner.target(undefined)
    host.target({ generation: 4 })
    await flush()
    await flush()

    expect(host.calls()).toBe(1)
  })

  test("returning to a background task never retries a version whose final attempt already failed", async () => {
    const host = harness({ answer: async () => reply("not json") })
    host.reports.set(1, report(1))
    host.target()
    host.owner.track(running())
    host.owner.target({
      mode: "agent",
      run: RunId.make("krn_2"),
      submission: SubmissionId.make("ksb_2"),
      generation: 2,
    })
    host.owner.track(terminal())
    host.owner.observe(announcement(1))
    await flush()

    host.owner.target(undefined)
    host.target({ generation: 3 })
    await flush()
    await flush()

    expect(host.calls()).toBe(2)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "failed", reason: "invalid-output" })

    host.owner.target(undefined)
    host.target({ generation: 4 })
    await flush()
    await flush()

    expect(host.calls()).toBe(2)
  })

  test("a final attempt past its 45 second deadline skips instead of publishing late text", async () => {
    jest.useFakeTimers({ now: 1_000_000 })
    const held = Promise.withResolvers<void>()
    const host = harness({ answer: gated(held.promise) })
    host.reports.set(1, report(1))
    host.target()
    host.owner.track(terminal())
    host.owner.observe(announcement(1))
    await flush()
    await flush()

    // The provider never answers; the attempt's own deadline expires.
    jest.setSystemTime(Date.now() + 46_000)
    jest.advanceTimersByTime(46_000)
    await flush()
    await flush()

    expect(host.snapshots.at(-1)).toMatchObject({ state: "skipped", reason: "timeout" })
    expect(host.snapshots.some((item) => item.state === "ready")).toBe(false)
    held.resolve()
  })
})
