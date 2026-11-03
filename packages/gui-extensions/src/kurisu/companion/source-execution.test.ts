import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { EndReason, ExecutionSnapshot, InteractionStatus, Observation, RunConfiguration } from "../contract"
import { defaults } from "./config"
import { createStateMachine } from "./machine"
import { fromObservation, fromSnapshot } from "./source-execution"

const server = "sidecar"

const session = "ses_2f0c1a9e3ffeRun0000000001"

const message = "msg_14e222f82001ffbcuz4MEPUF"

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
    tool: { server, session, message, call },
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

  test("an interrupted turn ends without finished or error", () => {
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
    const id = JSON.stringify([server, session, message, "call_1"])

    expect(fromObservation(tool("called"))).toEqual([{ type: "TOOL_START", id }])
    expect(fromObservation(tool("progress"))).toEqual([{ type: "TOOL_START", id }])
    expect(fromObservation(tool("succeeded"))).toEqual([{ type: "TOOL_END", id, ok: true }])
    expect(fromObservation(tool("failed"))).toEqual([{ type: "TOOL_END", id, ok: false }])
  })

  test("a pending interaction waits; any resolution leaves the pending set", () => {
    const id = JSON.stringify([server, session, "permission", "per_14e222fcf001EHH1cUd8sGaLDh"])

    expect(fromObservation(permission(pending))).toEqual([{ type: "PERMISSION_REQUESTED", id }])
    expect(fromObservation(permission({ state: "resolved", at: 2, source: "event", disposition: "denied" }))).toEqual([
      { type: "PERMISSION_RESOLVED", id },
    ])
  })

  test("a question waits as a question, not as a permission", () => {
    const question = decode({
      ...base(),
      kind: "interaction",
      interaction: { kind: "question", form: "frm_01" },
      status: pending,
      summary: { text: "Which branch?", complete: true },
    })

    const id = JSON.stringify([server, session, "question", "frm_01"])

    expect(fromObservation(question)).toEqual([{ type: "QUESTION_ASKED", id }])

    const answered = decode({
      ...base(),
      kind: "interaction",
      interaction: { kind: "question", form: "frm_01" },
      status: { state: "gone", at: 2, disposition: "unknown" },
      summary: { text: "Which branch?", complete: true },
    })

    expect(fromObservation(answered)).toEqual([{ type: "QUESTION_RESOLVED", id }])
  })

  test("resolving a request on one server never clears the same id on another", () => {
    const machine = createStateMachine(defaults, 0)
    const original = permission(pending)

    if (original.kind !== "interaction") throw new Error("expected interaction")

    const other = { ...original, source: { ...original.source, server: "another" } }

    const feed = (observation: typeof Observation.Encoded, at: number) =>
      fromObservation(decode(observation)).forEach((event) => machine.dispatch(event, at))

    feed(original, 1)
    feed(other, 2)
    feed(permission({ state: "resolved", at: 3, source: "event", disposition: "denied" }), 3)
    expect(machine.view().state).toBe("needs_permission")
    feed({ ...other, status: { state: "gone", at: 4, disposition: "unknown" } }, 4)
    expect(machine.view().state).not.toBe("needs_permission")
  })

  test("recovered history and connection notices change nothing", () => {
    expect(fromObservation(decode({ ...base("recovered"), kind: "execution", change: "started" }))).toEqual([])
    expect(fromObservation(decode({ ...base(), kind: "connection", change: "reconnecting" }))).toEqual([])
  })

  test("ending a reused call id in one message does not end another message's tool", () => {
    const machine = createStateMachine({ ...defaults, minThinkingMs: 0 }, 0)
    const original = tool("called")

    if (original.kind !== "tool") throw new Error("expected tool")

    const other = { ...original, tool: { ...original.tool, message: "msg_another" } }

    const feed = (observation: typeof Observation.Encoded, at: number) =>
      fromObservation(decode(observation)).forEach((event) => machine.dispatch(event, at))

    feed(original, 1)
    feed(other, 2)
    feed(tool("succeeded"), 3)
    expect(machine.view().state).toBe("working")
    feed({ ...other, phase: "succeeded" }, 4)
    expect(machine.view().state).not.toBe("working")
  })

  test("driving the machine: a tool run ends in finished, a pending request takes priority", () => {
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
    expect(machine.view().state).toBe("finished")
    expect(machine.tick(6 + defaults.finishedMs).state).toBe("idle")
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
  submission: {
    ...submission,
    admission: { state: "dispatching", at: 900 },
    delivery: { state: "pending", source: "reply" },
  },
})

// The first event of a snapshot: the preparation turn.
const turnOf = (value: ExecutionSnapshot) => fromSnapshot(value)[0]

// The second: the task's operational problem.
const problemOf = (value: ExecutionSnapshot) => fromSnapshot(value)[1]

describe("fromSnapshot", () => {
  test("a submitted run that is queued is a turn in progress", () => {
    expect(turnOf(queued)).toEqual({ type: "GEN_START", id: "prep:krn_01" })
  })

  test("once it runs or ends, the preparation turn ends without finished", () => {
    expect(turnOf(snapshot())).toEqual({ type: "GEN_END", id: "prep:krn_01", ok: false })
  })

  test("a run with nothing submitted never looks busy", () => {
    expect(
      turnOf(snapshot({ submission: undefined, execution: { state: "not-started", lastObservedAt: 1_000 } })),
    ).toEqual({
      type: "GEN_END",
      id: "prep:krn_01",
      ok: false,
    })
  })

  test("preparation shows thinking before any observation, then hands over to the turn", () => {
    const machine = createStateMachine(defaults, 0)

    const feed = (value: ExecutionSnapshot, at: number) =>
      fromSnapshot(value).forEach((event) => machine.dispatch(event, at))

    feed(queued, 10)
    expect(machine.view().state).toBe("thinking")
    feed(snapshot(), 5_000)
    expect(machine.view().state).toBe("idle")
  })

  test("a running task that lost its connection shows disconnected until it reconnects", () => {
    const lost = snapshot({ connection: { state: "reconnecting", since: 1_000 } })
    const machine = createStateMachine(defaults, 0)

    expect(problemOf(lost)).toEqual({ type: "RUN_PROBLEM", id: "krn_01", problem: "disconnected" })
    fromSnapshot(lost).forEach((event) => machine.dispatch(event, 1))
    expect(machine.view().overlays).toEqual(["disconnected"])
    fromSnapshot(snapshot()).forEach((event) => machine.dispatch(event, 2))
    expect(machine.view().overlays).toEqual([])
  })

  test("an unknown or suspended task shows unsure; an ended one never shows a problem", () => {
    expect(
      problemOf(snapshot({ execution: { state: "unknown", since: 1_000, reason: "disconnected" } })),
    ).toMatchObject({
      problem: "unsure",
    })
    expect(
      problemOf(
        snapshot({ execution: { state: "suspended", since: 1_000, lastObservedAt: 1_000, cause: "process-lost" } }),
      ),
    ).toMatchObject({ problem: "unsure" })
    expect(
      problemOf(
        snapshot({
          connection: { state: "disconnected", since: 1_000 },
          execution: { state: "ended", at: 1_000, lastObservedAt: 1_000, end: { kind: "completed" } },
        }),
      ),
    ).toEqual({ type: "RUN_PROBLEM", id: "krn_01", problem: undefined })
  })

  test("problems are per task: one task recovering does not clear another's", () => {
    const machine = createStateMachine(defaults, 0)

    machine.dispatch({ type: "RUN_PROBLEM", id: "a", problem: "disconnected" }, 1)
    machine.dispatch({ type: "RUN_PROBLEM", id: "b", problem: "disconnected" }, 1)
    machine.dispatch({ type: "RUN_PROBLEM", id: "a", problem: undefined }, 2)
    expect(machine.view().overlays).toEqual(["disconnected"])
  })
})
