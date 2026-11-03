import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { SegmentedControl, SegmentedControlItem } from "@opencode/ui/segmented-control"
import type { Accessor } from "solid-js"
import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import type { IpcClient, Live } from "../../sdk/core"
import { createKeyed, createLatest } from "../../sdk/reactive"
import { useExtension } from "../../sdk/solid"
import type { Kurisu, RunConfiguration } from "../contract"
import type definition from "../index"
import type { Expression, Mode } from "../model"
import type { Chat } from "../chat"
import type { Pack } from "../pack"
import { Portrait } from "../portrait"
import View from "../view"
import type { WindowState } from "../window"
import type { CompanionView, KurisuCompanion } from "./contract"
import { createRemoteSubmitter } from "./remote"
import { minibarLine } from "./minibar"
import { readAgentPreferences } from "../agent-preference-reader"

type Companion = IpcClient<typeof KurisuCompanion.spec>

type Execution = IpcClient<typeof Kurisu.spec>

// The portrait's expression for the character's state; placeholder mapping until the personality layer (Phase 7).
const expressionOf = (state: CompanionView["state"] | undefined): Expression => {
  if (state === "thinking" || state === "working" || state === "long_task") return "thinking"

  if (state === "error" || state === "needs_permission") return "worried"

  return "neutral"
}

// The project's folder name for the header, from a Windows or POSIX path.
const folder = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

const active = <T,>(live: Live<T>) => (live.status === "active" ? live.value : undefined)

// A waiting request KURISU shows in full, so the expanded companion can answer it.
const answerable = (line: ReturnType<typeof minibarLine>) =>
  line.kind === "waiting" && line.request.complete && line.request.reply !== undefined

/**
 * The summonable companion's window (SPEC.md §3.5). Collapsed, a command bar: portrait, mode and one input line; Enter
 * sends and expands. Expanded, KURISU's view in the companion layout: large portrait, conversation, the task with its
 * terminal-style activity, and input. Both send through main to an app window's submitter, so there is one path from
 * input to C's `submit`. Esc hides the window while work continues.
 */
export default function Launcher(props: {
  companion: Accessor<Live<Companion>>
  kurisu: Accessor<Live<Execution>>
  shared: WindowState
  chat: Chat
  pack: Accessor<Pack>
  name: Accessor<string>
}) {
  const ctx = useExtension<typeof definition>()
  const remote = createLatest(props.kurisu, (client, signal) => client.mode({ signal }))
  const [text, setText] = createSignal("")
  const [sending, setSending] = createSignal(false)
  const [notice, setNotice] = createSignal<string>()
  let input: HTMLInputElement | undefined

  const companion = () => active(props.companion())
  const view = () => companion()?.state()
  const mode = (): Mode | undefined => props.shared.chosen() ?? remote.latest
  const expanded = () => view()?.launcher === "expanded"
  const preferences = readAgentPreferences(ctx)

  const submitter = createRemoteSubmitter({
    companion: props.companion,
    shared: props.shared,
    preferences: () => preferences.latest,
    pending: ctx.stores.pending,
    signal: ctx.signal,
    t: (key) => ctx.t(key),
  })

  const line = createMemo(() =>
    minibarLine({
      mode: mode(),
      error: notice() ?? props.chat.error(),
      pending:
        mode() === "chat" && props.chat.pending()
          ? ctx.t("chat.pending", { text: props.chat.pending()?.text ?? "" })
          : mode() === "agent" && submitter.pending()
            ? ctx.t("agent.pending.blocked")
            : undefined,
      shown: submitter.shown(),
      narration: view()?.narration,
      // The agent's own words and tool calls stay backstage: until her next line arrives, the bar says she is watching.
      activity:
        submitter.shown()?.status === "running"
          ? ctx.t("companion.launcher.watching", { name: props.name() })
          : undefined,
      entries: props.chat.entries(),
      thinking: sending() || props.chat.generating() || props.chat.sending(),
      status: ctx.t(`run.status.${submitter.shown()?.status ?? "ready"}`),
      waiting: (title) => ctx.t("companion.launcher.waiting", { title }),
      thinkingText: ctx.t("companion.launcher.thinking"),
      failure: (notice) =>
        [
          ctx.t(`dialogue.outcome.${notice.failure}`),
          notice.failure === "failed" && notice.reason ? ctx.t(`character.reason.${notice.reason}`) : "",
        ].join(" "),
    }),
  )

  // "OpenCode · project" from the shown task, else from the configuration a new task would use.
  const title = () => {
    const resolved = submitter.configuration()

    const configuration: RunConfiguration | undefined =
      (submitter.target() === "new" && resolved.state === "ready"
        ? resolved.configuration
        : submitter.shown()?.configuration) ?? (resolved.state === "ready" ? resolved.configuration : undefined)

    if (!configuration) return ctx.t("title")

    return ctx.t("companion.launcher.title", {
      backend: ctx.t(`companion.backend.${configuration.target.backend}`),
      project: folder(configuration.workspace),
    })
  }

  const choose = (next: Mode) => {
    const client = active(props.kurisu())

    if (!client) return
    props.shared.choose(next)
    client.setMode(next, { signal: ctx.signal }).catch(() => {
      if (!ctx.signal.aborted) props.shared.choose(undefined)
    })
  }

  const call = (run: (client: Companion) => Promise<void>) => {
    const client = companion()

    if (client) void run(client).catch(() => undefined)
  }

  const send = async () => {
    const value = text().trim()

    if (!value || sending()) return
    setSending(true)
    setNotice(undefined)

    try {
      // Conversation keeps its own controller and durable admission path; Agent continues through the submitter.
      const message = mode() === "agent" ? await submitter.submit(value) : await props.chat.send(value)

      if (message) return void setNotice(message)
      setText("")
    } finally {
      if (!ctx.signal.aborted) setSending(false)
    }
  }

  const retryChat = async () => {
    setSending(true)

    try {
      const message = await props.chat.retry()

      if (message) setNotice(message)
    } finally {
      if (!ctx.signal.aborted) setSending(false)
    }
  }

  // Each time the bar is summoned, its input takes focus.
  createKeyed(
    () => view()?.launcher === "collapsed",
    (visible) => {
      if (!visible) return
      props.chat.mount()
      onCleanup(() => props.chat.unmount())
      createKeyed(
        () => ({ mode: mode() ?? "chat", run: submitter.shown()?.run, submission: submitter.shown()?.submission }),
        (target) => props.chat.present(target),
        { equals: (a, b) => a.mode === b.mode && a.run === b.run && a.submission === b.submission },
      )
    },
  )

  createKeyed(
    () => (view()?.launcher === "collapsed" ? view()?.revision : undefined),
    () => queueMicrotask(() => input?.focus()),
  )

  // Each time the companion is summoned it shows what is happening now: the newest task, with its waiting requests,
  // wherever it was started, unless the user picked a task in the task picker.
  createKeyed(
    () => view()?.launcher !== undefined && view()?.launcher !== "hidden",
    () => {
      // A task the user picked stays shown until they choose to follow the newest again.
      if (props.shared.following()) props.shared.follow()
    },
  )

  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return
    event.preventDefault()
    call((client) => client.dismiss())
  }

  document.addEventListener("keydown", onKey)
  onCleanup(() => document.removeEventListener("keydown", onKey))

  const session = () => submitter.shown()?.session

  // A fresh button per place it appears: the bar and the expanded header are never shown together.
  const menu = () => (
    <IconButton
      icon={<Icon name="outline-dots" />}
      variant="ghost"
      size="large"
      aria-label={ctx.t("companion.launcher.menu")}
      title={ctx.t("companion.launcher.menu.title")}
      onClick={() => call((client) => client.menu())}
    />
  )

  const settings = () => (
    <IconButton
      icon={<Icon name="settings-gear" />}
      variant="ghost"
      size="large"
      aria-label={ctx.t("agent.settings.title")}
      title={ctx.t("agent.settings.title")}
      disabled={props.kurisu().status !== "active"}
      onClick={() => {
        const client = active(props.kurisu())

        if (client) void client.openAgentSettings().catch(() => setNotice(ctx.t("settings.saveFailed")))
      }}
    />
  )

  // The companion's reduced-motion setting; "system" leaves the view to follow the system.
  const motionOverride = () => {
    const setting = view()?.settings.motion

    if (setting === "reduce") return true

    if (setting === "full") return false

    return undefined
  }

  const actions = (
    <>
      {settings()}
      {menu()}
      <Button
        type="button"
        variant="ghost"
        size="small"
        disabled={!session()}
        title={ctx.t("companion.launcher.technical.title")}
        onClick={() => {
          const target = session()

          if (target) call(async (client) => void (await client.openSession(target)))
        }}
      >
        {ctx.t("companion.launcher.technical")}
      </Button>
      <Button type="button" variant="ghost" size="small" onClick={() => call((client) => client.collapse())}>
        {ctx.t("companion.launcher.collapse")}
      </Button>
      <Button type="button" variant="ghost" size="small" onClick={() => call((client) => client.dismiss())}>
        {ctx.t("companion.launcher.close")}
      </Button>
    </>
  )

  return (
    <div
      class="flex h-screen w-screen p-1"
      data-component="companion-launcher"
      data-launcher={view()?.launcher ?? "none"}
    >
      <div class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-v2-border-border-base bg-v2-background-bg-layer-01 shadow-xl">
        <Show
          when={expanded()}
          fallback={
            <>
              <Show when={line().kind !== "none" ? line() : undefined}>
                {(output) => (
                  <div
                    role="status"
                    class="flex min-h-0 flex-1 items-start gap-2 overflow-hidden px-4 pt-2 text-12-regular text-v2-text-text-base"
                  >
                    <span
                      class="line-clamp-3 min-w-0 flex-1 break-words"
                      title={output().kind !== "none" ? output().full : ""}
                    >
                      {output().kind !== "none" ? output().text : ""}
                    </span>
                    <Show when={output().kind === "waiting" ? output() : undefined}>
                      <Button
                        type="button"
                        size="small"
                        variant="ghost"
                        onClick={() => {
                          const current = output()

                          if (current.kind !== "waiting") return

                          // A request shown in full is answered in the expanded companion; only the rest need OpenCode.
                          if (answerable(current)) return call((client) => client.expand())

                          call(async (client) => {
                            const opened = await client.openSession(current.request)

                            if (!opened && !ctx.signal.aborted) setNotice(ctx.t("companion.launcher.noWindow"))
                          })
                        }}
                      >
                        {answerable(output()) ? ctx.t("run.interaction.answer") : ctx.t("companion.launcher.open")}
                      </Button>
                    </Show>
                    <Show when={mode() === "chat" ? props.chat.pending() : submitter.pending()}>
                      <Button
                        type="button"
                        size="small"
                        variant="ghost"
                        disabled={sending()}
                        onClick={() => {
                          if (mode() === "chat") void retryChat()
                          else void submitter.retry().then(setNotice)
                        }}
                      >
                        {ctx.t("chat.pending.retry")}
                      </Button>
                      <Button
                        type="button"
                        size="small"
                        variant="ghost"
                        disabled={sending()}
                        onClick={() => {
                          if (mode() === "chat") props.chat.discard()
                          else submitter.discard()
                          setNotice(undefined)
                        }}
                      >
                        {ctx.t("chat.pending.discard")}
                      </Button>
                    </Show>
                  </div>
                )}
              </Show>
              <form
                class="kurisu-drag mt-auto flex h-[66px] shrink-0 items-center gap-2 px-3"
                title={ctx.t("companion.launcher.drag")}
                onSubmit={(event) => {
                  event.preventDefault()
                  void send()
                }}
              >
                <Portrait
                  pack={props.pack()}
                  expression={
                    line().kind !== "none"
                      ? (line().expression ?? expressionOf(view()?.revealed.state))
                      : expressionOf(view()?.revealed.state)
                  }
                  name={props.name()}
                  label={ctx.t("companion.label", {
                    name: props.name(),
                    state: ctx.t(`companion.state.${view()?.revealed.state ?? "idle"}`),
                  })}
                  asset={(value) => props.chat.asset(value)}
                  failed={(value) => props.chat.failed(value)}
                  ensure={(value) => props.chat.ensureAsset(value)}
                  onFailed={(value) => props.chat.failAsset(value)}
                />
                <SegmentedControl
                  value={mode() ?? null}
                  aria-label={ctx.t("mode.label")}
                  onChange={(value) => {
                    if (value === "chat" || value === "agent") choose(value)
                  }}
                >
                  <SegmentedControlItem value="chat">{ctx.t("mode.chat")}</SegmentedControlItem>
                  <SegmentedControlItem value="agent">{ctx.t("mode.agent")}</SegmentedControlItem>
                </SegmentedControl>
                <div class="flex min-w-40 flex-1 flex-col gap-0.5">
                  <span class="truncate text-11-regular text-v2-text-text-muted" title={title()}>
                    {title()}
                  </span>
                  <input
                    ref={input}
                    class="min-w-0 flex-1 bg-transparent text-14-regular text-v2-text-text-base outline-none placeholder:text-v2-text-text-muted"
                    aria-label={ctx.t("companion.launcher.placeholder")}
                    placeholder={ctx.t("companion.launcher.placeholder")}
                    value={text()}
                    disabled={sending()}
                    onInput={(event) => setText(event.currentTarget.value)}
                  />
                </div>
                <Button type="button" variant="ghost" size="small" onClick={() => call((client) => client.expand())}>
                  {ctx.t("companion.launcher.expand")}
                </Button>
                {menu()}
                {settings()}
                <IconButton
                  icon={<Icon name="outline-xmark" />}
                  variant="ghost"
                  size="large"
                  aria-label={ctx.t("companion.launcher.close")}
                  title={ctx.t("companion.launcher.close")}
                  onClick={() => call((client) => client.dismiss())}
                />
              </form>
            </>
          }
        >
          <View
            shared={props.shared}
            submitter={submitter}
            chat={props.chat}
            layout="companion"
            title={title()}
            actions={actions}
            reducedMotion={motionOverride()}
            onOpenSession={async (server, session) => {
              const client = companion()

              if (!client) return ctx.t("connection.unavailable")
              const opened = await client.openSession({ server, session }, { signal: ctx.signal }).catch(() => false)

              return opened ? undefined : ctx.t("companion.launcher.noWindow")
            }}
          />
        </Show>
      </div>
    </div>
  )
}
