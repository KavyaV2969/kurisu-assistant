import { createKeyed } from "../sdk"
import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import { PresenceDot } from "./companion/presence"
import type { Presence } from "./companion/states"
import type { Expression } from "./model"
import type { Pack } from "./pack"

/**
 * The character's portrait: the expression's image, else the pack's declared fallback image, else the pack's emoji for
 * the expression (or its fallback), else the name's initial.
 * Main returns only a fixed `image/png` data representation for a declared expression. A failed decode is not retried,
 * so a broken file never blanks the portrait or loops. Key it by pack identity so a new character keeps no old state.
 */
export function Portrait(props: {
  /** The character pack whose declared expressions are shown. */
  pack: Pack
  /** The expression to show. */
  expression: Expression
  /** The character's display name. */
  name: string
  /** Accessible description, e.g. "Kurisu, thinking". */
  label: string
  /** `small` (default): panel header; `large`: expanded portrait; `taskbar`: the summon icon. */
  size?: "small" | "large" | "taskbar"
  /** The data URL main returned for one expression, if it has arrived. */
  asset(expression: Expression): string | undefined
  /** Whether that expression's image failed to decode in this view. */
  failed(expression: Expression): boolean
  /** Asks main for one expression's bounded image. Repeated calls are coalesced by the controller. */
  ensure(expression: Expression): void
  /** Records a decode failure so this expression is not tried again. */
  onFailed(expression: Expression): void
  /**
   * Subscribes to visual-novel sound beats; the portrait gives a short vertical shake on each. Omitted outside VN.
   *
   * @param listener - Runs once per beat.
   * @returns Removes the listener.
   */
  beats?: (listener: () => void) => () => void
  /** The status dot on the portrait's corner; omitted where the caller places its own, or where none is known. */
  presence?: Presence
}) {
  const [lost, setLost] = createSignal<ReadonlySet<string>>(new Set())
  let art: HTMLDivElement | undefined

  // Restarts the shake animation on each beat: removing the class and reading layout lets it run again at once.
  const shake = () => {
    if (!art) return
    art.classList.remove("kurisu-vibrate")
    void art.offsetHeight
    art.classList.add("kurisu-vibrate")
  }

  createKeyed(
    () => props.beats,
    (subscribe) => onCleanup(subscribe(shake)),
  )

  // Ask for the requested and fallback images when the pack or expression changes; main coalesces repeats.
  createKeyed(
    () => `${props.pack.id}@${props.pack.version}:${props.expression}`,
    () => {
      props.ensure(props.expression)
      props.ensure(props.pack.fallback)
    },
  )

  const source = createMemo(() => {
    const usable = (expression: Expression) =>
      props.failed(expression) || lost().has(expression) ? undefined : props.asset(expression)

    return usable(props.expression) ?? usable(props.pack.fallback)
  })

  const glyph = () => props.pack.emoji?.[props.expression] ?? props.pack.emoji?.[props.pack.fallback]

  // The art itself, and the two glitch copies drawn over it. Only the visible copy reports a decode failure.
  const content = (ghost: boolean) => (
    <Show
      when={source()}
      fallback={
        <span
          aria-hidden="true"
          classList={{ "text-[28px] leading-none": glyph() !== undefined && props.size !== "large" }}
        >
          {glyph() ?? props.name.slice(0, 1)}
        </span>
      }
    >
      {(url) => (
        <img
          src={url()}
          alt=""
          class="size-full object-cover"
          draggable={false}
          onError={() => {
            if (ghost) return

            const expression = props.asset(props.expression) === url() ? props.expression : props.pack.fallback
            props.onFailed(expression)
            setLost((current) => new Set([...current, expression]))
          }}
        />
      )}
    </Show>
  )

  return (
    <div class="relative shrink-0">
      <div
        class="flex items-center justify-center overflow-hidden bg-v2-background-bg-layer-02"
        classList={{
          "size-12 rounded-full text-16-medium": props.size === undefined || props.size === "small",
          "size-24 rounded-full text-16-medium": props.size === "taskbar",
          "size-52 rounded-3xl text-[72px]": props.size === "large",
        }}
        role="img"
        aria-label={props.label}
        data-expression={props.expression}
      >
        <div ref={art} class="flex size-full items-center justify-center">
          <div class="kurisu-glitch relative flex size-full items-center justify-center">
            {content(false)}
            <div aria-hidden="true" class="kurisu-ghost kurisu-ghost-a absolute inset-0 flex items-center justify-center">
              {content(true)}
            </div>
            <div aria-hidden="true" class="kurisu-ghost kurisu-ghost-b absolute inset-0 flex items-center justify-center">
              {content(true)}
            </div>
          </div>
        </div>
      </div>
      <Show when={props.presence}>
        {(presence) => (
          <PresenceDot
            presence={presence()}
            class={props.size === "large" ? "absolute end-1.5 top-1.5 size-3.5" : "absolute end-0.5 top-0.5 size-2.5"}
          />
        )}
      </Show>
    </div>
  )
}
