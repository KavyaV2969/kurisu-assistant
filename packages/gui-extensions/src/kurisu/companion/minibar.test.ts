import { expect, test } from "bun:test"
import { RunId, SubmissionId } from "../contract"
import { minibarLine } from "./minibar"

test("minibar selection preserves priority, exact narration identity and full reply text", () => {
  const base: Parameters<typeof minibarLine>[0] = {
    mode: "chat",
    entries: [],
    thinking: false,
    status: "Running",
    waiting: (title) => `Waiting: ${title}`,
    thinkingText: "Thinking…",
    failure: (notice) => `Failed: ${notice.reason ?? "unknown"}`,
  }

  const shown = { run: RunId.make("krn_1"), submission: SubmissionId.make("ksb_1"), interactions: [] }

  const waiting = {
    ...shown,
    interactions: [
      {
        kind: "permission" as const,
        id: "per_1",
        server: "sidecar",
        session: "ses_child",
        title: "Edit file",
        details: [],
        complete: true,
        role: "child" as const,
        reply: undefined,
      },
    ],
  }

  const narration = {
    state: "ready" as const,
    run: shown.run,
    submission: shown.submission,
    text: "Finished reading.",
    expression: "smug",
  }

  const reply = {
    kind: "character" as const,
    id: "reply",
    current: true,
    segments: [
      { id: "segment", text: "A".repeat(400), expression: "happy" },
      { id: "second", text: "B", expression: "smug" },
    ],
  }

  const failed = { kind: "notice" as const, id: "failed", failure: "failed" as const, reason: "provider-unavailable" as const }

  const cases: [Parameters<typeof minibarLine>[0], ReturnType<typeof minibarLine>["kind"], string | undefined][] = [
    [base, "none", undefined],
    [{ ...base, error: "Failed", shown: waiting }, "error", "Failed"],
    [{ ...base, pending: "Retry needed", shown: waiting }, "error", "Retry needed"],
    [{ ...base, mode: "agent", shown: waiting, narration }, "waiting", "Waiting: Edit file"],
    [{ ...base, mode: "agent", shown, narration }, "task", "Running · Finished reading."],
    [
      {
        ...base,
        mode: "agent",
        shown,
        narration: { ...narration, submission: SubmissionId.make("ksb_other") },
        activity: "Read README",
      },
      "task",
      "Running · Read README",
    ],
    [{ ...base, mode: "agent", shown, narration: { ...narration, run: RunId.make("krn_other") } }, "task", "Running"],
    [{ ...base, entries: [reply] }, "reply", `${"A".repeat(359)}…`],
    [{ ...base, entries: [reply, failed] }, "error", "Failed: provider-unavailable"],
    [{ ...base, entries: [failed, reply] }, "reply", `${"A".repeat(359)}…`],
    [{ ...base, thinking: true, entries: [reply] }, "thinking", "Thinking…"],
  ]

  cases.forEach(([input, kind, text]) => {
    const actual = minibarLine(input)
    expect(actual.kind).toBe(kind)
    expect(actual.text).toBe(text)
  })
  expect(minibarLine({ ...base, entries: [reply] })).toMatchObject({ full: `${"A".repeat(400)} B`, expression: "happy" })
  expect(minibarLine({ ...base, mode: "agent", shown, narration })).toMatchObject({ expression: "smug" })
  const selected = minibarLine({ ...base, shown: waiting })

  if (selected.kind !== "waiting") throw new Error("Expected waiting request")
  expect(selected.request.session).toBe("ses_child")
})
