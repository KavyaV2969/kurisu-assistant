import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import type { ServerEndpoints } from "../../sdk/main"
import {
  ExecutionSnapshot,
  Observation,
  ServerId,
  type CharacterNarration,
  type CharacterProviderConfig,
} from "../contract"
import type { LoadedPack } from "./pack"
import { NARRATION_CALLS, createNarration, type NarrationInput } from "./narration"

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
  } = {},
): Observation =>
  Schema.decodeUnknownSync(Observation)({
    kind: "commentary",
    id: `kob_${message}`,
    revision: 1,
    at: 1,
    association: { run: "krn_1", submission: options.submission ?? "ksb_1", certainty: "exact" },
    source: { server: "sidecar", session: "ses_1" },
    attribution: { session: "ses_1", role: "run", certainty: "exact" },
    activity: "continuing",
    delivery: "live",
    origin: options.origin ?? "kurisu",
    message: `msg_${message}`,
    ordinal: options.ordinal ?? 0,
    range: { start: 0, end: text.length },
    phase: options.phase ?? "final",
    content: { text, complete: true },
  })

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

const revised = (revision: number): ExecutionSnapshot =>
  Schema.decodeUnknownSync(ExecutionSnapshot)({ ...base, revision })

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

const nextSubmission = (): ExecutionSnapshot =>
  Schema.decodeUnknownSync(ExecutionSnapshot)({
    ...base,
    submission: {
      id: "ksb_2",
      key: "key-2",
      prompt: "msg_prompt_2",
      admission: { state: "accepted", at: 2, source: "reply" },
      delivery: { state: "delivered", at: 2, source: "event" },
    },
  })

const disconnected = (): ExecutionSnapshot =>
  Schema.decodeUnknownSync(ExecutionSnapshot)({
    ...base,
    connection: { state: "disconnected", since: 2 },
  })

const endpoints: ServerEndpoints = { get: () => undefined }

const server = ServerId.make("sidecar")

type Harness = {
  owner: ReturnType<typeof createNarration>
  readonly snapshots: CharacterNarration[]
  readonly prompts: string[]
  readonly calls: () => number
  target(visible: boolean): void
  slot(free: boolean): void
  clock: number
}

const harness = (options: { readonly answer?: () => Promise<{ text: string; requestId: string }> } = {}): Harness => {
  const snapshots: CharacterNarration[] = []
  const prompts: string[] = []
  let calls = 0
  let visible = true
  let free = true
  let clock = 1_000_000

  const input: NarrationInput = {
    endpoints,
    server,
    signal: new AbortController().signal,
    log: { write: () => undefined },
    config: () => config,
    pack: () => pack,
    targetVisible: () => visible,
    sharedSlot: () => free,
    publish: (value) => snapshots.push(value),
    now: () => clock,
    generate: async (request) => {
      calls += 1
      prompts.push(request.prompt)

      return options.answer ? options.answer() : reply()
    },
  }

  const owner = createNarration(input)
  owner.target(true)

  return {
    owner,
    snapshots,
    prompts,
    calls: () => calls,
    target: (next) => {
      visible = next
      owner.target(next)
    },
    slot: (next) => {
      free = next
    },
    get clock() {
      return clock
    },
    set clock(next) {
      clock = next
    },
  }
}

const flush = async () => {
  for (let index = 0; index < 8; index += 1) await Promise.resolve()
}

describe("live narration", () => {
  test("partial and routine observations generate nothing; one completed commentary generates one call", async () => {
    const host = harness()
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
      source: { message: "msg_m3", ordinal: 0 },
    })
    expect(host.prompts[0]).toContain("LIVE")
    expect(host.prompts[0]).toContain("I am editing the file now.")
  })

  test("native source identity deduplicates while identical text in another message stays distinct", async () => {
    const host = harness()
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
    for (const change of ["terminal", "interaction", "failure", "disconnect"] as const) {
      const held = Promise.withResolvers<{ text: string; requestId: string }>()
      const host = harness({ answer: () => held.promise })
      host.owner.track(running())
      host.owner.observe(commentary("m1"))
      await flush()

      if (change === "terminal")
        host.owner.track(terminal())

      if (change === "interaction") host.owner.track(interaction())

      if (change === "disconnect") host.owner.track(disconnected())

      if (change === "failure")
        host.owner.observe(
          Schema.decodeUnknownSync(Observation)({
            ...commentary("m2"),
            kind: "tool",
            tool: { server: "sidecar", session: "ses_1", message: "msg_m2", call: "call_1" },
            name: "shell",
            phase: "failed",
            error: { type: "CommandFailed", message: "declined" },
          }),
        )

      held.resolve(reply())
      await flush()
      await flush()
      await flush()

      expect(host.snapshots.some((item) => item.state === "ready")).toBe(false)
      expect(host.snapshots.at(-1)).toMatchObject({ state: "invalidated" })
    }
  })

  test("routine run revisions do not starve valid commentary; budget is bounded and reported as skipped", async () => {
    const host = harness()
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

  test("no visible target and no shared slot skip without a request; hiding invalidates queued work", async () => {
    const hidden = harness()
    hidden.target(false)
    hidden.owner.track(running())
    hidden.owner.observe(commentary("m1"))
    await flush()

    expect(hidden.calls()).toBe(0)
    expect(hidden.snapshots.at(-1)).toMatchObject({ state: "skipped", reason: "no-target" })

    const contended = harness()
    contended.owner.track(running())
    contended.slot(false)
    contended.owner.observe(commentary("m1"))
    await flush()

    expect(contended.calls()).toBe(0)
    expect(contended.snapshots.at(-1)).toMatchObject({ state: "skipped", reason: "contended" })

    const held = Promise.withResolvers<{ text: string; requestId: string }>()
    const queued = harness({ answer: () => held.promise })
    queued.owner.track(running())
    queued.owner.observe(commentary("m1"))
    await flush()
    queued.target(false)
    held.resolve(reply())
    await flush()
    await flush()

    expect(queued.snapshots.at(-1)).toMatchObject({ state: "invalidated", reason: "no-target" })
  })

  test("a new submission clears queued work, deduplication and the call budget", async () => {
    const host = harness()
    host.owner.track(running())
    host.owner.observe(commentary("m1"))
    await flush()
    await flush()

    host.owner.track(nextSubmission())
    host.clock += 5_000
    host.owner.observe(commentary("m1", "same text", { submission: "ksb_2" }))
    await flush()
    await flush()

    expect(host.calls()).toBe(2)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "ready", submission: "ksb_2" })
  })

  test("a failed tool's qualifier survives into the next reduced narration input", async () => {
    const host = harness()
    host.owner.track(running())
    host.owner.observe(
      Schema.decodeUnknownSync(Observation)({
        ...commentary("m1"),
        kind: "tool",
        tool: { server: "sidecar", session: "ses_1", message: "msg_m1", call: "call_1" },
        name: "shell",
        phase: "failed",
        error: { type: "CommandFailed", message: "denied" },
      }),
    )
    host.clock += 5_000
    host.owner.observe(commentary("m2", "Continuing with another approach."))
    await flush()
    await flush()

    expect(host.prompts[0]).toContain("## Current factual constraints")
    expect(host.prompts[0]).toContain("CommandFailed")
    expect(host.prompts[0]).toContain("Do not claim that it succeeded")
  })

  test("chat priority aborts live work and never publishes it", async () => {
    const held = Promise.withResolvers<{ text: string; requestId: string }>()
    const host = harness({ answer: () => held.promise })
    host.owner.track(running())
    host.owner.observe(commentary("m1"))
    await flush()

    host.owner.yieldToChat()
    held.resolve(reply())
    await flush()
    await flush()

    expect(host.snapshots.at(-1)).toMatchObject({ state: "invalidated", reason: "contended" })
    expect(host.snapshots.some((item) => item.state === "ready")).toBe(false)
  })

  test("invalid live output is skipped without a repair request", async () => {
    const host = harness({ answer: async () => reply("not json") })
    host.owner.track(running())
    host.owner.observe(commentary("m1"))
    await flush()
    await flush()

    expect(host.calls()).toBe(1)
    expect(host.snapshots.at(-1)).toMatchObject({ state: "skipped", reason: "invalid-output" })
    expect(host.snapshots.some((item) => item.state === "ready")).toBe(false)
  })

  test("a configuration change invalidates current text and a delayed answer is not published", async () => {
    let revision = 0
    const held = Promise.withResolvers<{ text: string; requestId: string }>()
    const snapshots: CharacterNarration[] = []

    const owner = createNarration({
      endpoints: endpoints,
      server: server,
      signal: new AbortController().signal,
      log: { write: () => undefined },
      targetVisible: () => true,
      sharedSlot: () => true,
      publish: (value) => snapshots.push(value),
      now: () => 1_000_000,
      pack: () => pack,
      config: () => ({ ...config, revision }),
      generate: () => held.promise,
    })

    owner.track(running())
    owner.target(true)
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
})


