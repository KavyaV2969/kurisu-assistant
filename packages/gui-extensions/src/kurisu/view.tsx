import { Button } from "@opencode/ui/button"
import { SegmentedControl, SegmentedControlItem } from "@opencode/ui/segmented-control"
import { Spinner } from "@opencode/ui/spinner"
import { Textarea } from "@opencode/ui/textarea"
import { createMemo, createSignal, For, Match, onCleanup, onMount, Show, Switch, type JSX } from "solid-js"
import { createKeyed, createLatest, useExtension, type SessionRef } from "../sdk"
import { mood, openedFor, type OpenedReport, type ResolvedConfiguration, type RunCard } from "./agent"
import type { ActivityLine } from "./activity"
import type { Blips } from "./audio/blips"
import { available, parse, type Available } from "./commands"
import { presenceOf, type Presence } from "./companion/states"
import { Dialogue } from "./dialogue"
import type definition from "./index"
import type { Connection, DialogueEntry, Expression, Mode } from "./model"
import type { Chat } from "./chat"
import type { Pack } from "./pack"
import { Portrait } from "./portrait"
import { OperationKey, type CharacterConversationSummary, type CharacterNarration } from "./contract"
import { AgentBar, TaskCard, type NarrationPane, type ReportPane, type Target } from "./task"
import { effective, Presentation, requested, type Reveal } from "./presentation"
import type { Submitter } from "./submit"
import { TaskPicker } from "./task-picker"
import { trackTasks } from "./tasks"
import type { WindowState } from "./window"

/** What `Stage` renders. Every field is plain data or a callback, so stories render it without a coordinator. */
export interface StageProps {
  /**
   * `panel` (default): the side panel and Home dialog. `companion`: the summonable companion's expanded window, with a
   * large portrait on the left and the conversation, task and input on the right (SPEC.md §3.5).
   */
  readonly layout?: "panel" | "companion"
  /** The companion header's context line, e.g. "OpenCode · project". */
  readonly title?: string
  /** Controls in the companion header (technical details, collapse, hide). */
  readonly actions?: JSX.Element
  /** Opens a request's own session in OpenCode (see `TaskCard`). */
  readonly onOpenSession?: (server: string, session: string) => Promise<string | undefined>
  /** Chooses which task is shown (see `TaskPicker`); shown above the task card when given. */
  readonly taskPicker?: JSX.Element
  /** The status dot on the portrait; undefined where no companion reports the character's state. */
  readonly presence?: Presence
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
  /**
   * The matching final explanation for the shown task, or undefined while the foreground target owns another task.
   * Facts stay visible independently: a missing or failed explanation never hides the report or its requests.
   */
  readonly narration: NarrationPane | undefined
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
  /** Conversation-mode state and controls; history entries are `dialogue`. */
  readonly character: {
    /** Bounded summaries from main. */
    readonly conversations: readonly CharacterConversationSummary[]
    /** Main-owned selected conversation. */
    readonly active: string | undefined
    /** Main could see ownerless pending work but could not write its settlement. */
    readonly degraded: boolean
    /** The one entry this view may reveal and play. */
    readonly fresh: string | undefined
    /** An older page can be fetched. */
    readonly hasEarlier: boolean
    /** That page is loading. */
    readonly loadingEarlier: boolean
    /** The reading window is detached from the newest page. */
    readonly hasLatest: boolean
    /** The data URL for one expression of the selected pack. */
    asset(expression: Expression): string | undefined
    /** That expression's image failed to decode here. */
    failed(expression: Expression): boolean
    /** Asks main for one expression's image. */
    ensure(expression: Expression): void
    /** Records a decode failure. */
    onAssetFailed(expression: Expression): void
    /**
     * Selects a conversation.
     *
     * @param conversation - Its id.
     */
    onSelect(conversation: string): void
    /** Creates and selects a conversation. */
    onNew(): void
    /**
     * Deletes a conversation.
     *
     * @param conversation - Its id.
     */
    onDelete(conversation: string): void
    /** Fetches the preceding page. */
    onEarlier(): void
    /** Returns to the newest page. */
    onLatest(): void
  }
  /** A send whose admission reply was lost, kept for an exact retry. */
  readonly chatPending: string | undefined
  /** Repeats the lost chat send with its original key. */
  onRetryChat(): Promise<string | undefined>
  /** Forgets the lost chat send. */
  onDiscardChat(): void
  /** Stops the active conversation's response; undefined while nothing can answer it. */
  readonly onStopResponse: (() => void) | undefined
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
  // Fresh narration reveals through the same portrait path, without sharing a chat reveal's lifecycle.
  const [narrationRevealing, setNarrationRevealing] = createSignal<Expression>()
  // A send is in flight: one click submits once, and the button stays off until the coordinator answers.
  const [sending, setSending] = createSignal(false)
  // The conversation whose Delete was clicked once and now waits for a second click.
  const [confirming, setConfirming] = createSignal<string>()

  const shown = createMemo(() => effective(props.presentation, props.voice))

  // The portrait follows the segment being revealed, else the newest character segment, else the pack's fallback.
  const expression = createMemo((): Expression => {
    const current = revealing() ?? narrationRevealing()

    if (current) return current

    // The moment a message is sent, and while the agent works, she is visibly thinking: no model call needed.
    if (sending()) return "thinking"

    if (props.mood) return props.mood

    const last = props.dialogue.findLast(
      (entry) => entry.kind === "character" && entry.current !== false && entry.legacy !== true,
    )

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

  const portrait = (size: "small" | "large") => (
    <Show when={props.pack} keyed>
      {(pack) => (
        <Portrait
          pack={pack}
          size={size}
          expression={expression()}
          name={props.name}
          label={ctx.t("portrait", { name: props.name, expression: ctx.t(`expression.${expression()}`) })}
          asset={(value) => props.character.asset(value)}
          failed={(value) => props.character.failed(value)}
          ensure={(value) => props.character.ensure(value)}
          onFailed={(value) => props.character.onAssetFailed(value)}
          beats={shown().presentation === "vn" ? (listener) => props.blips.onBeat(listener) : undefined}
          presence={props.presence}
        />
      )}
    </Show>
  )

  // In Agent mode with a task, her account of the task is the main content; the conversation log stays mounted but
  // hidden, since its reveal state must survive switching back.
  const agentMain = () => props.mode === "agent" && props.run !== undefined

  // The log follows the newest line (a reply, a typewriter reveal) while the reader is at its bottom; scrolling up to
  // read stops following until they return.
  let log: HTMLDivElement | undefined
  let following = true

  onMount(() => {
    const element = log

    if (!element) return

    const follow = () => {
      if (following) element.scrollTop = element.scrollHeight
    }

    const observer = new MutationObserver(follow)

    observer.observe(element, { childList: true, subtree: true, characterData: true })
    follow()
    onCleanup(() => observer.disconnect())
  })

  const mute = () => (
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
  )

  // Status, task, conversation and input: the same in both layouts.
  const body = () => (
    <>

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

          {props.taskPicker}
          <Show when={props.run}>
            {(run) => (
              <TaskCard
                run={run()}
                main={agentMain()}
                currentSession={props.currentSession}
                stopping={props.stopping}
                onInterrupt={props.onInterrupt}
                report={props.report}
                session={props.runSession}
                onReport={props.onReport}
                onRefreshReport={() => props.onRefreshReport()}
                activity={props.activity}
                narration={props.narration}
                name={props.name}
                presentation={shown().presentation}
                reveal={props.reveal}
                reducedMotion={props.reducedMotion}
                blips={props.blips}
                onNarrationExpression={setNarrationRevealing}
                onOpenSession={props.onOpenSession}
              />
            )}
          </Show>

          <div
            ref={log}
            class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3"
            classList={{ hidden: agentMain() }}
            role="log"
            aria-label={ctx.t("log")}
            onScroll={(event) => {
              const element = event.currentTarget

              following = element.scrollHeight - element.scrollTop - element.clientHeight < 32
            }}
          >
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
              fresh={props.character.fresh}
              hasEarlier={props.character.hasEarlier}
              earlier={props.character.loadingEarlier}
              onEarlier={() => props.character.onEarlier()}
              hasLatest={props.character.hasLatest}
              onLatest={() => props.character.onLatest()}
              onExpression={setRevealing}
            />
            <Show when={props.character.degraded}>
              <p class="text-12-regular text-text-danger-base" role="status">
                {ctx.t("chat.degraded")}
              </p>
            </Show>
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
            <Show when={props.mode === "chat"}>
              <div class="flex flex-wrap items-center gap-2">
                <select
                  class="min-w-0 flex-1 rounded-[4px] border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1 text-12-regular"
                  aria-label={ctx.t("chat.conversation")}
                  value={props.character.active ?? ""}
                  onChange={(event) => {
                    const value = event.currentTarget.value

                    if (value !== "") props.character.onSelect(value)
                  }}
                >
                  <Show when={props.character.active === undefined}>
                    <option value="">{ctx.t("chat.select")}</option>
                  </Show>
                  <For each={props.character.conversations}>
                    {(conversation) => (
                      <option value={conversation.id}>
                        {conversation.title ??
                          ctx.plural("chat.untitled", conversation.messageCount, {
                            time: new Intl.DateTimeFormat(ctx.locale.locale(), {
                              dateStyle: "short",
                              timeStyle: "short",
                            }).format(conversation.updatedAt),
                          })}
                      </option>
                    )}
                  </For>
                </select>
                <Button size="small" variant="neutral" onClick={() => props.character.onNew()}>
                  {ctx.t("chat.new")}
                </Button>
                <Show when={props.character.active}>
                  {(active) => (
                    // Deleting has no undo: the first click arms it for this conversation, the second deletes.
                    <Button
                      size="small"
                      variant={confirming() === active() ? "danger" : "ghost"}
                      onClick={() => {
                        if (confirming() !== active()) return void setConfirming(active())
                        setConfirming(undefined)
                        props.character.onDelete(active())
                      }}
                      onBlur={() => setConfirming(undefined)}
                    >
                      {confirming() === active() ? ctx.t("chat.delete.confirm") : ctx.t("chat.delete")}
                    </Button>
                  )}
                </Show>
                <Show when={props.generating ? props.onStopResponse : undefined}>
                  {(stop) => (
                    <Button size="small" variant="neutral" onClick={() => stop()()}>
                      {ctx.t("chat.stop")}
                    </Button>
                  )}
                </Show>
              </div>
            </Show>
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
            <Show when={props.chatPending}>
              {(text) => (
                <div class="flex flex-col gap-1 rounded-[4px] border border-v2-border-border-base px-2 py-1.5" role="status">
                  <span class="text-12-regular">{ctx.t("chat.pending", { text: text() })}</span>
                  <div class="flex gap-2">
                    <Button
                      size="small"
                      variant="neutral"
                      disabled={sending()}
                      onClick={async () => {
                        setSending(true)

                        try {
                          setNotice(await props.onRetryChat())
                        } finally {
                          setSending(false)
                        }
                      }}
                    >
                      {ctx.t("chat.pending.retry")}
                    </Button>
                    <Button size="small" variant="ghost" disabled={sending()} onClick={() => props.onDiscardChat()}>
                      {ctx.t("chat.pending.discard")}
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
    </>
  )

  if (props.layout === "companion")
    return (
      <div
        class="flex h-full min-h-0 w-full flex-1 flex-row self-stretch bg-v2-background-bg-base text-v2-text-text-base"
        data-component="kurisu"
        data-layout="companion"
      >
        <aside class="flex w-64 shrink-0 flex-col items-center justify-center gap-3 border-e border-v2-border-border-muted p-6">
          {portrait("large")}
          <h2 class="truncate text-14-medium">{props.name}</h2>
          <span class="text-12-regular text-v2-text-text-muted">{ctx.t(`expression.${expression()}`)}</span>
          {/* The side column is too narrow for the panel's three-way switch, so the same choice is a list here. */}
          <div class="flex items-center gap-2">
            <select
              class="rounded-[4px] border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1 text-12-regular"
              aria-label={ctx.t("presentation.label")}
              title={ctx.t("presentation.label")}
              value={props.presentation}
              onChange={(event) => {
                const value = event.currentTarget.value

                if (value === "silent" || value === "vn" || value === "voice") props.onPresentation(value)
              }}
            >
              <option value="silent">{ctx.t("presentation.silent")}</option>
              <option value="vn">{ctx.t("presentation.vn")}</option>
              <option value="voice">{ctx.t("presentation.voice")}</option>
            </select>
            {mute()}
          </div>
        </aside>
        <div class="flex min-w-0 flex-1 flex-col">
          <header class="kurisu-drag flex shrink-0 items-center gap-2 border-b border-v2-border-border-muted px-4 py-2">
            <span class="min-w-0 flex-1 truncate text-12-regular text-v2-text-text-muted">{props.title}</span>
            {props.actions}
          </header>
          {body()}
        </div>
      </div>
    )

  return (
    <div
      class="flex h-full min-h-0 w-full flex-1 flex-col self-stretch bg-v2-background-bg-base text-v2-text-text-base"
      data-component="kurisu"
    >
      <header class="flex shrink-0 items-center gap-3 border-b border-v2-border-border-muted px-4 py-3">
        {portrait("small")}
        <div class="flex min-w-0 flex-1 flex-col">
          <h2 class="truncate text-14-medium">{props.name}</h2>
          <span class="truncate text-12-regular text-v2-text-text-muted">{ctx.t(`expression.${expression()}`)}</span>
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
        {mute()}
      </header>
      {body()}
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
  /** The window's Agent-mode submission (see `createSubmitter`). */
  submitter: Submitter
  /** The window's Conversation-mode controller (see `createChat`). */
  chat: Chat
  /** See `StageProps.layout`. */
  layout?: "panel" | "companion"
  /** See `StageProps.title`. */
  title?: string
  /** See `StageProps.actions`. */
  actions?: JSX.Element
  /** See `StageProps.onOpenSession`; defaults to opening it in this window. */
  onOpenSession?: (server: string, session: string) => Promise<string | undefined>
  /** Overrides the system's reduced-motion setting (the companion's own setting); undefined follows the system. */
  reducedMotion?: boolean
}) {
  const ctx = useExtension<typeof definition>()
  const kurisu = ctx.uses.kurisu
  const prefs = ctx.stores.presentation
  const remote = createLatest(kurisu, (client, signal) => client.mode({ signal }))
  const [switching, setSwitching] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const chat = props.chat

  // This visible view owns fresh reveal cues and sound while it is mounted; closing or hiding it withdraws that.
  onMount(() => {
    chat.clearFresh()
    chat.mount()
  })
  onCleanup(() => chat.unmount())

  // Reduced motion follows the system setting live; the listener goes with the view.
  const motion = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")
  const [reducedMotion, setReducedMotion] = createSignal(motion?.matches === true)
  const onMotion = (event: MediaQueryListEvent) => setReducedMotion(event.matches)

  motion?.addEventListener("change", onMotion)
  onCleanup(() => motion?.removeEventListener("change", onMotion))

  const mode = () => props.shared.chosen() ?? remote.latest

  // Main's character state, without ambient suppression: this view was opened deliberately.
  const presence = () => {
    const live = ctx.uses.companion()

    return live.status === "active" ? presenceOf(live.value.state()?.revealed.state) : undefined
  }

  const modeConnection = (): Connection => {
    const live = kurisu()

    if (live.status === "pending") return "loading"

    if (live.status === "inactive") return live.reason === "restarting" ? "reconnecting" : "unavailable"

    if (remote.latest !== undefined) return "ready"

    return remote.error === undefined ? "loading" : "error"
  }

  const connection = () => (mode() === "chat" ? chat.connection() : modeConnection())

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

  // A request is answered in its own session, which may be a child of the run's: show that exact one here.
  const openHere = async (server: string, session: string) => {
    try {
      ctx.sessions.open(server, session)

      return undefined
    } catch {
      return ctx.t("run.interaction.openFailed")
    }
  }

  // Agent mode -------------------------------------------------------------------------------------------------

  const session = () => ctx.sessions.current()
  // The recent tasks for the picker, kept current by C's snapshots.
  const tasks = trackTasks(kurisu)
  // Submission state lives in the window's submitter (submit.ts), shared with every other KURISU view of the window.
  const submitter = props.submitter
  const shown = submitter.shown
  const [stopping, setStopping] = createSignal(false)

  // Narration is read for the exact shown run/submission; an event for another target never reaches this card.
  const [narration, setNarration] = createSignal<CharacterNarration>()
  const [narrationFresh, setNarrationFresh] = createSignal<string>()
  const [requesting, setRequesting] = createSignal(false)
  let narrationRequest: { readonly key: OperationKey; readonly report: string; readonly version: number } | undefined

  // The typed foreground target follows the mode and the exact task the card displays.
  const targetMode = (): "chat" | "agent" => (mode() === "agent" ? "agent" : "chat")

  createKeyed(
    () => ({ mode: targetMode(), run: shown()?.run, submission: shown()?.submission }),
    (target) => {
      // Moving the foreground target makes the previous task's text history; it never reveals or plays again.
      setNarrationFresh(undefined)
      chat.present(target)
    },
    {
      equals: (previous, next) =>
        previous.mode === next.mode && previous.run === next.run && previous.submission === next.submission,
    },
  )

  // Everything she has said about a task, oldest first: main keeps only the current line, so the card keeps the rest
  // and reads as her running commentary. Bounded, and for one task at a time.
  const [spoken, setSpoken] = createSignal<{
    readonly key: string
    readonly lines: readonly { readonly request: string; readonly text: string }[]
  }>({ key: "", lines: [] })

  const remember = (value: CharacterNarration) => {
    if (value.state !== "ready" || !value.request || !value.dialogue || !value.run || !value.submission) return

    const key = `${value.run}\n${value.submission}`
    const line = { request: value.request, text: value.dialogue.segments.map((segment) => segment.text).join(" ") }

    setSpoken((current) => {
      const lines = current.key === key ? current.lines : []

      return lines.some((item) => item.request === line.request) ? { key, lines } : { key, lines: [...lines, line].slice(-24) }
    })
  }

  createKeyed(kurisu, (live) => {
    const off = live.on("characterNarrationChanged", (value) => {
      setNarration(value)
      remember(value)

      // Freshness is the chat rule: only this window's owner reveals or plays, and only for text that arrived now.
      if (value.state === "ready" && value.request !== undefined && chat.owned()) setNarrationFresh(value.request)
      else if (value.state !== "ready") setNarrationFresh(undefined)
    })

    onCleanup(off)
  })

  createKeyed(
    () => {
      const current = shown()

      return current?.submission ? `${current.run}\n${current.submission}` : ""
    },
    () => {
      const live = kurisu()
      const current = shown()

      // A snapshot read is history, never fresh sound.
      setNarrationFresh(undefined)

      if (live.status !== "active" || !current?.submission) return setNarration(undefined)

      void live.value
        .getCharacterNarration({ run: current.run, submission: current.submission }, { signal: ctx.signal })
        .then((value) => {
          const now = shown()

          if (now?.run !== current.run || now.submission !== current.submission) return

          setNarration(value)
          remember(value)
        })
        .catch(() => undefined)
    },
  )

  const narrationPane = createMemo<NarrationPane | undefined>(() => {
    if (mode() !== "agent") return undefined

    const current = shown()

    if (!current?.submission) return undefined

    const value = narration()

    const matching =
      value !== undefined && value.run === current.run && value.submission === current.submission ? value : undefined

    const reportable = current.report === "ready" || current.report === "incomplete"

    if (!matching && !reportable) return undefined

    const dialogue = matching?.state === "ready" ? matching.dialogue : undefined

    const fresh =
      matching?.state === "ready" &&
      matching.request !== undefined &&
      matching.request === narrationFresh()

    const history = spoken().key === `${current.run}\n${current.submission}` ? spoken().lines : []

    return {
      earlier: history.filter((line) => line.request !== matching?.request).map((line) => line.text),
      state: matching?.state ?? "idle",
      reason: matching?.reason ?? "no-commentary",
      text: dialogue?.segments.map((segment) => segment.text).join(" "),
      segments: dialogue?.segments,
      fresh,
      reportVersion: matching?.source?.kind === "final" ? matching.source.version : current.reportVersion,
      canRequest: mode() === "agent" && reportable,
      requesting: requesting(),
      onRequest: () => void requestNarration(),
    }
  })

  const requestNarration = async () => {
    const live = kurisu()
    const current = shown()

    if (live.status !== "active" || !current?.submission || requesting()) return
    setRequesting(true)
    setError(undefined)

    try {
      const reply = await live.value.getReport(
        { run: current.run, submission: current.submission },
        { signal: ctx.signal },
      )

      if (reply.result !== "available") {
        setError(reply.result === "pending" ? ctx.t("report.pending") : ctx.t(`report.unavailable.${reply.reason}`))

        return
      }

      // Repeated clicks on the same version reuse one request identity while pending.
      const previous = narrationRequest

      const key =
        previous?.report === reply.report.id && previous.version === reply.report.version
          ? previous.key
          : OperationKey.make(crypto.randomUUID())

      narrationRequest = { key, report: reply.report.id, version: reply.report.version }

      const answer = await live.value.requestCharacterNarration(
        {
          run: current.run,
          submission: current.submission,
          report: reply.report.id,
          version: reply.report.version,
          requestKey: key,
        },
        { signal: ctx.signal },
      )

      if (answer.result === "rejected") setError(ctx.t(`narration.reason.${answer.reason}`))
    } catch {
      if (!ctx.signal.aborted) setError(ctx.t("narration.requestFailed"))
    } finally {
      if (!ctx.signal.aborted) setRequesting(false)
    }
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
      presence={presence()}
      layout={props.layout}
      title={props.title}
      actions={props.actions}
      onOpenSession={props.onOpenSession ?? openHere}
      taskPicker={
        <TaskPicker
          tasks={tasks}
          selected={shown()?.run}
          following={props.shared.following()}
          onPick={(run) => props.shared.pick(run)}
          onFollow={() => props.shared.followNewest()}
        />
      }
      name={chat.pack().name ?? ctx.t("character.name")}
      draft={props.shared.draft()}
      onDraft={props.shared.setDraft}
      pack={chat.pack()}
      connection={connection()}
      mode={mode()}
      switching={switching()}
      dialogue={chat.entries()}
      run={shown()}
      agent={{
        get target() {
          return shown() ? submitter.target() : "new"
        },
        get configuration() {
          return submitter.configuration()
        },
        onTarget: (next) => submitter.setTarget(next),
      }}
      currentSession={session()?.id}
      stopping={stopping()}
      onInterrupt={kurisu().status === "active" ? () => void interrupt() : undefined}
      report={pane()}
      runSession={runSession()}
      onReport={kurisu().status === "active" ? toggleReport : undefined}
      onRefreshReport={() => void fetchReport()}
      activity={props.shared.activity()}
      narration={narrationPane()}
      mood={mood(shown())}
      pending={mode() === "agent" ? submitter.pending()?.text : undefined}
      onRetryPending={() => submitter.retry()}
      onDiscardPending={() => submitter.discard()}
      generating={mode() === "chat" ? chat.generating() : false}
      character={{
        get conversations() {
          return chat.summaries()
        },
        get active() {
          return chat.active()
        },
        get degraded() {
          return chat.degraded()
        },
        get fresh() {
          return chat.owned() ? chat.fresh() : undefined
        },
        get hasEarlier() {
          return chat.hasEarlier()
        },
        get loadingEarlier() {
          return chat.loadingEarlier()
        },
        get hasLatest() {
          return chat.hasLatest()
        },
        asset: (expression) => chat.asset(expression),
        failed: (expression) => chat.failed(expression),
        ensure: (expression) => chat.ensureAsset(expression),
        onAssetFailed: (expression) => chat.failAsset(expression),
        onSelect: (conversation) => void chat.select(conversation),
        onNew: () => void chat.create(),
        onDelete: (conversation) => void chat.remove(conversation),
        onEarlier: () => void chat.earlier(),
        onLatest: () => void chat.latest(),
      }}
      chatPending={mode() === "chat" ? chat.pending()?.text : undefined}
      onRetryChat={() => chat.retry()}
      onDiscardChat={() => chat.discard()}
      onStopResponse={kurisu().status === "active" ? () => void chat.stop() : undefined}
      error={error() ?? (mode() === "chat" ? chat.error() : undefined)}
      presentation={requested(prefs.value, mode())}
      voice={false}
      reveal={prefs.value.reveal}
      muted={prefs.value.muted}
      reducedMotion={props.reducedMotion ?? reducedMotion()}
      blips={props.shared.blips}
      onSubmit={
        connection() === "ready"
          ? mode() === "agent"
            ? (text) => submitter.submit(text)
            : (text) => chat.send(text)
          : undefined
      }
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
