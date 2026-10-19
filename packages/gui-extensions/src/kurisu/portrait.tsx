import { createSignal, Show } from "solid-js"
import type { Expression } from "./model"
import type { Pack } from "./pack"

/**
 * The character's portrait: the expression's image, else the pack's fallback image, else the name's initial. An image
 * that fails to load is not tried again, so a broken file never blanks the portrait or retries in a loop. Key it by
 * `pack.id` so a new character starts with no failed images of the old one.
 */
export function Portrait(props: {
  /** The character pack. */
  pack: Pack
  /** The expression to show. */
  expression: Expression
  /** The character's display name. */
  name: string
  /** Accessible description, e.g. "Kurisu, thinking". */
  label: string
  /** `small` (default): the panel header. `large`: the summonable companion's portrait. */
  size?: "small" | "large"
}) {
  const [failed, setFailed] = createSignal<ReadonlySet<string>>(new Set())

  const source = () => {
    const usable = (url: string | undefined) => (url && !failed().has(url) ? url : undefined)

    return usable(props.pack.images[props.expression]) ?? usable(props.pack.images[props.pack.fallback])
  }

  return (
    <div
      class="flex shrink-0 items-center justify-center overflow-hidden bg-v2-background-bg-layer-02"
      classList={{
        "size-12 rounded-full text-16-medium": props.size !== "large",
        "size-52 rounded-3xl text-[72px]": props.size === "large",
      }}
      role="img"
      aria-label={props.label}
      data-expression={props.expression}
    >
      <Show when={source()} fallback={<span aria-hidden="true">{props.name.slice(0, 1)}</span>}>
        {(url) => (
          <img
            src={url()}
            alt=""
            class="size-full object-cover"
            draggable={false}
            onError={() => setFailed((current) => new Set([...current, url()]))}
          />
        )}
      </Show>
    </div>
  )
}
