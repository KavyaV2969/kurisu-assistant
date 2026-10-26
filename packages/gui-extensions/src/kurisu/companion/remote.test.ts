import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { createRoot } from "solid-js"
import type { IpcClient, Live } from "../../sdk/core"
import { Pending } from "../agent"
import { RunId, type AgentPreferences } from "../contract"
import type { WindowState } from "../window"
import type { KurisuCompanion, LauncherReply, LauncherSubmission } from "./contract"
import { createRemoteSubmitter } from "./remote"

type Companion = IpcClient<typeof KurisuCompanion.spec>

const run = RunId.make("krn_01")

// A companion window's submitter, with a stand-in Ipc client that records what it was asked to send.
const setup = (answer: (submission: LauncherSubmission) => Promise<LauncherReply>, pendingText?: string, preferences?: AgentPreferences) => {
  const sent: LauncherSubmission[] = []
  const selected: string[] = []

  const store = {
    value: {
      submission: pendingText
        ? Schema.decodeUnknownSync(Pending)({
            text: pendingText,
            request: { kind: "continue-run", submissionKey: "key-1", run, instruction: pendingText, context: [] },
          })
        : null,
    },
    ready: () => true,
    update: () => undefined,
    set(next: { readonly submission: Pending | null }) {
      store.value = next
    },
  }

  const client = {
    submit: (submission: LauncherSubmission) => {
      sent.push(submission)

      return answer(submission)
    },
    state: () => undefined,
  }

  // SAFETY: the remote submitter calls only `submit` and `state` on the client and `run`/`select` on the window state.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
  const live = { status: "active", value: client as unknown as Companion, generation: 1 } as const satisfies Live<Companion>
  // SAFETY: the remote submitter reads only `run` and calls only `select` on the window state.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
  const shared = { run: () => undefined, select: (id: string) => void selected.push(id) } as unknown as WindowState

  const submitter = createRoot(() =>
    createRemoteSubmitter({
      companion: () => live,
      preferences: () => preferences,
      shared,
      pending: store,
      signal: new AbortController().signal,
      t: (key) => key,
    }),
  )

  return { submitter, sent, selected, store }
}

describe("remote submitter", () => {
  test("a per-send target overrides the saved default for just that message", async () => {
    const { submitter, sent } = setup(async () => ({ message: null, run }), undefined, { target: "new", permissions: "ask", revision: 1 })

    await submitter.submit("first")
    submitter.setTarget("continue")
    await submitter.submit("second")
    await submitter.submit("third")
    expect(sent.map((request) => request.target)).toEqual(["new", "continue", "new"])
  })

  test("sends the task chosen in the companion and selects the run the app window confirmed", async () => {
    const { submitter, sent, selected } = setup(async () => ({ message: null, run }))

    submitter.setTarget("new")
    expect(await submitter.submit("check the build")).toBeUndefined()
    expect(sent).toEqual([{ text: "check the build", target: "new", run: undefined }])
    expect(selected).toEqual([run])
    expect(submitter.target()).toBe("continue")
  })

  test("a refusal keeps the selection and says why", async () => {
    const { submitter, selected } = setup(async () => ({ message: "agent.configuration.unready", run: null }))

    expect(await submitter.submit("x")).toBe("agent.configuration.unready")
    expect(selected).toEqual([])
  })

  test("a lost answer selects nothing and explains", async () => {
    const { submitter, selected } = setup(async () => {
      throw new Error("lost")
    })

    expect(await submitter.submit("x")).toBe("companion.launcher.noAnswer")
    expect(selected).toEqual([])
  })

  test("after a lost answer, a retry from another window repeats the same text, so no fresh task is created", async () => {
    // The app window recorded the unconfirmed submission in the global store before its answer was lost.
    const other = setup(async () => ({ message: null, run }), "fix the failing tests")

    expect(other.submitter.pending()?.text).toBe("fix the failing tests")
    expect(await other.submitter.retry()).toBeUndefined()
    expect(other.sent.map((item) => item.text)).toEqual(["fix the failing tests"])
  })

  test("discarding clears the shared unconfirmed submission", () => {
    const { submitter, store } = setup(async () => ({ message: null, run }), "x")

    submitter.discard()
    expect(store.value.submission).toBeNull()
  })

  test("without a reported configuration it reads as loading", () => {
    const { submitter } = setup(async () => ({ message: null, run }))

    expect(submitter.configuration()).toEqual({ state: "loading" })
  })
})
