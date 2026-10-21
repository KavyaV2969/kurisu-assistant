import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { limit, merge } from "./activity"
import { Observation } from "./contract"

const server = "sidecar"

const session = "ses_2f0c1a9e3ffeRun0000000001"

const message = "msg_14e222f82001ffbcuz4MEPUF"

const base = (id: string, at: number) => ({
  id,
  revision: 1,
  at,
  association: { task: "ktk_01", run: "krn_01", submission: "ksb_01", certainty: "exact" },
  source: { server, session },
  attribution: { session, role: "run", certainty: "exact" },
  activity: "continuing",
  delivery: "live",
  origin: "kurisu",
})

const tool = (id: string, call: string, phase: "called" | "succeeded" | "failed", at: number, output?: string) =>
  Schema.decodeUnknownSync(Observation)({
    ...base(id, at),
    kind: "tool",
    tool: { server, session, message, call },
    name: "shell",
    phase,
    content: output === undefined ? undefined : { text: output, complete: true },
    error: phase === "failed" ? { type: "ToolError", message: "exit 1" } : undefined,
  })

const report = (id: string) =>
  Schema.decodeUnknownSync(Observation)({
    ...base(id, 5),
    kind: "report",
    report: "krp_01",
    version: 1,
    status: { state: "ready" },
  })

describe("activity", () => {
  test("a tool call is one line that advances in place, with the first line of its output", () => {
    const running = merge([], [tool("kob_1", "call_1", "called", 1)])
    const done = merge(running, [tool("kob_2", "call_1", "succeeded", 2, "\n  kurisu-mock-ok\nmore")])

    expect(running).toMatchObject([{ kind: "tool", phase: "running", name: "shell" }])
    expect(done).toHaveLength(1)
    expect(done[0]).toMatchObject({ kind: "tool", phase: "done", output: "kurisu-mock-ok" })
  })

  test("a failed tool keeps its error", () => {
    expect(merge([], [tool("kob_1", "call_1", "failed", 1)])[0]).toMatchObject({ phase: "failed", error: "exit 1" })
  })

  test("observations that are not activity add nothing", () => {
    expect(merge([], [report("kob_9")])).toEqual([])
  })

  test("older history goes before live lines and never overwrites a line live observation advanced", () => {
    const live = merge([], [tool("kob_3", "call_2", "succeeded", 3, "ok")])

    const history = merge(
      live,
      [tool("kob_1", "call_1", "succeeded", 1, "old"), tool("kob_2", "call_2", "called", 2)],
      "start",
    )

    expect(history.map((item) => item.key)).toEqual([
      JSON.stringify(["tool", server, session, message, "call_1"]),
      JSON.stringify(["tool", server, session, message, "call_2"]),
    ])
    expect(history[1]).toMatchObject({ phase: "done", output: "ok" })
  })

  test("the list keeps only the newest lines", () => {
    const many = Array.from({ length: limit + 15 }, (_, index) =>
      tool(`kob_${index}`, `call_${index}`, "called", index),
    )

    const lines = merge([], many)

    expect(lines).toHaveLength(limit)
    expect(lines.at(-1)?.key).toBe(JSON.stringify(["tool", server, session, message, `call_${limit + 14}`]))
  })

  test("identical call ids from different native sources stay separate", () => {
    const original = tool("kob_1", "call_1", "called", 1)

    if (original.kind !== "tool") throw new Error("expected tool")

    const others = [
      { ...original.tool, message: "msg_another" },
      { ...original.tool, session: "ses_another" },
      { ...original.tool, server: "another" },
    ].map((ref, index) => Schema.decodeUnknownSync(Observation)({ ...original, id: `kob_${index + 2}`, tool: ref }))

    expect(merge([], [original, ...others])).toHaveLength(4)
    expect(merge(merge([], [original, ...others]), [tool("kob_end", "call_1", "succeeded", 5)])[0]).toMatchObject({
      phase: "done",
    })
  })

  test("a bounded input summary stays separate from tool output and marks truncation", () => {
    const observation = Schema.decodeUnknownSync(Observation)({
      ...tool("kob_1", "call_1", "succeeded", 1, "ok"),
      summary: { text: "a long command", complete: false, total: 1_000 },
    })

    expect(merge([], [observation])[0]).toMatchObject({ summary: "a long command…", output: "ok" })
  })
})
