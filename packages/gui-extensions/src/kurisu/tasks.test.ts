import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { ExecutionSnapshot, RunConfiguration, RunId } from "./contract"
import { recent, withSaved, withSnapshot, type TaskEntry } from "./tasks"

const server = "sidecar"

const session = "ses_2f0c1a9e3ffeRun0000000001"

const configuration = Schema.decodeUnknownSync(RunConfiguration)({
  target: { backend: "opencode", server, environment: "local" },
  workspace: "C:\\work\\game",
  agent: "build",
  model: { providerID: "kurisu-mock", id: "scripted" },
  permissions: [],
})

const snapshot = (run: string, at: number) =>
  Schema.decodeUnknownSync(ExecutionSnapshot)({
    revision: 1,
    at,
    task: "ktk_01",
    run,
    native: { server, session },
    requested: configuration,
    preparation: { state: "ready", at: 1 },
    execution: { state: "running", since: 1, lastObservedAt: at },
    connection: { state: "connected", since: 1 },
    observation: {
      readiness: "ready",
      reconciliation: { state: "current", at },
      origin: "managed",
      pendingInput: 0,
      eligibility: { state: "withheld", reason: "native-busy" },
    },
    interactions: [],
    interactionTotal: 0,
    report: { state: "none" },
    gaps: [],
    assessment: { state: "unassessed" },
  })

const entry = (run: string, created: number): TaskEntry => ({
  run: RunId.make(run),
  created,
  status: undefined,
  workspace: undefined,
})

describe("task list", () => {
  test("lists the newest tasks first, bounded", () => {
    const list = recent([entry("krn_a", 1), entry("krn_c", 3), entry("krn_b", 2)], 2)

    expect(list.map((item) => String(item.run))).toEqual(["krn_c", "krn_b"])
  })

  test("a snapshot fills in a listed task's status and folder", () => {
    const [updated] = withSnapshot([entry("krn_a", 1)], snapshot("krn_a", 5))

    expect(updated).toMatchObject({ run: "krn_a", created: 1, status: "running", workspace: "C:\\work\\game" })
  })

  test("a task created after the list loaded is added at the top", () => {
    const list = withSnapshot([entry("krn_a", 1)], snapshot("krn_new", 9))

    expect(list.map((item) => String(item.run))).toEqual(["krn_new", "krn_a"])
    expect(list[0]).toMatchObject({ created: 9, status: "running" })
  })

  test("a snapshot does not drop older tasks from the list", () => {
    const many = Array.from({ length: 20 }, (_, index) => entry(`krn_${index}`, index))

    expect(withSnapshot(many, snapshot("krn_new", 99))).toHaveLength(21)
  })

  test("a saved task reported again keeps its creation time and stays out of the recent list", () => {
    const saved = Array.from({ length: 20 }, (_, index) => entry(`krn_${index}`, index + 1))
    const list = withSnapshot(saved, snapshot("krn_0", 99))

    expect(recent(list).map((item) => item.created)).toEqual([20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9])
  })

  test("saved creation times replace a snapshot's stand-in, keeping what it said", () => {
    const seen = withSnapshot([], snapshot("krn_a", 99))
    const [item] = withSaved([entry("krn_a", 1)], seen)

    expect(item).toMatchObject({ run: "krn_a", created: 1, status: "running" })
  })

  test("a task created while the saved list loaded is kept", () => {
    const list = withSaved([entry("krn_a", 1)], withSnapshot([], snapshot("krn_new", 99)))

    expect(recent(list).map((item) => String(item.run))).toEqual(["krn_new", "krn_a"])
  })
})
