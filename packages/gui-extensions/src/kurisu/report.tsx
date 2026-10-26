import { For, Show, type JSX } from "solid-js"
import { useExtension, type SessionRef } from "../sdk"
import type { Report } from "./contract"
import type definition from "./index"

/** One labelled part of the report; renders nothing when empty unless `always` is set. */
function Part(props: { title: string; count: number; always?: boolean; children: JSX.Element }) {
  return (
    <Show when={props.always || props.count > 0}>
      <section class="flex flex-col gap-1" aria-label={props.title}>
        <h4 class="text-12-medium">{props.title}</h4>
        {props.children}
      </section>
    </Show>
  )
}

/**
 * C's factual report for one submission. Observations (tools, changes), the agent's own words and verification stay in
 * separate, labelled parts: the agent's summary is never presented as a result, and an empty verification list says
 * so. Paths and commands are isolated left-to-right so they stay readable in right-to-left languages.
 */
export function ReportView(props: {
  /** The report. */
  report: Report
  /** The newest report version the run's snapshot names; a higher one means this copy is outdated. */
  latest: number | undefined
  /** The routed session, when it is the run's own; changed files then open in it. */
  session: SessionRef | undefined
  /** Fetches the newest version again. */
  onRefresh(): void
}) {
  const ctx = useExtension<typeof definition>()
  const outdated = () => props.latest !== undefined && props.latest > props.report.version

  const openFile = (file: string) => {
    const session = props.session

    if (session) ctx.links.open({ href: file, exact: true, session })
  }

  return (
    <div class="flex flex-col gap-2 border-t border-v2-border-border-muted pt-2 text-12-regular">
      <div class="flex items-center justify-between gap-2">
        <span class="text-12-medium">
          {ctx.t(props.report.complete ? "report.title" : "report.title.incomplete", { version: props.report.version })}
        </span>
        <Show when={outdated()}>
          <button type="button" class="underline-offset-2 hover:underline" onClick={() => props.onRefresh()}>
            {ctx.t("report.newer")}
          </button>
        </Show>
      </div>

      <Part title={ctx.t("report.assessment")} count={props.report.agentAssessment.length}>
        <span class="text-v2-text-text-muted">{ctx.t("report.assessment.note")}</span>
        <For each={props.report.agentAssessment}>
          {(item) => (
            <blockquote class="whitespace-pre-wrap border-s-2 border-v2-border-border-base ps-2">
              {item.excerpt.text}
              <Show when={!item.excerpt.complete}>
                <span class="text-v2-text-text-muted"> {ctx.t("report.shortened")}</span>
              </Show>
            </blockquote>
          )}
        </For>
      </Part>

      <Part title={ctx.t("report.tools")} count={props.report.tools.length}>
        <ul class="flex flex-col gap-1">
          <For each={props.report.tools}>
            {(tool) => (
              <li class="flex flex-col">
                <span>
                  <span class="text-12-medium" dir="ltr">
                    {tool.name}
                  </span>{" "}
                  · {ctx.t(`report.tool.${tool.status}`)}
                  <Show when={tool.shell?.exit !== undefined}>
                    {" "}
                    · {ctx.t("report.exit", { code: String(tool.shell?.exit) })}
                  </Show>
                  <Show when={tool.shell?.background}> · {ctx.t("report.background")}</Show>
                </span>
                <Show when={tool.error}>
                  {(error) => <span class="text-text-danger-base">{error().message}</span>}
                </Show>
                <Show when={tool.excerpt}>
                  {(excerpt) => (
                    <pre class="max-h-24 overflow-auto whitespace-pre-wrap break-all font-mono text-v2-text-text-muted" dir="ltr">
                      {excerpt().text}
                    </pre>
                  )}
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Part>

      <Part title={ctx.t("report.changes")} count={props.report.changes.length}>
        <ul class="flex flex-col gap-1">
          <For each={props.report.changes}>
            {(change) => (
              <li class="flex flex-col">
                <span class="text-v2-text-text-muted">{ctx.t(`report.change.${change.attribution}`)}</span>
                <For each={change.files}>
                  {(file) => (
                    <Show
                      when={props.session}
                      fallback={
                        <span class="break-all font-mono" dir="ltr">
                          {file}
                        </span>
                      }
                    >
                      <button
                        type="button"
                        class="self-start break-all text-start font-mono underline-offset-2 hover:underline"
                        dir="ltr"
                        onClick={() => openFile(file)}
                      >
                        {file}
                      </button>
                    </Show>
                  )}
                </For>
                <Show when={!change.complete}>
                  <span class="text-v2-text-text-muted">{ctx.t("report.shortened")}</span>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Part>

      <Part title={ctx.t("report.verification")} count={props.report.verification.length} always>
        <Show
          when={props.report.verification.length > 0}
          fallback={<span class="text-v2-text-text-muted">{ctx.t("report.verification.none")}</span>}
        >
          <For each={props.report.verification}>
            {(item) => (
              <span>
                {item.criterion} · {ctx.t(`report.verification.${item.result}`)}
              </span>
            )}
          </For>
        </Show>
      </Part>

      <Part title={ctx.t("report.outstanding")} count={props.report.outstanding.length}>
        <For each={props.report.outstanding}>
          {(item) => (
            <span>
              {ctx.t(`report.outstanding.${item.kind}`)}: {item.summary}
            </span>
          )}
        </For>
      </Part>

      <Part title={ctx.t("report.residual")} count={props.report.residual.state === "none-known" ? 0 : 1}>
        <span>{ctx.t(`report.residual.${props.report.residual.state}`)}</span>
        <For each={props.report.residual.items}>{(item) => <span dir="ltr">{item}</span>}</For>
      </Part>

      <Part title={ctx.t("report.gaps")} count={props.report.gaps.length}>
        <For each={props.report.gaps}>{(gap) => <span class="text-v2-text-text-muted">{gap.description}</span>}</For>
      </Part>
    </div>
  )
}
