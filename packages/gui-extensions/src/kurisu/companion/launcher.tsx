import { Button } from "@opencode/ui/button"
import { SegmentedControl, SegmentedControlItem } from "@opencode/ui/segmented-control"
import type { Accessor } from "solid-js"
import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import type { IpcClient, Live } from "../../sdk/core"
import { createKeyed, createLatest } from "../../sdk/reactive"
import { useExtension } from "../../sdk/solid"
import type { ActivityLine } from "../activity"
import { ActivityList } from "../activity-view"
import { card } from "../agent"
import type { ExecutionSnapshot, Kurisu } from "../contract"
import type definition from "../index"
import type { Expression, Mode } from "../model"
import type { Pack } from "../pack"
import { Portrait } from "../portrait"
import type { WindowState } from "../window"
import type { CompanionView, KurisuCompanion } from "./contract"

type Companion = IpcClient<typeof KurisuCompanion.spec>

type Execution = IpcClient<typeof Kurisu.spec>

// The portrait's expression for the character's state; placeholder mapping until the personality layer (Phase 7).
const expressionOf = (state: CompanionView["state"] | undefined): Expression => {
  if (state === "thinking" || state === "working" || state === "long_task") return "thinking"

  if (state === "success") return "happy"

  if (state === "error" || state === "needs_permission") return "worried"

  return "neutral"
}

const active = <T,>(live: Live<T>) => (live.status === "active" ? live.value : undefined)

/**
 * The summonable companion's window (SPEC.md §3.5). Collapsed, a command bar: portrait, mode and one input line. Enter
 * sends the text through main to an app window's submitter (the same path as the panel) and expands to follow the
 * task; Esc hides the window while work continues. The expanded layout here is the interim one (status and activity);
 * the full companion layout replaces it in Phase 4b-2.
 */
export default function Launcher(props: {
  companion: Accessor<Live<Companion>>
  kurisu: Accessor<Live<Execution>>
  shared: WindowState
  pack: Pack
  name: string
  run: Accessor<ExecutionSnapshot | undefined>
  activity: Accessor<readonly ActivityLine[]>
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

  const shown = createMemo(() => {
    const snapshot = props.run()

    return snapshot ? card(snapshot) : undefined
  })

  const choose = (next: Mode) => {
    const client = active(props.kurisu())

    if (!client) return
    props.shared.choose(next)
    client.setMode(next, { signal: ctx.signal }).catch(() => {
      if (!ctx.signal.aborted) props.shared.choose(undefined)
    })
  }

  const send = async () => {
    const value = text().trim()
    const client = companion()

    if (!value || !client || sending()) return

    if (mode() !== "agent") return void setNotice(ctx.t("companion.launcher.chat"))
    setSending(true)
    setNotice(undefined)

    try {
      const reply = await client.submit(value, { signal: ctx.signal })

      if (reply.message) return void setNotice(reply.message)
      setText("")
      await client.expand({ signal: ctx.signal })
    } catch {
      if (!ctx.signal.aborted) setNotice(ctx.t("companion.launcher.noAnswer"))
    } finally {
      if (!ctx.signal.aborted) setSending(false)
    }
  }

  const call = (run: (client: Companion) => Promise<void>) => {
    const client = companion()

    if (client) void run(client).catch(() => undefined)
  }

  // Each time the window is summoned, the input takes focus.
  createKeyed(
    () => (view()?.launcher === "hidden" ? undefined : view()?.launcher),
    () => queueMicrotask(() => input?.focus()),
  )

  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return
    event.preventDefault()
    call((client) => client.dismiss())
  }

  document.addEventListener("keydown", onKey)
  onCleanup(() => document.removeEventListener("keydown", onKey))

  return (
    <div class="flex h-screen w-screen p-1" data-component="companion-launcher" data-launcher={view()?.launcher ?? "none"}>
      <div class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-v2-border-border-base bg-v2-background-bg-layer-01 shadow-xl">
        <Show when={expanded()}>
          <div class="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 pt-3">
            <div class="text-12-medium text-v2-text-text-base">
              {props.name} · {ctx.t(`companion.state.${view()?.state ?? "idle"}`)}
            </div>
            <Show
              when={shown()}
              fallback={<div class="text-12-regular text-v2-text-text-muted">{ctx.t("companion.launcher.noTask")}</div>}
            >
              {(current) => (
                <div class="text-12-regular text-v2-text-text-base">{ctx.t(`run.status.${current().status}`)}</div>
              )}
            </Show>
            <ActivityList lines={props.activity()} />
          </div>
        </Show>
        <Show when={notice()}>
          {(message) => (
            <div role="alert" class="px-4 pt-2 text-12-regular text-amber-600">
              {message()}
            </div>
          )}
        </Show>
        <form
          class="flex h-[68px] shrink-0 items-center gap-3 px-3"
          onSubmit={(event) => {
            event.preventDefault()
            void send()
          }}
        >
          <Portrait
            pack={props.pack}
            expression={expressionOf(view()?.state)}
            name={props.name}
            label={ctx.t("companion.label", {
              name: props.name,
              state: ctx.t(`companion.state.${view()?.state ?? "idle"}`),
            })}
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
          <input
            ref={input}
            class="min-w-0 flex-1 bg-transparent text-14-regular text-v2-text-text-base outline-none placeholder:text-v2-text-text-muted"
            aria-label={ctx.t("companion.launcher.placeholder")}
            placeholder={ctx.t("companion.launcher.placeholder")}
            value={text()}
            disabled={sending()}
            onInput={(event) => setText(event.currentTarget.value)}
          />
          <Button
            type="button"
            variant="ghost"
            size="small"
            onClick={() => call((client) => (expanded() ? client.collapse() : client.expand()))}
          >
            {expanded() ? ctx.t("companion.launcher.collapse") : ctx.t("companion.launcher.expand")}
          </Button>
          <Button type="button" variant="ghost" size="small" onClick={() => call((client) => client.dismiss())}>
            {ctx.t("companion.launcher.close")}
          </Button>
        </form>
      </div>
    </div>
  )
}
