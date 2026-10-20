import { createSignal, For, Match, Show, Switch } from "solid-js"
import { useExtension } from "../sdk"
import type { ActivityLine } from "./activity"
import type definition from "./index"

// The marker each tool phase starts its line with.
const markers = { running: "›", done: "✓", failed: "✗" } as const

// Lines shown before "Show all".
const recent = 8

/**
 * The agent's activity as a compact, terminal-style transcript: › running, ✓ done, ✗ failed, ! waiting for you.
 * Screen readers are not told about every line as it changes (`aria-live="off"`); the card's status and the request
 * rows already announce what needs the user. Tool names, outputs and errors stay left-to-right.
 */
export function ActivityList(props: {
  /** Lines, oldest first. */
  lines: readonly ActivityLine[]
}) {
  const ctx = useExtension<typeof definition>()
  const [all, setAll] = createSignal(false)
  const shown = () => (all() ? props.lines : props.lines.slice(-recent))

  return (
    <Show when={props.lines.length > 0}>
      <section class="flex flex-col gap-0.5" aria-label={ctx.t("activity.label")}>
        <ul class="flex flex-col gap-0.5 font-mono text-12-regular" aria-live="off">
          <For each={shown()}>
            {(item) => (
              <li class="flex min-w-0 gap-1.5" data-kind={item.kind}>
                <Switch>
                  <Match when={item.kind === "tool" ? item : undefined}>
                    {(tool) => (
                      <>
                        <span
                          aria-hidden="true"
                          classList={{
                            "text-v2-text-text-muted": tool().phase === "running",
                            "text-text-danger-base": tool().phase === "failed",
                          }}
                        >
                          {markers[tool().phase]}
                        </span>
                        <span class="sr-only">{ctx.t(`activity.tool.${tool().phase}`)}</span>
                        <span class="shrink-0" dir="ltr">
                          {tool().name}
                        </span>
                        <Show when={tool().summary}>
                          {(summary) => (
                            <span class="truncate" dir="ltr" title={summary()}>
                              {summary()}
                            </span>
                          )}
                        </Show>
                        <Show when={tool().error ?? tool().output}>
                          {(detail) => (
                            <span
                              class="truncate"
                              classList={{
                                "text-text-danger-base": tool().phase === "failed",
                                "text-v2-text-text-muted": tool().phase !== "failed",
                              }}
                              dir="ltr"
                              title={detail()}
                            >
                              — {detail()}
                            </span>
                          )}
                        </Show>
                      </>
                    )}
                  </Match>
                  <Match when={item.kind === "agent" ? item : undefined}>
                    {(agent) => (
                      <span class="min-w-0 whitespace-pre-wrap font-sans">
                        <span class="text-v2-text-text-muted">{ctx.t("activity.agent")} </span>
                        {agent().text}
                        <Show when={!agent().final}>…</Show>
                      </span>
                    )}
                  </Match>
                  <Match when={item.kind === "request" ? item : undefined}>
                    {(request) => (
                      <span
                        class="min-w-0 truncate font-sans"
                        classList={{ "text-v2-text-text-muted": !request().pending }}
                      >
                        <span aria-hidden="true">{request().pending ? "! " : "· "}</span>
                        {ctx.t(`activity.request.${request().request}`)}: {request().summary}
                        <Show when={!request().pending}> {ctx.t("activity.request.settled")}</Show>
                      </span>
                    )}
                  </Match>
                  <Match when={item.kind === "run" ? item : undefined}>
                    {(run) => (
                      <span class="font-sans text-v2-text-text-muted">
                        {ctx.t(`activity.run.${run().change}`)}
                        <Show when={run().end}>{(end) => <> ({ctx.t(`activity.end.${end()}`)})</>}</Show>
                      </span>
                    )}
                  </Match>
                  <Match when={item.kind === "connection" ? item : undefined}>
                    {(connection) => (
                      <span class="font-sans text-v2-text-text-muted">
                        {ctx.t("activity.connection", { change: connection().change })}
                      </span>
                    )}
                  </Match>
                </Switch>
              </li>
            )}
          </For>
        </ul>
        <Show when={props.lines.length > recent}>
          <button
            type="button"
            class="self-start text-12-regular text-v2-text-text-muted underline-offset-2 hover:underline"
            aria-expanded={all()}
            onClick={() => setAll((value) => !value)}
          >
            {all() ? ctx.t("activity.less") : ctx.t("activity.all", { count: String(props.lines.length) })}
          </button>
        </Show>
      </section>
    </Show>
  )
}
