import { createMemo, createSignal, type Accessor } from "solid-js"
import { createKeyed, type SetupContext } from "../sdk"
import { card, plan, resolveConfiguration, type Draft, type Pending, type ResolvedConfiguration, type RunCard } from "./agent"
import type { SubmitRequest } from "./contract"
import type definition from "./index"
import type { Target } from "./task"
import type { WindowState } from "./window"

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
   * Sends `text` as an Agent-mode submission.
   *
   * @param text - The instruction.
   * @returns A message when it was not accepted, else undefined.
   */
  submit(text: string): Promise<string | undefined>
  /** Repeats the unconfirmed submission exactly. */
  retry(): Promise<string | undefined>
  /** Forgets the unconfirmed submission. */
  discard(): void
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
  const session = () => ctx.sessions.current()
  const server = () => session()?.server ?? ctx.servers.list().map((id) => ctx.servers.get(id)).find((item) => item?.builtin)

  // The workspace a new task would use: the routed session's directory, else the server's default location.
  const location = () => {
    const directory = session()?.directory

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
    const current = server()
    const ref = location()
    const workspace = ref?.directory ?? current?.data.location.info()?.directory

    return resolveConfiguration({
      server: current?.id,
      workspace,
      config: current?.connected ? current.data.location.config.list(ref ?? current.data.location.default()) : undefined,
      environment: "local",
    })
  })

  // The previous card is passed on so unchanged rows keep their identity (see `card`).
  const shown = createMemo((previous: RunCard | undefined) => {
    const snapshot = shared.run()

    return snapshot ? card(snapshot, previous) : undefined
  }, undefined)

  const [target, setTarget] = createSignal<Target>("continue")
  const pendingStore = ctx.stores.pending
  // The submission whose reply was lost. Stored, so a remount or reload keeps the same key and original target.
  const pending = () => pendingStore.value.submission ?? undefined

  // Sends a request and settles the pending record from the answer. A lost answer keeps it for an exact retry.
  const dispatch = async (live: Extract<ReturnType<typeof kurisu>, { status: "active" }>, request: SubmitRequest) => {
    try {
      const reply = await live.value.submit(request, { signal: ctx.signal })

      // Answered: either recorded (the coordinator owns it now) or refused before anything was recorded.
      pendingStore.set({ submission: null })

      if (reply.result === "rejected") return ctx.t(`agent.rejected.${reply.reason}`)
      // A confirmed submission selects its run on purpose; a later message continues it.
      shared.select(reply.run)
      setTarget("continue")

      return reply.duplicate ? ctx.t("agent.duplicate") : undefined
    } catch {
      // The reply was lost or the window is closing. The request may be recorded: it stays pending.
      return ctx.signal.aborted ? undefined : ctx.t("agent.lost")
    }
  }

  return {
    configuration,
    shown,
    target,
    setTarget: (next) => setTarget(next),
    pending,
    async submit(text) {
      const live = kurisu()

      if (live.status !== "active") return ctx.t("connection.unavailable")

      const next = plan(
        pending(),
        text,
        (): Draft | undefined => {
          const run = shown()
          const resolved = configuration()

          if (target() === "continue" && run) return { kind: "continue-run", instruction: text, run: run.run }

          return resolved.state === "ready"
            ? { kind: "new-run", instruction: text, configuration: resolved.configuration }
            : undefined
        },
        () => crypto.randomUUID(),
      )

      if (next.kind === "unready") return ctx.t("agent.configuration.unready")

      if (next.kind === "blocked") return ctx.t("agent.pending.blocked")

      // Recorded before the call, so a reply lost to a crash or reload still leaves the identity to retry with.
      if (next.kind === "send") pendingStore.set({ submission: next.pending })

      return dispatch(live, next.request)
    },
    async retry() {
      const live = kurisu()
      const current = pending()

      if (live.status !== "active") return ctx.t("connection.unavailable")

      return current ? dispatch(live, current.request) : undefined
    },
    discard: () => pendingStore.set({ submission: null }),
  }
}
