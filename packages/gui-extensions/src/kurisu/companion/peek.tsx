import { createMemo, Show } from "solid-js"
import { useExtension } from "../../sdk/solid"
import { card, waiting } from "../agent"
import type { ExecutionSnapshot } from "../contract"
import type definition from "../index"
import type { CompanionView } from "./contract"
import { PresenceDot } from "./presence"
import { presenceOf } from "./states"

/**
 * The peek card (SPEC.md §3.1): what the character is doing and, when a task exists, its one-line status and the
 * requests waiting for the user. Read-only: acting on a task happens in KURISU's full view.
 */
export function Peek(props: { name: string; view: CompanionView; run: ExecutionSnapshot | undefined }) {
  const ctx = useExtension<typeof definition>()
  const shown = createMemo(() => (props.run ? card(props.run) : undefined))
  const count = () => waiting(props.run)

  // Narration is shown only when it belongs to the exact task in the card; history reads stay silent.
  const narration = () => {
    const line = props.view.narration

    if (!props.run || line?.state !== "ready" || line.text === undefined) return undefined

    if (line.run !== props.run.run) return undefined

    if (line.submission !== undefined && line.submission !== props.run.submission?.id) return undefined

    return line.text
  }

  return (
    <div
      role="status"
      data-component="companion-peek"
      class="w-64 rounded-xl border border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 py-2 shadow-lg"
    >
      <div class="flex items-center gap-1.5 text-12-medium text-v2-text-text-base">
        <Show when={presenceOf(props.view.state)}>
          {(presence) => <PresenceDot presence={presence()} class="size-2 shrink-0" />}
        </Show>
        <span>
          {props.name} · {ctx.t(`companion.state.${props.view.state}`)}
        </span>
      </div>
      <Show when={narration()}>
        {(line) => <div class="line-clamp-3 text-12-regular text-v2-text-text-base">{line()}</div>}
      </Show>
      <Show
        when={shown()}
        fallback={<div class="text-12-regular text-v2-text-text-muted">{ctx.t("companion.peek.noTask")}</div>}
      >
        {(current) => (
          <>
            <div class="text-12-regular text-v2-text-text-base">{ctx.t(`run.status.${current().status}`)}</div>
            <Show when={current().error}>
              {(error) => <div class="line-clamp-2 text-12-regular text-v2-text-text-muted">{error()}</div>}
            </Show>
            <Show when={count() > 0}>
              <div class="text-12-medium text-amber-600">{ctx.plural("companion.peek.waiting", count())}</div>
            </Show>
          </>
        )}
      </Show>
    </div>
  )
}
