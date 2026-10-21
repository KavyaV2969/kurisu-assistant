import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import {
  card,
  latestVersion,
  mood,
  newest,
  openedFor,
  plan,
  resolveConfiguration,
  sameRunConfiguration,
  update,
  type ConfigurationSource,
  type Draft,
  type ResolvedConfiguration,
  type RunStatus,
} from "./agent"
import {
  AgentPreferences,
  ExecutionSnapshot,
  Interaction,
  Report,
  RunConfiguration,
  RunId,
  RunSummary,
  SubmitRequest,
} from "./contract"

const server = "sidecar"

const session = "ses_2f0c1a9e3ffeRun0000000001"

const configuration = Schema.decodeUnknownSync(RunConfiguration)({
  target: { backend: "opencode", server, environment: "local" },
  workspace: "C:\\work\\game",
  agent: "build",
  model: { providerID: "kurisu-mock", id: "scripted" },
  permissions: [],
})

const permission = (state: "pending" | "gone", resources = ["src/build.ts"]): typeof Interaction.Encoded => ({
  kind: "permission",
  server,
  session,
  request: state === "pending" ? "per_14e222fcf001EHH1cUd8sGaLDh" : "per_14e223684001CpkJBU2Vr3bT1y",
  action: "edit",
  resources,
  attribution: { session, role: "run", certainty: "exact" },
  status:
    state === "pending" ? { state: "pending", since: 1_000 } : { state: "gone", at: 1_000, disposition: "unknown" },
  observedAt: 1_000,
  complete: true,
})

type Fields = Partial<typeof ExecutionSnapshot.Encoded>

const base = {
  revision: 3,
  at: 1_000,
  task: "ktk_01",
  run: "krn_01",
  native: { server, session },
  requested: configuration,
  preparation: { state: "ready", at: 800 },
  submission: {
    id: "ksb_01",
    key: "key-1",
    prompt: "msg_kurisu_0001",
    admission: { state: "accepted", at: 900, source: "event" },
    delivery: { state: "delivered", at: 950, source: "event" },
  },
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

const snapshot = (fields: Fields = {}) => Schema.decodeUnknownSync(ExecutionSnapshot)({ ...base, ...fields })

describe("configuration", () => {
  test("future-task overrides merge independently and changed configuration cannot continue an old run", () => {
    const base = {
      server,
      workspace: configuration.workspace,
      environment: "local",
      config: [{ type: "document", info: { model: "kurisu-mock/scripted" } }],
    }

    const defaults = { target: "continue", permissions: "project", revision: 0 }

    const cases = [
      { patch: { workspace: "C:\\other" }, expected: { workspace: "C:\\other" } },
      { patch: { agent: "plan" }, expected: { agent: "plan" } },
      {
        patch: { model: { providerID: "other", id: "model", variant: "fast" } },
        expected: { model: { providerID: "other", id: "model", variant: "fast" } },
      },
      {
        patch: { permissions: "ask" },
        expected: {
          permissions: [
            { action: "edit", resource: "*", effect: "ask" },
            { action: "shell", resource: "*", effect: "ask" },
          ],
        },
      },
      {
        patch: {
          workspace: "C:\\other",
          agent: "plan",
          model: { providerID: "other", id: "model" },
          permissions: "ask",
        },
        expected: { workspace: "C:\\other", agent: "plan", model: { providerID: "other", id: "model" } },
      },
    ]

    cases.forEach(({ patch, expected }) => {
      const resolved = resolveConfiguration({
        ...base,
        override: Schema.decodeUnknownSync(AgentPreferences)({ ...defaults, ...patch }),
      })

      expect(resolved).toMatchObject({ state: "ready", configuration: expected })

      if (resolved.state !== "ready") throw new Error("Expected ready configuration")
      expect(sameRunConfiguration(configuration, resolved.configuration)).toBe(false)
    })
    expect(sameRunConfiguration(configuration, { ...configuration })).toBe(true)
    expect(
      resolveConfiguration({
        ...base,
        override: Schema.decodeUnknownSync(AgentPreferences)({ ...defaults, workspace: "relative" }),
      }),
    ).toEqual({ state: "missing", missing: "invalid" })
    expect(
      resolveConfiguration({
        ...base,
        config: [{ type: "document", info: {} }],
        override: Schema.decodeUnknownSync(AgentPreferences)({
          ...defaults,
          model: { providerID: "other", id: "model" },
        }),
      }),
    ).toMatchObject({ state: "ready", configuration: { model: { providerID: "other", id: "model" } } })
  })

  const source = { server, workspace: "C:\\work\\game", environment: "local" }

  // The server's shape: config sources from lowest to highest priority.
  const layers = (...infos: Record<string, string | { providerID: string; model: string }>[]) => [
    ...infos.map((info, index) => ({ type: "document", path: `C:\\config\\${index}.json`, info })),
    { type: "directory", path: "C:\\config" },
  ]

  test("the highest-priority source that sets the model or agent decides it", () => {
    const resolved = resolveConfiguration({
      ...source,
      config: layers(
        { model: "other/model", default_agent: "build" },
        { model: "kurisu-mock/scripted#fast", default_agent: "plan" },
      ),
    })

    expect(resolved).toEqual({
      state: "ready",
      configuration: Schema.decodeUnknownSync(RunConfiguration)({
        target: { backend: "opencode", server, environment: "local" },
        workspace: "C:\\work\\game",
        agent: "plan",
        model: { providerID: "kurisu-mock", id: "scripted", variant: "fast" },
        permissions: [],
      }),
    })
  })

  test("the explicit model form works, and without a named agent it uses build", () => {
    expect(
      resolveConfiguration({ ...source, config: layers({ model: { providerID: "kurisu-mock", model: "scripted" } }) }),
    ).toEqual({
      state: "ready",
      configuration,
    })
  })

  const cases: [string, ConfigurationSource, ResolvedConfiguration][] = [
    ["no server", { ...source, server: undefined, config: layers() }, { state: "missing", missing: "server" }],
    ["no workspace", { ...source, workspace: undefined, config: layers() }, { state: "missing", missing: "workspace" }],
    ["config still loading", { ...source, config: undefined }, { state: "loading" }],
    [
      "no default model",
      { ...source, config: layers({ default_agent: "build" }) },
      { state: "missing", missing: "model" },
    ],
    ["a malformed model", { ...source, config: layers({ model: "no-slash" }) }, { state: "missing", missing: "model" }],
    ["an unexpected config shape", { ...source, config: { model: "a/b" } }, { state: "missing", missing: "invalid" }],
    [
      "a relative workspace",
      { ...source, workspace: "game", config: layers({ model: "a/b" }) },
      { state: "missing", missing: "invalid" },
    ],
  ]

  test.each(cases)("%s is reported, never guessed", (_, input, expected) => {
    expect(resolveConfiguration(input)).toEqual(expected)
  })
})

describe("submission identity", () => {
  const fresh = (() => {
    let count = 0

    return () => `key-${++count}`
  })()

  const newRun = (instruction: string): Draft => ({ kind: "new-run", instruction, configuration })

  test("a new send gets a new key and is remembered as pending", () => {
    const first = plan(undefined, "Fix the build", () => newRun("Fix the build"), fresh)

    if (first.kind !== "send") throw new Error(`expected send, got ${first.kind}`)
    expect(first.pending.request).toEqual(first.request)
    expect(Schema.decodeUnknownSync(SubmitRequest)(first.request)).toEqual(first.request)
  })

  // Review finding 2: the reply was lost, the view closed and reopened (only the stored pending record survives), the
  // controls now say "continue", and the user sends the same text. It must repeat the original request, not new work.
  test("after a lost reply and a remount, the same text repeats the exact original request and target", () => {
    const first = plan(undefined, "Fix the build", () => newRun("Fix the build"), fresh)

    if (first.kind !== "send") throw new Error(`expected send, got ${first.kind}`)
    const stored = Schema.decodeUnknownSync(Schema.toType(SubmitRequest))(first.request)
    const continuing = (): Draft => ({ kind: "continue-run", instruction: "Fix the build", run: RunId.make("krn_new") })
    const retry = plan({ text: "Fix the build", request: stored }, "Fix the build", continuing, fresh)

    expect(retry).toEqual({ kind: "retry", request: first.request })
  })

  test("different text while a submission is unconfirmed waits instead of starting other work", () => {
    const first = plan(undefined, "Fix the build", () => newRun("Fix the build"), fresh)

    if (first.kind !== "send") throw new Error(`expected send, got ${first.kind}`)
    expect(plan(first.pending, "Something else", () => newRun("Something else"), fresh).kind).toBe("blocked")
  })

  test("nothing to send to is reported, and a continuation carries no configuration", () => {
    expect(plan(undefined, "x", () => undefined, fresh)).toEqual({ kind: "unready" })

    const built = plan(
      undefined,
      "Now run the tests",
      () => ({ kind: "continue-run", instruction: "Now run the tests", run: RunId.make("krn_01") }),
      fresh,
    )

    if (built.kind !== "send") throw new Error(`expected send, got ${built.kind}`)
    expect(Object.keys(built.request).sort()).toEqual(["context", "instruction", "kind", "run", "submissionKey"])
  })
})

describe("task card", () => {
  test("running with a pending permission is waiting; gone requests are not listed as pending", () => {
    const shown = card(snapshot({ interactions: [permission("pending"), permission("gone")], interactionTotal: 2 }))

    expect(shown.status).toBe("waiting")
    expect(shown.interactions.map((item) => item.id)).toEqual(["per_14e222fcf001EHH1cUd8sGaLDh"])
    expect(shown.interactions[0]).toMatchObject({ kind: "permission", title: "edit", details: ["src/build.ts"] })
    expect(shown.interruptible).toBe(true)
    expect(shown.withheld).toBe("native-busy")
  })

  const statuses: [RunStatus, Fields][] = [
    ["completed", { execution: { state: "ended", at: 1_000, lastObservedAt: 1_000, end: { kind: "completed" } } }],
    [
      "interrupted",
      { execution: { state: "ended", at: 1_000, lastObservedAt: 1_000, end: { kind: "interrupted", by: "user" } } },
    ],
    ["suspended", { execution: { state: "suspended", since: 1_000, lastObservedAt: 1_000, cause: "process-lost" } }],
    ["unknown", { execution: { state: "unknown", since: 1_000, reason: "disconnected" } }],
    [
      "queued",
      {
        execution: { state: "not-started", lastObservedAt: 1_000 },
        submission: {
          ...base.submission,
          admission: { state: "dispatching", at: 900 },
          delivery: { state: "pending", source: "reply" },
        },
      },
    ],
    ["blocked", { preparation: { state: "blocked", at: 1_000, reason: "missing-session" } }],
  ]

  test("an unchanged pending request keeps its object across snapshots; a changed one does not", () => {
    const first = card(snapshot({ interactions: [permission("pending")], interactionTotal: 1 }))
    const again = card(snapshot({ revision: 4, interactions: [permission("pending")], interactionTotal: 1 }), first)

    const changed = card(
      snapshot({ revision: 5, interactions: [permission("pending", ["src/other.ts"])], interactionTotal: 1 }),
      again,
    )

    expect(again.interactions[0]).toBe(first.interactions[0])
    expect(changed.interactions[0]).not.toBe(first.interactions[0])
  })

  test.each(statuses)("reads %s from the snapshot", (expected, fields) => {
    expect(card(snapshot(fields)).status).toBe(expected)
  })

  test("an ended turn is never interruptible and is not an assessment", () => {
    const shown = card(
      snapshot({ execution: { state: "ended", at: 1_000, lastObservedAt: 1_000, end: { kind: "completed" } } }),
    )

    expect(shown.interruptible).toBe(false)
    expect(shown.assessed).toBe(false)
  })

  test("an error ending carries the native message", () => {
    const shown = card(
      snapshot({
        execution: {
          state: "ended",
          at: 1_000,
          lastObservedAt: 1_000,
          end: { kind: "error", error: { type: "ProviderError", message: "rate limited" } },
        },
      }),
    )

    expect(shown).toMatchObject({ status: "error", error: "rate limited" })
  })

  test("a stop already requested for this submission is shown and not offered again", () => {
    const shown = card(
      snapshot({
        interruption: {
          operationKey: "stop-1",
          submission: "ksb_01",
          requestedAt: 1_000,
          acknowledgement: { state: "pending" },
          ending: { state: "not-observed" },
          residual: "none-known",
        },
      }),
    )

    expect(shown).toMatchObject({ interruption: "requested", interruptible: false })
  })
})

describe("run selection", () => {
  const selected = RunId.make("krn_01")

  test("within the selected run the higher revision wins; a stale snapshot is ignored", () => {
    expect(update(snapshot({ revision: 3 }), selected, snapshot({ revision: 4 }))?.revision).toBe(4)
    expect(update(snapshot({ revision: 4 }), selected, snapshot({ revision: 3 }))?.revision).toBe(4)
  })

  // Review finding 1: a fresh snapshot of an older task must not replace the selected one.
  test("a newer snapshot of another run never replaces the selected run", () => {
    const shown = snapshot({ at: 1_000 })
    const older = snapshot({ run: "krn_00", at: 9_000, revision: 99 })

    expect(update(shown, selected, older)).toBe(shown)
  })

  test("the selected run's first snapshot is shown once it arrives", () => {
    expect(update(undefined, RunId.make("krn_02"), snapshot({ run: "krn_02" }))?.run).toBe(RunId.make("krn_02"))
    expect(update(snapshot(), RunId.make("krn_02"), snapshot({ run: "krn_02" }))?.run).toBe(RunId.make("krn_02"))
  })

  test("the initial selection is the most recently created run across every page", () => {
    const summary = (run: string, created: number) =>
      Schema.decodeUnknownSync(RunSummary)({
        task: "ktk_01",
        run,
        server,
        session,
        created,
        preparation: { state: "ready", at: created },
      })

    expect(newest([summary("krn_a", 300), summary("krn_b", 900), summary("krn_c", 600)])?.run).toBe(RunId.make("krn_b"))
    expect(newest([])).toBeUndefined()
  })
})

describe("expression from facts", () => {
  test.each([
    ["running", { execution: { state: "running", since: 940, lastObservedAt: 1_000 } }, "thinking"],
    [
      "an error ending",
      {
        execution: {
          state: "ended",
          at: 1_000,
          lastObservedAt: 1_000,
          end: { kind: "error", error: { type: "E", message: "m" } },
        },
      },
      "worried",
    ],
    ["an unknown state", { execution: { state: "unknown", since: 1_000, reason: "disconnected" } }, "worried"],
    [
      "a turn that ended",
      { execution: { state: "ended", at: 1_000, lastObservedAt: 1_000, end: { kind: "completed" } } },
      undefined,
    ],
  ] as const)("%s reads as %p", (_, fields, expected) => {
    expect(mood(card(snapshot(fields)))).toBe(expected)
  })

  test("no run, no expression", () => {
    expect(mood(undefined)).toBeUndefined()
  })
})

describe("report binding", () => {
  const shown = card(snapshot({ report: { state: "ready", version: 1 } }))

  // Review finding 3: a continuation keeps the run but starts a new submission; the old report must not stay.
  test("an opened report is shown only for the same run and submission", () => {
    const opened = { run: shown.run, submission: shown.submission, value: "report-1" }

    const continued = card(
      snapshot({
        submission: { ...base.submission, id: "ksb_02", key: "key-2" },
        report: { state: "ready", version: 1 },
      }),
    )

    expect(openedFor(opened, shown)).toBe("report-1")
    expect(openedFor(opened, continued)).toBeUndefined()
    expect(openedFor(opened, undefined)).toBeUndefined()
  })

  test("versions compare only within the same submission's report", () => {
    const report = (submission: string) =>
      Schema.decodeUnknownSync(Report)({
        id: "krp_01",
        version: 1,
        at: 1_000,
        task: "ktk_01",
        run: "krn_01",
        submission,
        revision: 3,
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

    expect(latestVersion(report("ksb_01"), shown)).toBe(1)
    expect(latestVersion(report("ksb_other"), shown)).toBeUndefined()
  })
})
