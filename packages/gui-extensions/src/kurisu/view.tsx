import { Button } from "@opencode/ui/button"
import { SegmentedControl, SegmentedControlItem } from "@opencode/ui/segmented-control"
import { Spinner } from "@opencode/ui/spinner"
import { Textarea } from "@opencode/ui/textarea"
import { createMemo, createSignal, Match, onCleanup, Show, Switch } from "solid-js"
import { createKeyed, createLatest, useExtension, type SessionRef } from "../sdk"
import { card, mood, openedFor, plan, resolveConfiguration, type Draft, type OpenedReport, type ResolvedConfiguration, type RunCard } from "./agent"
import type { ActivityLine } from "./activity"
import type { Blips } from "./audio/blips"
import { available, parse, type Available } from "./commands"
import { Dialogue } from "./dialogue"
import type definition from "./index"
import type { Connection, DialogueEntry, Expression, Mode } from "./model"
import { bundledPack, type Pack } from "./pack"
import { Portrait } from "./portrait"
import { OperationKey, type SubmitRequest } from "./contract"
import { AgentBar, TaskCard, type ReportPane, type Target } from "./task"
import { effective, Presentation, requested, type Reveal } from "./presentation"
import type { WindowState } from "./window"

/** What `Stage` renders. Every field is plain data or a callback, so stories render it without a coordinator. */
export interface StageProps {
  /** The character's display name. */
  readonly name: string
  /** The unsent input. */
  readonly draft: string
  /**
   * Replaces the unsent input.
   *
   * @param text - The new draft.
   */
  onDraft(text: string): void
  /** The character pack whose images the portrait shows. */
  readonly pack: Pack
  /** Whether the coordinator answers; see `Connection`. */
  readonly connection: Connection
  /** The mode that receives the next submission; undefined until the coordinator reports it. */
  readonly mode: Mode | undefined
  /** A mode change is being saved. */
  readonly switching: boolean
  /** Conversation history, oldest first. Empty shows the empty state. */
  readonly dialogue: readonly DialogueEntry[]
  /** The run shown, from C's snapshot; undefined before any run exists. */
  readonly run: RunCard | undefined
  /** Agent-mode controls; undefined outside Agent mode. */
  readonly agent:
    | {
        /** New task or continuation. */
        readonly target: Target
        /** The configuration a new task would use. */
        readonly configuration: ResolvedConfiguration
        /**
         * Selects new task or continuation.
         *
         * @param target - The selection.
         */
        onTarget(target: Target): void
      }
    | undefined
  /** The routed session's id, so a pending request there can say it is shown there. */
  readonly currentSession: string | undefined
  /** A stop action is being recorded. */
  readonly stopping: boolean
  /** Records a stop action for the run's latest submission; undefined while nothing can answer it. */
  readonly onInterrupt: (() => void) | undefined
  /** The task card's report area. */
  readonly report: ReportPane
  /** The routed session when it is the run's own, for opening changed files. */
  readonly runSession: SessionRef | undefined
  /** Shows or hides the report; undefined while nothing can answer it. */
  readonly onReport: (() => void) | undefined
  /** Fetches the newest report version. */
  onRefreshReport(): void
  /** The shown run's activity lines, oldest first. */
  readonly activity: readonly ActivityLine[]
  /** The expression the run's facts suggest while no dialogue is revealing (see `mood`). */
  readonly mood: Expression | undefined
  /** The text of a submission whose reply was lost, if any. */
  readonly pending: string | undefined
  /**
   * Sends the unconfirmed submission again with its original key and target.
   *
   * @returns A message to show, or undefined.
   */
  onRetryPending(): Promise<string | undefined>
  /** Forgets the unconfirmed submission; if it was recorded, it still runs. */
  onDiscardPending(): void
  /** The character is generating a response. */
  readonly generating: boolean
  /** A message for the last failed action, shown until the next attempt. */
  readonly error: string | undefined
  /** The presentation the user chose for the current mode. */
  readonly presentation: Presentation
  /** A working voice is configured; without one, Full Voice falls back to Visual Novel and says so. */
  readonly voice: boolean
  /** Visual Novel reveal style. */
  readonly reveal: Reveal
  /** Sound is muted. */
  readonly muted: boolean
  /** The user asked for reduced motion. */
  readonly reducedMotion: boolean
  /** The window's blip player. */
  readonly blips: Blips
  /**
   * Sends ordinary text to the selected operation and resolves with a message when it was not accepted (the draft is
   * then kept), or undefined when it was. Undefined while no operation can receive it; text then gets an explanation
   * instead of a send, while KURISU commands still work.
   */
  readonly onSubmit: ((text: string) => Promise<string | undefined>) | undefined
  /**
   * Selects the mode for the next submission.
   *
   * @param mode - The selected mode.
   */
  onMode(mode: Mode): void
  /**
   * Selects the presentation for the current mode.
   *
   * @param presentation - The selected presentation.
   */
  onPresentation(presentation: Presentation): void
  /**
   * Mutes or unmutes sound.
   *
   * @param muted - The new state.
   */
  onMuted(muted: boolean): void
  /**
   * Runs one of KURISU input's commands.
   *
   * @param name - The command.
   * @param argument - Text after the command name.
   * @returns A message to show, or undefined.
   */
  onCommand(name: Available, argument: string): string | undefined
}

/** The character view's layout: portrait, dialogue, task summary and input, for any connection state. */
export function Stage(props: StageProps) {
  const ctx = useExtension<typeof definition>()
  const draft = () => props.draft
  const setDraft = (text: string) => props.onDraft(text)
  const [notice, setNotice] = createSignal<string>()
  // The expression of the segment being revealed, while one is.
  const [revealing, setRevealing] = createSignal<Expression>()
  // A send is in flight: one click submits once, and the button stays off until the coordinator answers.
  const [sending, setSending] = createSignal(false)

  const shown = createMemo(() => effective(props.presentation, props.voice))

  // The portrait follows the segment being revealed, else the newest character segment, else the pack's fallback.
  const expression = createMemo((): Expression => {
    const current = revealing()

    if (current) return current

    // The moment a message is sent, and while the agent works, she is visibly thinking: no model call needed.
    if (sending()) return "thinking"

    if (props.mood) return props.mood
    const last = props.dialogue.findLast((entry) => entry.kind === "character")

    return last?.kind === "character" ? (last.segments.at(-1)?.expression ?? props.pack.fallback) : props.pack.fallback
  })

  const ready = () => props.connection === "ready"
  const parsed = createMemo(() => parse(draft()))

  const canSend = () => {
    if (draft().trim() === "") return false

    if (parsed().kind !== "text") return true

    return ready() && !!props.onSubmit && !props.generating && !sending()
  }

  const submit = async () => {
    const line = parsed()

    if (draft().trim() === "") return

    if (line.kind === "command") {
      setNotice(props.onCommand(line.name, line.argument))
      setDraft("")

      return
    }

    if (line.kind === "pending") {
      setNotice(ctx.t("command.pending", { name: line.name }))
      setDraft("")

      return
    }

    if (line.kind === "unknown") {
      setNotice(ctx.t("command.unknown", { name: line.name }))

      return
    }

    const send = props.onSubmit

    if (!send || !canSend()) {
      setNotice(ctx.t("input.unconnected"))

      return
    }

    setNotice(undefined)
    setSending(true)
    const sent = line.text

    try {
      const refused = await send(sent)

      // The draft goes only when this exact text was accepted; a refusal keeps it for an edit or a retry.
      if (refused === undefined && draft().trim() === sent) setDraft("")
      setNotice(refused)
    } finally {
      setSending(false)
    }
  }

  return (
    <div
      class="flex h-full min-h-0 w-full flex-1 flex-col self-stretch bg-v2-background-bg-base text-v2-text-text-base"
      data-component="kurisu"
    >
      <header class="flex shrink-0 items-center gap-3 border-b border-v2-border-border-muted px-4 py-3">
        <Show when={props.pack} keyed>
          {(pack) => (
            <Portrait
              pack={pack}
              expression={expression()}
              name={props.name}
              label={ctx.t("portrait", { name: props.name, expression: ctx.t(`expression.${expression()}`) })}
            />
          )}
        </Show>
        <div class="flex min-w-0 flex-1 flex-col">
          <h2 class="truncate text-14-medium">{props.name}</h2>
          <span class="text-12-regular text-v2-text-text-muted">{ctx.t(`expression.${expression()}`)}</span>
        </div>
        <SegmentedControl
          value={props.presentation}
          aria-label={ctx.t("presentation.label")}
          onChange={(value) => {
            if (value === "silent" || value === "vn" || value === "voice") props.onPresentation(value)
          }}
        >
          <SegmentedControlItem value="silent">{ctx.t("presentation.silent")}</SegmentedControlItem>
          <SegmentedControlItem value="vn" aria-label={ctx.t("presentation.vn")} title={ctx.t("presentation.vn")}>
            {ctx.t("presentation.vn.short")}
          </SegmentedControlItem>
          <SegmentedControlItem value="voice">{ctx.t("presentation.voice")}</SegmentedControlItem>
        </SegmentedControl>
        <Button
          size="small"
          variant="ghost"
          aria-pressed={props.muted}
          disabled={shown().presentation === "silent"}
          onClick={() => {
            if (!props.muted) props.blips.stop()
            props.onMuted(!props.muted)
          }}
        >
          {props.muted ? ctx.t("audio.unmute") : ctx.t("audio.mute")}
        </Button>
      </header>

      <Show when={shown().fallback}>
        <p class="shrink-0 px-4 pt-2 text-12-regular text-v2-text-text-muted" role="status">
          {ctx.t("presentation.fallback")}
        </p>
      </Show>

      <Switch>
        <Match when={props.connection === "loading"}>
          <p class="flex shrink-0 items-center gap-2 px-4 py-2 text-12-regular text-v2-text-text-muted" role="status">
            <Spinner class="size-3.5 text-v2-icon-icon-muted" />
            {ctx.t("connection.loading")}
          </p>
        </Match>
        <Match when={props.connection === "reconnecting"}>
          <p class="flex shrink-0 items-center gap-2 px-4 py-2 text-12-regular text-v2-text-text-muted" role="status">
            <Spinner class="size-3.5 text-v2-icon-icon-muted" />
            {ctx.t("connection.reconnecting")}
          </p>
        </Match>
        <Match when={props.connection === "unavailable"}>
          <p class="shrink-0 px-4 py-2 text-12-regular text-text-danger-base" role="alert">
            {ctx.t("connection.unavailable")}
          </p>
        </Match>
        <Match when={props.connection === "error"}>
          <p class="shrink-0 px-4 py-2 text-12-regular text-text-danger-base" role="alert">
            {ctx.t("connection.error")}
          </p>
        </Match>
      </Switch>

      <Show when={props.run}>
        {(run) => (
          <TaskCard
            run={run()}
            currentSession={props.currentSession}
            stopping={props.stopping}
            onInterrupt={props.onInterrupt}
            report={props.report}
            session={props.runSession}
            onReport={props.onReport}
            onRefreshReport={() => props.onRefreshReport()}
            activity={props.activity}
          />
        )}
      </Show>

      <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3" role="log" aria-label={ctx.t("log")}>
        <Show when={props.dialogue.length === 0}>
          <p class="m-auto text-center text-13-regular text-v2-text-text-muted">{ctx.t("empty")}</p>
        </Show>
        {/* Always mounted: what it holds at mount is history, so the first reply of an empty conversation still reveals. */}
        <Dialogue
          entries={props.dialogue}
          name={props.name}
          presentation={shown().presentation}
          reveal={props.reveal}
          reducedMotion={props.reducedMotion}
          blips={props.blips}
          onExpression={setRevealing}
        />
        <Show when={props.generating}>
          <p class="flex items-center gap-2 text-12-regular text-v2-text-text-muted" role="status">
            <Spinner class="size-3.5 text-v2-icon-icon-muted" />
            {ctx.t("generating", { name: props.name })}
          </p>
        </Show>
      </div>

      <form
        class="flex shrink-0 flex-col gap-2 border-t border-v2-border-border-muted px-4 py-3"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <div class="flex items-center justify-between gap-2">
          <SegmentedControl
            value={props.mode ?? null}
            disabled={!ready() || props.switching}
            aria-label={ctx.t("mode.label")}
            onChange={(value) => {
              if (value === "chat" || value === "agent") props.onMode(value)
            }}
          >
            <SegmentedControlItem value="chat">{ctx.t("mode.chat")}</SegmentedControlItem>
            <SegmentedControlItem value="agent">{ctx.t("mode.agent")}</SegmentedControlItem>
          </SegmentedControl>
          <Show when={props.mode}>
            {(mode) => (
              <span class="truncate text-12-regular text-v2-text-text-muted">{ctx.t(`mode.${mode()}.hint`)}</span>
            )}
          </Show>
        </div>
        <Show when={props.mode === "agent" ? props.agent : undefined}>
          {(agent) => (
            <AgentBar
              run={props.run}
              target={agent().target}
              configuration={agent().configuration}
              onTarget={(target) => agent().onTarget(target)}
            />
          )}
        </Show>
        <Show when={props.pending}>
          {(text) => (
            <div class="flex flex-col gap-1 rounded-[4px] border border-v2-border-border-base px-2 py-1.5" role="status">
              <span class="text-12-regular">{ctx.t("agent.pending", { text: text() })}</span>
              <div class="flex gap-2">
                <Button
                  size="small"
                  variant="neutral"
                  disabled={sending()}
                  onClick={async () => {
                    setSending(true)

                    try {
                      setNotice(await props.onRetryPending())
                    } finally {
                      setSending(false)
                    }
                  }}
                >
                  {ctx.t("agent.pending.retry")}
                </Button>
                <Button size="small" variant="ghost" disabled={sending()} onClick={() => props.onDiscardPending()}>
                  {ctx.t("agent.pending.discard")}
                </Button>
              </div>
            </div>
          )}
        </Show>
        <Show when={props.error}>
          {(error) => (
            <p class="text-12-regular text-text-danger-base" role="alert">
              {error()}
            </p>
          )}
        </Show>
        <Show when={notice()}>
          {(message) => (
            <p class="whitespace-pre-wrap text-12-regular text-v2-text-text-muted" role="status">
              {message()}
            </p>
          )}
        </Show>
        <Textarea
          class="!w-full"
          rows={2}
          value={draft()}
          placeholder={ctx.t(props.mode === "agent" ? "input.placeholder.agent" : "input.placeholder.chat")}
          aria-label={ctx.t("input.label")}
          onInput={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            // Enter sends, Shift+Enter adds a line; composition (IME) input keeps Enter for itself.
            if (event.key !== "Enter" || event.shiftKey || event.isComposing) return
            event.preventDefault()
            void submit()
          }}
        />
        <div class="flex items-center justify-between gap-2">
          <span class="text-12-regular text-v2-text-text-muted">
            {props.onSubmit ? ctx.t("input.hint") : ctx.t("input.commandsOnly")}
          </span>
          <Button type="submit" variant="submit" size="small" disabled={!canSend()}>
            {ctx.t("input.send")}
          </Button>
        </div>
      </form>
    </div>
  )
}

/**
 * The character view as the panel and the Home dialog show it. It reads the mode from the main-side coordinator and
 * shows an honest state while that coordinator loads, restarts or is absent. Agent mode submits through C's execution
 * contract and shows its snapshots; conversation waits for B's character runtime, so its text is not sent yet.
 */
export default function View(props: {
  /** State every KURISU view in this window shares: the chosen mode and the sound owner. */
  shared: WindowState
}) {
  const ctx = useExtension<typeof definition>()
  const kurisu = ctx.uses.kurisu
  const prefs = ctx.stores.presentation
  const remote = createLatest(kurisu, (client, signal) => client.mode({ signal }))
  const [switching, setSwitching] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const pack = bundledPack()
  // A stable empty history, so the log never sees a new array on each read.
  const history: readonly DialogueEntry[] = []

  // Reduced motion follows the system setting live; the listener goes with the view.
  const motion = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")
  const [reducedMotion, setReducedMotion] = createSignal(motion?.matches === true)
  const onMotion = (event: MediaQueryListEvent) => setReducedMotion(event.matches)

  motion?.addEventListener("change", onMotion)
  onCleanup(() => motion?.removeEventListener("change", onMotion))

  const mode = () => props.shared.chosen() ?? remote.latest

  const connection = (): Connection => {
    const live = kurisu()

    if (live.status === "pending") return "loading"

    if (live.status === "inactive") return live.reason === "restarting" ? "reconnecting" : "unavailable"

    if (remote.latest !== undefined) return "ready"

    return remote.error === undefined ? "loading" : "error"
  }

  const select = async (next: Mode) => {
    const live = kurisu()

    if (live.status !== "active") {
      setError(ctx.t("connection.unavailable"))

      return
    }

    setError(undefined)
    props.shared.choose(next)
    setSwitching(true)

    try {
      await live.value.setMode(next, { signal: ctx.signal })
    } catch {
      if (ctx.signal.aborted) return
      props.shared.choose(undefined)
      setError(ctx.t("mode.failed"))
    } finally {
      if (!ctx.signal.aborted) setSwitching(false)
    }
  }

  const present = (next: Presentation) => {
    const current = mode() ?? "chat"

    // Switching presentation reuses the dialogue on screen; sound that no longer fits stops at once.
    if (next === "silent") props.shared.blips.stop()
    void prefs.update((draft) => {
      draft[current] = next
    })
  }

  const run = (name: Available, argument: string): string | undefined => {
    if (name === "chat" || name === "agent") {
      if (connection() !== "ready") return ctx.t("connection.unavailable")
      void select(name)

      return ctx.t(`command.mode.${name}`)
    }

    if (name === "presentation") {
      const value = argument === "" ? undefined : Presentation.literals.find((item) => item === argument)

      if (!value) return ctx.t("command.presentation.usage")
      present(value)

      return ctx.t("command.presentation.set", { name: ctx.t(`presentation.${value}`) })
    }

    if (name === "settings") {
      ctx.layout.settings("kurisu")

      return undefined
    }

    return ctx.t("command.help", { commands: available.map((item) => `/${item}`).join("  ") })
  }

  // Agent mode -------------------------------------------------------------------------------------------------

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
    const snapshot = props.shared.run()

    return snapshot ? card(snapshot, previous) : undefined
  }, undefined)

  const [target, setTarget] = createSignal<Target>("continue")
  const [stopping, setStopping] = createSignal(false)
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
      props.shared.select(reply.run)
      setTarget("continue")

      return reply.duplicate ? ctx.t("agent.duplicate") : undefined
    } catch {
      // The reply was lost or the window is closing. The request may be recorded: it stays pending.
      return ctx.signal.aborted ? undefined : ctx.t("agent.lost")
    }
  }

  const submitAgent = async (text: string): Promise<string | undefined> => {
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
  }

  const retryPending = async (): Promise<string | undefined> => {
    const live = kurisu()
    const current = pending()

    if (live.status !== "active") return ctx.t("connection.unavailable")

    return current ? dispatch(live, current.request) : undefined
  }

  // The report the user opened, bound to the run and submission it belongs to (see `openedFor`).
  const [opened, setOpened] = createSignal<OpenedReport<ReportPane>>()

  const pane = (): ReportPane => openedFor(opened(), shown()) ?? { state: "hidden" }

  const fetchReport = async () => {
    const live = kurisu()
    const run = shown()

    if (live.status !== "active" || !run) return

    const key = { run: run.run, submission: run.submission }

    // A late answer for another run or submission is dropped.
    const settle = (value: ReportPane) =>
      setOpened((current) =>
        current && current.run === key.run && current.submission === key.submission ? { ...key, value } : current,
      )

    setOpened({ ...key, value: { state: "loading" } })

    try {
      const reply = await live.value.getReport({ run: key.run, submission: key.submission }, { signal: ctx.signal })

      if (reply.result === "available") settle({ state: "shown", report: reply.report })
      else if (reply.result === "pending") settle({ state: "message", text: ctx.t("report.pending") })
      else settle({ state: "message", text: ctx.t(`report.unavailable.${reply.reason}`) })
    } catch {
      if (!ctx.signal.aborted) settle({ state: "message", text: ctx.t("report.lost") })
    }
  }

  const toggleReport = () => {
    if (pane().state === "hidden") return void fetchReport()
    setOpened(undefined)
  }

  // Changed files open in the run's own session only, and only while it is the one on screen.
  const runSession = () => {
    const current = session()

    return current && current.id === shown()?.session?.session ? current : undefined
  }

  const interrupt = async () => {
    const live = kurisu()
    const run = shown()

    if (live.status !== "active" || !run?.submission) return
    // The stop key lives in window state, so a retry after the view remounts repeats the same stop action.
    const previous = props.shared.stop.current
    const key = previous && previous.submission === run.submission ? previous.key : crypto.randomUUID()

    props.shared.stop.current = { submission: run.submission, key }
    setError(undefined)
    setStopping(true)

    try {
      const reply = await live.value.interrupt(
        { run: run.run, submission: run.submission, operationKey: OperationKey.make(key) },
        { signal: ctx.signal },
      )

      if (reply.result === "rejected") setError(ctx.t(`run.stop.rejected.${reply.reason}`))
    } catch {
      if (!ctx.signal.aborted) setError(ctx.t("run.stop.lost"))
    } finally {
      if (!ctx.signal.aborted) setStopping(false)
    }
  }

  return (
    <Stage
      name={pack.name ?? ctx.t("character.name")}
      draft={props.shared.draft()}
      onDraft={props.shared.setDraft}
      pack={pack}
      connection={connection()}
      mode={mode()}
      switching={switching()}
      dialogue={history}
      run={shown()}
      agent={{
        get target() {
          return shown() ? target() : "new"
        },
        get configuration() {
          return configuration()
        },
        onTarget: setTarget,
      }}
      currentSession={session()?.id}
      stopping={stopping()}
      onInterrupt={kurisu().status === "active" ? () => void interrupt() : undefined}
      report={pane()}
      runSession={runSession()}
      onReport={kurisu().status === "active" ? toggleReport : undefined}
      onRefreshReport={() => void fetchReport()}
      activity={props.shared.activity()}
      mood={mood(shown())}
      pending={pending()?.text}
      onRetryPending={retryPending}
      onDiscardPending={() => pendingStore.set({ submission: null })}
      generating={false}
      error={error()}
      presentation={requested(prefs.value, mode())}
      voice={false}
      reveal={prefs.value.reveal}
      muted={prefs.value.muted}
      reducedMotion={reducedMotion()}
      blips={props.shared.blips}
      onSubmit={mode() === "agent" && connection() === "ready" ? submitAgent : undefined}
      onMode={(next) => void select(next)}
      onPresentation={present}
      onMuted={(muted) =>
        void prefs.update((draft) => {
          draft.muted = muted
        })
      }
      onCommand={run}
    />
  )
}
