import { createMemo, Show } from "solid-js"
import { Surface } from "@opencode/gui-extensions/sdk"
import { useExtensionHost } from "./host"
import { Contribution } from "./render"

/**
 * The whole content of a surface window: the `Surface` contribution `extension` registered under `id`, rendered with
 * the extension's context and error isolation once the host is ready. Renders nothing while that extension is loading,
 * disabled or has no such surface. Session and layout APIs keep their defaults here: there is no app shell.
 */
export function ExtensionSurface(props: { extension: string; id: string }) {
  const host = useExtensionHost()

  const item = createMemo(() =>
    host.items(Surface).find((entry) => entry.extension === props.extension && entry.value.id === props.id),
  )

  return (
    <Show when={host.ready() ? item() : undefined} keyed>
      {(entry) => <Contribution extension={entry.extension}>{() => entry.value.render()}</Contribution>}
    </Show>
  )
}
