import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { EndReason, ExecutionSnapshot, InteractionStatus, Observation, RunConfiguration } from "../contract"
import { defaults } from "./config"
import { createStateMachine } from "./machine"
import { fromObservation, fromSnapshot } from "./source-execution"

const server = "sidecar"

const session = "ses_2f0c1a9e3ffeRun0000000001"

const turn = `${server}:${session}`

const base = (delivery: "live" | "recovered" = "live") =>
  ({
    id: "kob_1",
    revision: 1,
    at: 1,
    association: { task: "ktk_01", run: "krn_01", submission: "ksb_01", certainty: "exact" },
    source: { server, session },
    attribution: { session, role: "run", certainty: "exact" },
    activity: "continuing",
    delivery,
    origin: "kurisu",
  }) as const

const decode = (value: typeof Observation.Encoded) => Schema.decodeUnknownSync(Observation)(value)

const execution = (change: "started" | "suspended" | "ended" | "unknown", end?: typeof EndReason.Encoded) =>
  decode({ ...base(), kind: "execution", change, end })

const tool = (phase: "called" | "progress" | "succeeded" | "failed", call = "call_1") =>
  decode({
    ...base(),
    kind: "tool",
    tool: { server, session, message: "msg_14e222f82001ffbcuz4MEPUF", call },
    name: "shell",
    phase,
  })

const permission = (status: typeof InteractionStatus.Encoded) =>
  decode({
    ...base(),
    kind: "interaction",
    interaction: { kind: "permission", request: "per_14e222fcf001EHH1cUd8sGaLDh" },
    status,
    summary: { text: "Run a command", complete: true },
  })

const pending = { state: "pending", since: 1 } as const

describe("fromObservation", () => {
  test("a turn starts, gets its first output and ends", () => {
    expect(fromObservation(execution("started"))).toEqual([{ type: "GEN_START", id: turn }])
    expect(
      fromObservation(
        decode({
          ...base(),
          kind: "commentary",
          message: "msg_14e222f82001ffbcuz4MEPUF",
          ordinal: 0,
          range: { start: 0, end: 5 },
          phase: "partial",
          content: { text: "Hello", complete: false },
        }),
      ),
    ).toEqual([{ type: "FIRST_TOKEN", id: turn }])
    expect(fromObservation(execution("ended", { kind: "completed" }))).toEqual([
      { type: "GEN_END", id: turn, ok: true },
    ])
  })

  test("an interrupted turn ends without success or error", () => {
    expect(fromObservation(execution("ended", { kind: "interrupted", by: "user" }))).toEqual([
      { type: "GEN_END", id: turn, ok: false },
    ])
  })

  test("a turn that ends in an error flashes error first", () => {
    expect(
      fromObservation(execution("ended", { kind: "error", error: { type: "ProviderError", message: "boom" } })),
    ).toEqual([{ type: "ERROR" }, { type: "GEN_END", id: turn, ok: false }])
  })

  test("an unknown change ends the turn so the character never stays busy; suspension changes nothing", () => {
    expect(fromObservation(execution("unknown"))).toEqual([{ type: "GEN_END", id: turn, ok: false }])
    expect(fromObservation(execution("suspended"))).toEqual([])
  })

  test("tool phases start and end one call", () => {
    const id = `${turn}:call_1`

    expect(fromObservation(tool("called"))).toEqual([{ type: "TOOL_START", id }])
    expect(fromObservation(tool("progress"))).toEqual([{ type: "TOOL_START", id }])
    expect(fromObservation(tool("succeeded"))).toEqual([{ type: "TOOL_END", id, ok: true }])
    expect(fromObservation(tool("failed"))).toEqual([{ type: "TOOL_END", id, ok: false }])
  })

  test("a pending interaction waits; any resolution leaves the pending set", () => {
    const id = "per_14e222fcf001EHH1cUd8sGaLDh"

    expect(fromObservation(permission(pending))).toEqual([{ type: "PERMISSION_REQUESTED", id }])
    expect(fromObservation(permission({ state: "resolved", at: 2, source: "event", disposition: "denied" }))).toEqual([
      { type: "PERMISSION_RESOLVED", id },
    ])
  })

  test("questions wait for the user like permissions", () => {
    const question = decode({
      ...base(),
      kind: "interaction",
      interaction: { kind: "question", form: "frm_01" },
      status: pending,
      summary: { text: "Which branch?", complete: true },
    })

    expect(fromObservation(question)).toEqual([{ type: "PERMISSION_REQUESTED", id: "frm_01" }])
  })

  test("recovered history and connection notices change nothing", () => {
    expect(fromObservation(decode({ ...base("recovered"), kind: "execution", change: "started" }))).toEqual([])
    expect(fromObservation(decode({ ...base(), kind: "connection", change: "reconnecting" }))).toEqual([])
  })

  test("driving the machine: a tool run ends in success, a pending request takes priority", () => {
    // Without the least thinking time, which machine.test.ts covers.
    const machine = createStateMachine({ ...defaults, minThinkingMs: 0 }, 0)

    const feed = (observation: Observation, at: number) =>
      fromObservation(observation).forEach((event) => machine.dispatch(event, at))

    feed(execution("started"), 1)
    expect(machine.view().state).toBe("thinking")
    feed(tool("called"), 2)
    expect(machine.view().state).toBe("working")
    feed(permission(pending), 3)
    expect(machine.view().state).toBe("needs_permission")
    feed(permission({ state: "resolved", at: 4, source: "event", disposition: "allowed-once" }), 4)
    feed(tool("succeeded"), 5)
    feed(execution("ended", { kind: "completed" }), 6)
    expect(machine.view().state).toBe("success")
    expect(machine.tick(6 + defaults.successMs).state).toBe("idle")
  })
})

const configuration = Schema.decodeUnknownSync(RunConfiguration)({
  target: { backend: "opencode", server, environment: "local" },
  workspace: "C:\work\game",
  agent: "build",
  model: { providerID: "kurisu-mock", id: "scripted" },
  permissions: [],
})

const submission = {
  id: "ksb_01",
  key: "key-1",
  prompt: "msg_kurisu_0001",
  admission: { state: "accepted", at: 900, source: "event" },
  delivery: { state: "delivered", at: 950, source: "event" },
} as const

const running = {
  revision: 3,
  at: 1_000,
  task: "ktk_01",
  run: "krn_01",
  native: { server, session },
  requested: configuration,
  preparation: { state: "ready", at: 800 },
  submission,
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

const snapshot = (fields: Partial<typeof ExecutionSnapshot.Encoded> = {}) =>
  Schema.decodeUnknownSync(ExecutionSnapshot)({ ...running, ...fields })

const queued = snapshot({
  execution: { state: "not-started", lastObservedAt: 1_000 },
  submission: { ...submission, admission: { state: "dispatching", at: 900 }, delivery: { state: "pending", source: "reply" } },
})

describe("fromSnapshot", () => {
  test("a submitted run that is queued is a turn in progress", () => {
    expect(fromSnapshot(queued)).toEqual({ type: "GEN_START", id: "prep:krn_01" })
  })

  test("once it runs or ends, the preparation turn ends without success", () => {
    expect(fromSnapshot(snapshot())).toEqual({ type: "GEN_END", id: "prep:krn_01", ok: false })
  })

  test("a run with nothing submitted never looks busy", () => {
    expect(fromSnapshot(snapshot({ submission: undefined, execution: { state: "not-started", lastObservedAt: 1_000 } }))).toEqual({
      type: "GEN_END",
      id: "prep:krn_01",
      ok: false,
    })
  })

  test("preparation shows thinking before any observation, then hands over to the turn", () => {
    const machine = createStateMachine(defaults, 0)

    machine.dispatch(fromSnapshot(queued), 10)
    expect(machine.view().state).toBe("thinking")
    machine.dispatch(fromSnapshot(snapshot()), 5_000)
    expect(machine.view().state).toBe("idle")
  })
})
