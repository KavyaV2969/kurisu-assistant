import { Button } from "@opencode/ui/button"
import { Spinner } from "@opencode/ui/spinner"
import { SegmentedControl, SegmentedControlItem } from "@opencode/ui/segmented-control"
import { createSignal, For, Show } from "solid-js"
import { useExtension } from "../sdk"
import type { SessionRef } from "../sdk"
import { latestVersion, modelLabel, type PendingInteraction, type ResolvedConfiguration, type RunCard } from "./agent"
import type { AnswerInteractionRequest, NarrationReason, Report, RunConfiguration } from "./contract"
import type definition from "./index"
import type { ActivityLine } from "./activity"
import type { Blips } from "./audio/blips"
import { Revealing } from "./dialogue"
import type { DialogueSegment, Expression } from "./model"
import type { Presentation, Reveal } from "./presentation"
import { ActivityList } from "./activity-view"
import { ReportView } from "./report"

/**
 * What the card's report area shows.
 * - `hidden`: not requested.
 * - `loading`: requested, no answer yet.
 * - `shown`: the report.
 * - `message`: why it cannot be shown now.
 */
export type ReportPane =
  | { readonly state: "hidden" }
  | { readonly state: "loading" }
  | { readonly state: "shown"; readonly report: Report }
  | { readonly state: "message"; readonly text: string }

/** Whether the next Agent submission continues the shown run or starts a new task. */
export type Target = "continue" | "new"

const time = (locale: string, at: number) =>
  new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", second: "2-digit" }).format(at)

/**
 * One line naming where work runs: backend, model, agent, workspace and environment. Each value is isolated
 * (`<bdi>`), so a path or model id keeps its own direction inside right-to-left text.
 */
function ConfigurationLine(props: { configuration: RunConfiguration }) {
  const ctx = useExtension<typeof definition>()

  const full = () =>
    ctx.t("agent.configuration", {
      model: modelLabel(props.configuration),
      agent: props.configuration.agent,
      workspace: props.configuration.workspace,
      environment: props.configuration.target.environment,
    })

  return (
    <span class="truncate text-12-regular text-v2-text-text-muted" title={full()} aria-label={full()}>
      OpenCode · <bdi>{modelLabel(props.configuration)}</bdi> · <bdi>{props.configuration.agent}</bdi> ·{" "}
      <bdi>{props.configuration.workspace}</bdi> · <bdi>{props.configuration.target.environment}</bdi>
    </span>
  )
}

/**
 * The Agent-mode bar above the input: which run the next message goes to, and the execution configuration it uses.
 * The configuration is always visible, so a compact window never hides which project will be affected.
 */
export function AgentBar(props: {
  /** The run shown, if any. */
  run: RunCard | undefined
  /** New task or continuation. */
  target: Target
  /** The configuration a new task would use. */
  configuration: ResolvedConfiguration
  /**
   * Selects new task or continuation.
   *
   * @param target - The selection.
   */
  onTarget(target: Target): void
}) {
  const ctx = useExtension<typeof definition>()
  const continuing = () => props.target === "continue" && !!props.run

  return (
    <div class="flex flex-col gap-1">
      <Show when={props.run}>
        <SegmentedControl
          value={props.target}
          aria-label={ctx.t("agent.target")}
          onChange={(value) => {
            if (value === "continue" || value === "new") props.onTarget(value)
          }}
        >
          <SegmentedControlItem value="continue">{ctx.t("agent.continue")}</SegmentedControlItem>
          <SegmentedControlItem value="new">{ctx.t("agent.new")}</SegmentedControlItem>
        </SegmentedControl>
      </Show>
      <Show
        when={continuing() ? props.run?.configuration : props.configuration.state === "ready" ? props.configuration.configuration : undefined}
        fallback={
          <span class="text-12-regular text-text-danger-base" role="status">
            {props.configuration.state === "loading"
              ? ctx.t("agent.configuration.loading")
              : ctx.t(`agent.configuration.missing.${props.configuration.state === "missing" ? props.configuration.missing : "invalid"}`)}
          </span>
        }
      >
        {(configuration) => <ConfigurationLine configuration={configuration()} />}
      </Show>
      <Show when={continuing() ? props.run?.withheld : undefined}>
        {(reason) => (
          <span class="text-12-regular text-v2-text-text-muted" role="status">
            {ctx.t(`agent.withheld.${reason()}`)}
          </span>
        )}
      </Show>
    </div>
  )
}

/** The matching final explanation for one exact task, as the task card shows it. */
export type NarrationPane = {
  /** What she already said about this task, oldest first, before the current line. */
  readonly earlier: readonly string[]
  /** The narration read model's state. */
  readonly state: "idle" | "pending" | "ready" | "skipped" | "failed" | "invalidated"
  /** Why there is no current text, when bounded. */
  readonly reason: NarrationReason | undefined
  /** The available text, when ready. */
  readonly text: string | undefined
  /** The validated segments, when ready. */
  readonly segments: readonly DialogueSegment[] | undefined
  /** This window owns presentation and received this exact text as an event; only then does it reveal and play. */
  readonly fresh: boolean
  /** The exact report version the text explains. */
  readonly reportVersion: number | undefined
  /** A deliberate attempt is meaningful now. */
  readonly canRequest: boolean
  /** A deliberate attempt is being recorded. */
  readonly requesting: boolean
  /** Starts one deliberate attempt for the exact report version. */
  onRequest(): void
}

/**
 * The character's explanation of the shown task's exact report. It never replaces the factual report or a pending
 * request: while narration is pending or unavailable, the facts above stay exactly as they are.
 */
function NarrationLine(props: {
  narration: NarrationPane | undefined
  name: string
  presentation: Presentation
  reveal: Reveal
  reducedMotion: boolean
  blips: Blips
  onExpression(expression: Expression | undefined): void
}) {
  const ctx = useExtension<typeof definition>()
  const text = () => (props.narration?.state === "ready" ? props.narration.text : undefined)

  const segments = () =>
    props.narration?.state === "ready" && props.narration.fresh ? props.narration.segments : undefined

  return (
    <Show when={props.narration}>
      {(value) => (
        <div class="flex flex-col gap-1 rounded-[4px] border border-v2-border-border-muted px-2 py-1.5" role="status">
          {/* A revealing line carries her name itself. */}
          <Show when={!segments()}>
            <span class="text-12-regular text-v2-text-text-muted">{props.name}</span>
          </Show>
          <For each={value().earlier}>{(line) => <span class="text-12-regular text-v2-text-text-base">{line}</span>}</For>
          <Show
            when={segments()}
            keyed
            fallback={
              <Show when={text()}>
                {(line) => <span class="text-12-regular text-v2-text-text-base">{line()}</span>}
              </Show>
            }
          >
            {(fresh) => (
              <Revealing
                segments={fresh}
                name={props.name}
                presentation={props.presentation}
                reveal={props.reveal}
                reducedMotion={props.reducedMotion}
                blips={props.blips}
                skip={ctx.t("dialogue.skip")}
                onExpression={props.onExpression}
              />
            )}
          </Show>
          <Show when={value().state === "pending"}>
            <span class="flex items-center gap-2 text-12-regular text-v2-text-text-muted">
              <Spinner class="size-3.5 text-v2-icon-icon-muted" />
              {ctx.t("narration.pending")}
            </span>
          </Show>
          <Show when={value().state === "skipped" || value().state === "failed" || value().state === "invalidated"}>
            <span class="text-12-regular text-v2-text-text-muted">
              {value().reason === undefined
                ? ctx.t(`narration.state.${value().state}`)
                : ctx.t(`narration.reason.${value().reason}`)}
            </span>
          </Show>
          <div class="flex items-center gap-3 text-12-regular text-v2-text-text-muted">
            <Show when={value().reportVersion}>
              {(version) => <span>{ctx.t("narration.report", { version: String(version()) })}</span>}
            </Show>
            <Show when={value().canRequest && value().state !== "ready" && value().state !== "pending"}>
              <button
                type="button"
                class="text-v2-text-text-base underline-offset-2 hover:underline"
                disabled={value().requesting}
                onClick={() => value().onRequest()}
              >
                {ctx.t("narration.request")}
              </button>
            </Show>
          </div>
        </div>
      )}
    </Show>
  )
}

/**
 * The factual task card: status, configuration, pending interactions, stop action and report state, read from C's
 * snapshot only. It shows facts at once, independent of any narration, and says when they may be stale.
 */
export function TaskCard(props: {
  /** The run's facts. */
  run: RunCard
  /** In Agent mode the task is the main content: the card takes the space instead of a capped strip. */
  main: boolean
  /** The routed session's id, so a request in it can say it is shown there. */
  currentSession: string | undefined
  /** A stop action is being recorded. */
  stopping: boolean
  /** Records a stop action for the latest submission. Undefined while the coordinator cannot answer. */
  onInterrupt: (() => void) | undefined
  /** The report area. */
  report: ReportPane
  /** The routed session, when it is the run's own, for opening changed files. */
  session: SessionRef | undefined
  /** Shows the report, or hides it when shown. Undefined while the coordinator cannot answer. */
  onReport: (() => void) | undefined
  /** Fetches the newest report version. */
  onRefreshReport(): void
  /** The run's activity lines, oldest first. */
  activity: readonly ActivityLine[]
  /** The matching final explanation, or undefined while another target owns narration. */
  narration: NarrationPane | undefined
  /** The character's display name for fresh narration. */
  name: string
  /** The presentation that renders (after any fallback). */
  presentation: Presentation
  /** Visual Novel reveal style. */
  reveal: Reveal
  /** The user asked for reduced motion; narration text appears at once. */
  reducedMotion: boolean
  /** The window's blip player. */
  blips: Blips
  /**
   * The expression of the narration segment being revealed, or undefined when nothing is revealing.
   *
   * @param expression - The active segment's expression.
   */
  onNarrationExpression(expression: Expression | undefined): void
  /**
   * Opens a request's own session in OpenCode, where it is answered; resolves with why it could not, else undefined.
   * Undefined hides the control.
   */
  onOpenSession?: (server: string, session: string) => Promise<string | undefined>
}) {
  const ctx = useExtension<typeof definition>()
  const locale = () => ctx.locale.locale()
  // Facts may be old while KURISU is not connected to the run's server; say when they were last seen.
  const stale = () => props.run.connection !== "connected" || props.run.status === "unknown"
  const [pinNotice, setPinNotice] = createSignal<string>()
  // Folded to its status line so the conversation keeps the room; waiting requests stay visible either way.
  const [folded, setFolded] = createSignal(false)
  // The agent's own words and tool calls stay backstage: she tells the story, the raw transcript is one click away.
  const [backstage, setBackstage] = createSignal(false)

  // Pins this exact report version into the character's memory, with its limits; never a newer substitute.
  const pin = async (report: Report) => {
    const live = ctx.uses.kurisu()

    if (live.status !== "active") return

    try {
      const reply = await live.value.pinCharacterReport(
        { run: report.run, submission: report.submission, report: report.id, version: report.version },
        { signal: ctx.signal },
      )

      if (!ctx.signal.aborted)
        setPinNotice(reply.result === "pinned" ? ctx.t("report.pinned") : ctx.t(`settings.memory.rejected.${reply.reason}`))
    } catch {
      if (!ctx.signal.aborted) setPinNotice(ctx.t("settings.saveFailed"))
    }
  }

  return (
    <section
      class="mx-4 mt-3 flex min-h-11 flex-col gap-1.5 overflow-y-auto rounded-[6px] border border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 py-2"
      classList={{ "max-h-[30vh]": !props.main, "min-h-0 flex-1": props.main }}
      aria-label={ctx.t("task.label")}
    >
      <div class="flex items-center justify-between gap-2">
        <button
          type="button"
          class="flex min-w-0 items-center gap-1.5 text-start"
          aria-expanded={!folded()}
          title={folded() ? ctx.t("task.unfold") : ctx.t("task.fold")}
          onClick={() => setFolded((value) => !value)}
        >
          <span aria-hidden="true" class="text-12-regular text-v2-text-text-muted">
            {folded() ? "▸" : "▾"}
          </span>
          <span class="truncate text-13-regular" data-status={props.run.status}>
            {ctx.t(`run.status.${props.run.status}`)}
          </span>
        </button>
        <Show when={props.run.interruptible && props.onInterrupt}>
          {(stop) => (
            <Button size="small" variant="danger" disabled={props.stopping} onClick={() => stop()()}>
              {ctx.t("run.stop")}
            </Button>
          )}
        </Show>
      </div>
      <Show when={!folded()}>
        <Show when={backstage()}>
          <ConfigurationLine configuration={props.run.configuration} />
        </Show>
        <Show when={props.run.error}>
          {(error) => (
            <span class="text-12-regular text-text-danger-base" role="alert">
              {error()}
            </span>
          )}
        </Show>
        {/* Her explanation says this in her words; without one, the fact must stay in view. */}
        <Show when={props.run.status === "completed" && (backstage() || props.narration?.state !== "ready")}>
          <span class="text-12-regular text-v2-text-text-muted">{ctx.t("run.unverified")}</span>
        </Show>
        <Show when={props.run.divergent.length > 0}>
          <span class="text-12-regular text-text-danger-base" role="alert">
            {ctx.t("run.divergent", { fields: props.run.divergent.join(", ") })}
          </span>
        </Show>
        <Show when={props.run.interruption}>
          {(stop) => <span class="text-12-regular text-v2-text-text-muted">{ctx.t(`run.interruption.${stop()}`)}</span>}
        </Show>
        <Show when={stale()}>
          <span class="text-12-regular text-v2-text-text-muted">
            {ctx.t("run.observed", {
              connection: ctx.t(`run.connection.${props.run.connection}`),
              time: time(locale(), props.run.observedAt),
            })}
          </span>
        </Show>
        <NarrationLine
          narration={props.narration}
          name={props.name}
          presentation={props.presentation}
          reveal={props.reveal}
          reducedMotion={props.reducedMotion}
          blips={props.blips}
          onExpression={props.onNarrationExpression}
        />
        <Show when={props.activity.length > 0}>
          <button
            type="button"
            class="self-start text-12-regular text-v2-text-text-muted underline-offset-2 hover:underline"
            aria-expanded={backstage()}
            onClick={() => setBackstage((value) => !value)}
          >
            {backstage()
              ? ctx.t("activity.backstage.hide")
              : ctx.t("activity.backstage.show", { count: String(props.activity.length) })}
          </button>
          <Show when={backstage()}>
            <ActivityList lines={props.activity} />
          </Show>
        </Show>
      </Show>
      <Show when={props.run.interactions.length > 0}>
        <ul class="flex flex-col gap-1.5" aria-label={ctx.t("run.interactions")}>
          <For each={props.run.interactions}>
            {(item) => (
              <InteractionRow item={item} here={item.session === props.currentSession} onOpen={props.onOpenSession} />
            )}
          </For>
        </ul>
      </Show>
      <Show when={props.run.interactionTotal > props.run.interactions.length && props.run.interactions.length > 0}>
        <span class="text-12-regular text-v2-text-text-muted">{ctx.t("run.interactions.more")}</span>
      </Show>
      <Show when={!folded()}>
        <div class="flex flex-wrap items-center gap-x-3 text-12-regular text-v2-text-text-muted">
          <span>{ctx.t(`run.report.${props.run.report}`)}</span>
          <Show when={props.run.gaps > 0}>
            <span>{ctx.plural("run.gaps", props.run.gaps)}</span>
          </Show>
          <Show when={(props.run.report === "ready" || props.run.report === "incomplete") && props.onReport}>
            {(toggle) => (
              <button
                type="button"
                class="ms-auto text-v2-text-text-base underline-offset-2 hover:underline"
                aria-expanded={props.report.state !== "hidden"}
                onClick={() => toggle()()}
              >
                {props.report.state === "hidden" ? ctx.t("report.show") : ctx.t("report.hide")}
              </button>
            )}
          </Show>
        </div>
        <Show when={props.report.state === "loading"}>
          <span class="text-12-regular text-v2-text-text-muted" role="status">
            {ctx.t("report.loading")}
          </span>
        </Show>
        <Show when={props.report.state === "message" ? props.report.text : undefined}>
          {(text) => <span class="text-12-regular text-v2-text-text-muted">{text()}</span>}
        </Show>
        <Show when={props.report.state === "shown" ? props.report.report : undefined}>
          {(report) => (
            <>
              <ReportView
                report={report()}
                latest={latestVersion(report(), props.run)}
                session={props.session}
                onRefresh={() => props.onRefreshReport()}
              />
              <div class="flex items-center gap-2 text-12-regular text-v2-text-text-muted">
                <Button size="small" variant="ghost" onClick={() => void pin(report())}>
                  {ctx.t("report.pin")}
                </Button>
                <Show when={pinNotice()}>{(message) => <span role="status">{message()}</span>}</Show>
              </div>
            </>
          )}
        </Show>
      </Show>
    </section>
  )
}

/**
 * One pending request, with its exact details. A permission or question KURISU shows in full is answered right here
 * with OpenCode's own decisions; a shortened one, or a generic form, is answered in OpenCode. The details shown are
 * exactly what is being authorised.
 */
function InteractionRow(props: {
  item: PendingInteraction
  here: boolean
  onOpen: ((server: string, session: string) => Promise<string | undefined>) | undefined
}) {
  const ctx = useExtension<typeof definition>()
  const [failure, setFailure] = createSignal<string>()
  const [busy, setBusy] = createSignal(false)
  // A question form's choices by question key: one value, or several for a multiple-choice question.
  const [answer, setAnswer] = createSignal<Record<string, string | string[]>>({})
  const reply = () => (props.item.complete ? props.item.reply : undefined)

  const question = () => {
    const value = reply()

    return value?.kind === "question" ? value : undefined
  }

  const send = async (request: AnswerInteractionRequest) => {
    const live = ctx.uses.kurisu()

    if (live.status !== "active") return void setFailure(ctx.t("connection.unavailable"))

    setBusy(true)
    setFailure(undefined)

    const answered = await live.value.answerInteraction(request, { signal: ctx.signal }).catch(() => undefined)

    if (ctx.signal.aborted) return

    setBusy(false)

    if (!answered) return void setFailure(ctx.t("run.interaction.rejected.unavailable"))

    if (answered.result === "rejected") setFailure(ctx.t(`run.interaction.rejected.${answered.reason}`))
  }

  const decide = (decision: "once" | "always" | "reject") => {
    const target = reply()

    if (target?.kind === "permission")
      void send({ kind: "permission", server: target.server, session: target.session, request: target.request, decision })
  }

  const chosen = (key: string, value: string) => {
    const current = answer()[key]

    return Array.isArray(current) ? current.includes(value) : current === value
  }

  const pick = (key: string, value: string, multiple: boolean) =>
    setAnswer((current) => {
      const previous = current[key]
      const list = Array.isArray(previous) ? previous : []

      if (!multiple) return { ...current, [key]: value }

      return { ...current, [key]: list.includes(value) ? list.filter((item) => item !== value) : [...list, value] }
    })

  const ready = () =>
    question()?.questions.every((item) => {
      const value = answer()[item.key]

      return Array.isArray(value) ? value.length > 0 : (value ?? "").trim() !== ""
    }) ?? false

  return (
    <li class="flex flex-col gap-0.5 rounded-[4px] border border-v2-border-border-muted px-2 py-1.5" role="alert">
      <span class="text-12-medium">
        {ctx.t(`run.interaction.${props.item.kind}`)}: {props.item.title}
      </span>
      <Show when={!question()}>
        <For each={props.item.details}>
          {(detail) => (
            <span class="break-all font-mono text-12-regular text-v2-text-text-muted" dir="ltr">
              {detail}
            </span>
          )}
        </For>
      </Show>
      <Show when={!props.item.complete}>
        <span class="text-12-regular text-v2-text-text-muted">{ctx.t("run.interaction.truncated")}</span>
      </Show>
      <Show when={reply()?.kind === "permission"}>
        <div class="mt-1 flex flex-wrap gap-2">
          <Button size="small" variant="neutral" disabled={busy()} onClick={() => decide("once")}>
            {ctx.t("run.interaction.allow")}
          </Button>
          <Button
            size="small"
            variant="ghost"
            disabled={busy()}
            title={ctx.t("run.interaction.always.title")}
            onClick={() => decide("always")}
          >
            {ctx.t("run.interaction.always")}
          </Button>
          <Button size="small" variant="danger" disabled={busy()} onClick={() => decide("reject")}>
            {ctx.t("run.interaction.deny")}
          </Button>
        </div>
      </Show>
      <Show when={question()}>
        {(target) => (
          <form
            class="mt-1 flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              void send({
                kind: "question",
                server: target().server,
                session: target().session,
                form: target().form,
                answer: answer(),
              })
            }}
          >
            <For each={target().questions}>
              {(item) => (
                <fieldset class="flex flex-col gap-1">
                  <legend class="text-12-regular">{item.question}</legend>
                  <Show
                    when={item.options.length > 0}
                    fallback={
                      <input
                        class="rounded-[4px] border border-v2-border-border-base bg-v2-background-bg-base px-2 py-1 text-12-regular"
                        aria-label={item.question}
                        placeholder={ctx.t("run.interaction.answer.placeholder")}
                        onInput={(event) => {
                          const value = event.currentTarget.value

                          setAnswer((current) => ({ ...current, [item.key]: value }))
                        }}
                      />
                    }
                  >
                    <div class="flex flex-wrap gap-1.5">
                      <For each={item.options}>
                        {(option) => (
                          <Button
                            type="button"
                            size="small"
                            variant={chosen(item.key, option.value) ? "neutral" : "ghost"}
                            aria-pressed={chosen(item.key, option.value)}
                            title={option.description}
                            onClick={() => pick(item.key, option.value, item.multiple)}
                          >
                            {option.label}
                          </Button>
                        )}
                      </For>
                    </div>
                  </Show>
                </fieldset>
              )}
            </For>
            <div class="flex gap-2">
              <Button type="submit" size="small" variant="neutral" disabled={busy() || !ready()}>
                {ctx.t("run.interaction.answer")}
              </Button>
              <Button
                type="button"
                size="small"
                variant="ghost"
                disabled={busy()}
                onClick={() =>
                  void send({ kind: "dismiss", server: target().server, session: target().session, form: target().form })
                }
              >
                {ctx.t("run.interaction.dismiss")}
              </Button>
            </div>
          </form>
        )}
      </Show>
      <Show when={!reply()}>
        <span class="text-12-regular text-v2-text-text-muted">
          {props.here ? ctx.t("run.interaction.here") : ctx.t("run.interaction.elsewhere", { session: props.item.session })}
        </span>
        <Show when={props.here ? undefined : props.onOpen}>
          {(open) => (
            <Button
              class="self-start"
              size="small"
              variant="neutral"
              onClick={async () => setFailure(await open()(props.item.server, props.item.session))}
            >
              {ctx.t("run.interaction.open")}
            </Button>
          )}
        </Show>
      </Show>
      <Show when={failure()}>
        {(message) => (
          <span class="text-12-regular text-text-danger-base" role="alert">
            {message()}
          </span>
        )}
      </Show>
    </li>
  )
}
