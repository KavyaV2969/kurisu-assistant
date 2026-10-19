import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { card, request, resolveConfiguration, supersedes, type ConfigurationSource, type ResolvedConfiguration, type RunStatus } from "./agent"
import { ExecutionSnapshot, Interaction, RunConfiguration, RunId, SubmitRequest } from "./contract"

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
  status: state === "pending" ? { state: "pending", since: 1_000 } : { state: "gone", at: 1_000, disposition: "unknown" },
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

const snapshot = (fields: Fields = {}) =>
  Schema.decodeUnknownSync(ExecutionSnapshot)({ ...base, ...fields })

describe("configuration", () => {
  const source = { server, workspace: "C:\\work\\game", environment: "local" }

  // The server's shape: config sources from lowest to highest priority.
  const layers = (...infos: Record<string, string | { providerID: string; model: string }>[]) => [
    ...infos.map((info, index) => ({ type: "document", path: `C:\\config\\${index}.json`, info })),
    { type: "directory", path: "C:\\config" },
  ]

  test("the highest-priority source that sets the model or agent decides it", () => {
    const resolved = resolveConfiguration({
      ...source,
      config: layers({ model: "other/model", default_agent: "build" }, { model: "kurisu-mock/scripted#fast", default_agent: "plan" }),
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
    expect(resolveConfiguration({ ...source, config: layers({ model: { providerID: "kurisu-mock", model: "scripted" } }) })).toEqual({
      state: "ready",
      configuration,
    })
  })

  const cases: [string, ConfigurationSource, ResolvedConfiguration][] = [
    ["no server", { ...source, server: undefined, config: layers() }, { state: "missing", missing: "server" }],
    ["no workspace", { ...source, workspace: undefined, config: layers() }, { state: "missing", missing: "workspace" }],
    ["config still loading", { ...source, config: undefined }, { state: "loading" }],
    ["no default model", { ...source, config: layers({ default_agent: "build" }) }, { state: "missing", missing: "model" }],
    ["a malformed model", { ...source, config: layers({ model: "no-slash" }) }, { state: "missing", missing: "model" }],
    ["an unexpected config shape", { ...source, config: { model: "a/b" } }, { state: "missing", missing: "invalid" }],
    ["a relative workspace", { ...source, workspace: "game", config: layers({ model: "a/b" }) }, { state: "missing", missing: "invalid" }],
  ]

  test.each(cases)("%s is reported, never guessed", (_, input, expected) => {
    expect(resolveConfiguration(input)).toEqual(expected)
  })
})

describe("submission keys", () => {
  const fresh = (() => {
    let count = 0

    return () => `key-${++count}`
  })()

  test("a retry of the same action keeps its key; a changed message gets a new one", () => {
    const first = request({ kind: "new-run", instruction: "Fix the build", configuration }, undefined, fresh)
    const retry = request({ kind: "new-run", instruction: "Fix the build", configuration }, first.attempt, fresh)
    const changed = request({ kind: "new-run", instruction: "Fix the tests", configuration }, first.attempt, fresh)

    expect(retry.request.submissionKey).toBe(first.request.submissionKey)
    expect(changed.request.submissionKey).not.toBe(first.request.submissionKey)
  })

  test("requests decode as the contract's submit requests, and a continuation carries no configuration", () => {
    const run = RunId.make("krn_01")
    const built = request({ kind: "continue-run", instruction: "Now run the tests", run }, undefined, fresh)

    expect(Schema.decodeUnknownSync(SubmitRequest)(built.request)).toEqual(built.request)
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
    [
      "suspended",
      { execution: { state: "suspended", since: 1_000, lastObservedAt: 1_000, cause: "process-lost" } },
    ],
    ["unknown", { execution: { state: "unknown", since: 1_000, reason: "disconnected" } }],
    ["queued", { execution: { state: "not-started", lastObservedAt: 1_000 }, submission: { ...base.submission, admission: { state: "dispatching", at: 900 }, delivery: { state: "pending", source: "reply" } } }],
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

describe("snapshot order", () => {
  test("within a run the higher revision wins; a stale snapshot is ignored", () => {
    expect(supersedes(snapshot({ revision: 3 }), snapshot({ revision: 4 }))).toBe(true)
    expect(supersedes(snapshot({ revision: 4 }), snapshot({ revision: 3 }))).toBe(false)
  })

  test("another run replaces the shown one only when it is newer", () => {
    expect(supersedes(snapshot({ at: 1_000 }), snapshot({ run: "krn_02", at: 2_000 }))).toBe(true)
    expect(supersedes(snapshot({ at: 2_000 }), snapshot({ run: "krn_02", at: 1_000 }))).toBe(false)
  })
})
