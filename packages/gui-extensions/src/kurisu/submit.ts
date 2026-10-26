import { createMemo, createSignal, type Accessor } from "solid-js"
import { createKeyed, type SetupContext } from "../sdk"
import {
  card,
  plan,
  resolveConfiguration,
  sameRunConfiguration,
  type Draft,
  type Pending,
  type ResolvedConfiguration,
  type RunCard,
} from "./agent"
import type { RunId, SubmitRequest } from "./contract"
import type definition from "./index"
import type { Target } from "./task"
import type { WindowState } from "./window"
import { readAgentPreferences } from "./agent-preference-reader"

/**
 * Agent-mode submission for one window: the configuration a new run would use, the task target, the persisted
 * unconfirmed submission and the send/retry operations. Every KURISU view of the window uses this one instance (the
 * panel, the Home dialog, and requests forwarded from the summonable companion), so there is a single path from input
 * to C's `submit`.
 */
export interface Submitter {
  /** The configuration the next new run would be created with, or why there is none. */
  readonly configuration: Accessor<ResolvedConfiguration>
  /** The shown run as the task card lists it. */
  readonly shown: Accessor<RunCard | undefined>
  /** Whether the next message continues the shown run or starts a new task. */
  readonly target: Accessor<Target>
  /**
   * Chooses the target of the next message.
   *
   * @param target - Continue or new.
   */
  setTarget(target: Target): void
  /** The submission whose reply was lost, if any. */
  readonly pending: Accessor<Pending | undefined>
  /**
   * Sends `text` as an Agent-mode submission to the target chosen in this window.
   *
   * @param text - The instruction.
   * @returns A message when it was not accepted, else undefined.
   */
  submit(text: string): Promise<string | undefined>
  /**
   * Sends `text` to an explicit task, as chosen in another window (the summonable companion).
   *
   * @param text - The instruction.
   * @param choice - Continue `run`, or a new task.
   * @returns A message when it was not accepted, and the run it went to when it was.
   */
  send(text: string, choice: Choice): Promise<Sent>
  /** Repeats the unconfirmed submission exactly. */
  retry(): Promise<string | undefined>
  /** Forgets the unconfirmed submission. */
  discard(): void
}

/** The task a submission goes to. */
export interface Choice {
  /** Continue a run, or start a new task. */
  readonly target: Target
  /** The run to continue. */
  readonly run: RunId | undefined
}

/** What sending gave. */
export interface Sent {
  /** Why it was not accepted; undefined when it was. */
  readonly message: string | undefined
  /** The run it went to, when accepted. */
  readonly run: RunId | undefined
}

/**
 * Creates the window's submitter. Call it once per window, in setup.
 *
 * @param ctx - The KURISU window context.
 * @param shared - The window's shared state (run selection).
 * @returns The submitter.
 */
export function createSubmitter(ctx: SetupContext<typeof definition>, shared: WindowState): Submitter {
  const kurisu = ctx.uses.kurisu
  const preferences = readAgentPreferences(ctx)
  const session = () => ctx.sessions.current()

  const server = () =>
    session()?.server ??
    ctx.servers
      .list()
      .map((id) => ctx.servers.get(id))
      .find((item) => item?.builtin)

  // The workspace a new task would use: the routed session's directory, else the server's default location.
  const location = () => {
    const directory = preferences.latest?.workspace ?? session()?.directory

    return directory ? { directory } : undefined
  }

  // Loads the location's config, which names the default model, agent and permissions. Again on reconnect or move.
  createKeyed(
    () => {
      const current = server()

      return current?.connected ? { data: current.data, ref: location() } : undefined
    },
    (target) =>
      void (async () => {
        if (!target.ref) await target.data.location.syncInfo()
        await target.data.location.config.sync(target.ref ?? target.data.location.default())
      })().catch(() => undefined),
    { equals: (a, b) => a.data === b.data && a.ref?.directory === b.ref?.directory },
  )

  const configuration = createMemo((): ResolvedConfiguration => {
    if (preferences.loading || preferences.latest === undefined) return { state: "loading" }

    if (preferences.latest === null) return { state: "missing", missing: "invalid" }
    const current = server()
    const ref = location()
    const workspace = ref?.directory ?? current?.data.location.info()?.directory

    return resolveConfiguration({
      server: current?.id,
      workspace,
      config: current?.connected
        ? current.data.location.config.list(ref ?? current.data.location.default())
        : undefined,
      environment: "local",
      override: preferences.latest,
    })
  })

  // The previous card is passed on so unchanged rows keep their identity (see `card`).
  const shown = createMemo((previous: RunCard | undefined) => {
    const snapshot = shared.run()

    return snapshot ? card(snapshot, previous) : undefined
  }, undefined)

  const [choice, setChoice] = createSignal<{ target: Target; revision: number }>()

  const target = (): Target => {
    const resolved = configuration()
    const previous = shared.run()

    if (previous && resolved.state === "ready" && !sameRunConfiguration(previous.requested, resolved.configuration))
      return "new"

    return choice()?.revision === (preferences.latest?.revision ?? 0)
      ? (choice()?.target ?? "continue")
      : (preferences.latest?.target ?? "continue")
  }

  const setTarget = (target: Target) => setChoice({ target, revision: preferences.latest?.revision ?? 0 })
  const pendingStore = ctx.stores.pending
  // The submission whose reply was lost. Stored, so a remount or reload keeps the same key and original target.
  const pending = () => pendingStore.value.submission ?? undefined

  // Sends a request and settles the pending record from the answer. A lost answer keeps it for an exact retry.
  const dispatch = async (
    live: Extract<ReturnType<typeof kurisu>, { status: "active" }>,
    request: SubmitRequest,
  ): Promise<Sent> => {
    try {
      const reply = await live.value.submit(request, { signal: ctx.signal })

      // Answered: either recorded (the coordinator owns it now) or refused before anything was recorded.
      pendingStore.set({ submission: null })

      if (reply.result === "rejected") return { message: ctx.t(`agent.rejected.${reply.reason}`), run: undefined }
      // A confirmed submission selects its run on purpose; a later message continues it.
      shared.select(reply.run)
      setChoice(undefined)

      return { message: reply.duplicate ? ctx.t("agent.duplicate") : undefined, run: reply.run }
    } catch {
      // The reply was lost or the window is closing. The request may be recorded: it stays pending.
      return { message: ctx.signal.aborted ? undefined : ctx.t("agent.lost"), run: undefined }
    }
  }

  const send = async (text: string, choice: Choice): Promise<Sent> => {
    const live = kurisu()

    if (live.status !== "active") return { message: ctx.t("connection.unavailable"), run: undefined }
    const selected = shared.run()

    const fetched =
      !pending() && choice.target === "continue" && choice.run && selected?.run !== choice.run
        ? await live.value.getExecution({ run: choice.run }, { signal: ctx.signal }).catch(() => undefined)
        : undefined

    const previous = fetched?.result === "available" ? fetched.snapshot : selected

    if (ctx.signal.aborted) return { message: undefined, run: undefined }

    const next = plan(
      pending(),
      text,
      (): Draft | undefined => {
        const resolved = configuration()

        // A continuation cannot carry new configuration. Changed selections always create a new task.
        const unchanged =
          previous &&
          previous.run === choice.run &&
          resolved.state === "ready" &&
          sameRunConfiguration(previous.requested, resolved.configuration)

        if (choice.target === "continue" && choice.run && unchanged)
          return { kind: "continue-run", instruction: text, run: choice.run }

        return resolved.state === "ready"
          ? { kind: "new-run", instruction: text, configuration: resolved.configuration }
          : undefined
      },
      () => crypto.randomUUID(),
    )

    if (next.kind === "unready") return { message: ctx.t("agent.configuration.unready"), run: undefined }

    if (next.kind === "blocked") return { message: ctx.t("agent.pending.blocked"), run: undefined }

    // Recorded before the call, so a reply lost to a crash or reload still leaves the identity to retry with.
    if (next.kind === "send") pendingStore.set({ submission: next.pending })

    return dispatch(live, next.request)
  }

  return {
    configuration,
    shown,
    target,
    setTarget: (next) => setTarget(next),
    pending,
    send,
    submit: async (text) => (await send(text, { target: target(), run: shown()?.run })).message,
    async retry() {
      const live = kurisu()
      const current = pending()

      if (live.status !== "active") return ctx.t("connection.unavailable")

      return current ? (await dispatch(live, current.request)).message : undefined
    },
    discard: () => pendingStore.set({ submission: null }),
  }
}
