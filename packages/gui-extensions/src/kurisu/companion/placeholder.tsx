import { createSignal, For, onCleanup, Show, type Accessor, type JSX } from "solid-js"
import { useExtension } from "../../sdk/solid"
import type definition from "../index"
import { expressionOf, type CharacterState, type Overlay } from "./states"
import { openness, type CharacterRenderer, type HitArea, type Mouth } from "./renderer"

// A face per state: placeholder art only, replaced by sprites or Rive/Live2D behind the same interface.
const faces: Readonly<Record<CharacterState, string>> = {
  hidden: "",
  needs_permission: "✋",
  needs_answer: "💬",
  error: "😣",
  listening: "👂",
  speaking: "🗣️",
  working: "💻",
  long_task: "🍵",
  thinking: "🤔",
  finished: "🏁",
  attention: "👋",
  waking: "😪",
  idle: "🙂",
  bored: "🙄",
  sleeping: "😴",
}

// Background tint per state family, so the state also reads at a glance without the emoji.
const tints: Readonly<Record<CharacterState, string>> = {
  hidden: "",
  needs_permission: "bg-amber-500/30",
  needs_answer: "bg-amber-500/30",
  error: "bg-red-500/30",
  listening: "bg-sky-500/30",
  speaking: "bg-sky-500/20",
  working: "bg-violet-500/25",
  long_task: "bg-violet-500/15",
  thinking: "bg-violet-500/20",
  finished: "bg-sky-500/25",
  attention: "bg-amber-500/20",
  waking: "bg-v2-background-bg-layer-02",
  idle: "bg-v2-background-bg-layer-02",
  bored: "bg-v2-background-bg-layer-02",
  sleeping: "bg-v2-background-bg-layer-01",
}

// Gentle motion for states that are about activity; none for the idle family (annoyance budget).
const motion: Readonly<Partial<Record<CharacterState, string>>> = {
  thinking: "animate-pulse",
  attention: "animate-bounce",
  needs_permission: "animate-pulse",
  needs_answer: "animate-pulse",
}

const badges: Readonly<Record<Overlay, string>> = {
  disconnected: "🔌",
  unsure: "❓",
  strained: "🥵",
  tired: "🥱",
  low_battery: "🪫",
}

// Startled at being picked up: the face while the user Alt-drags the character.
const grabbedFace = "😳"

const empty: HitArea = { x: 0, y: 0, width: 0, height: 0 }

/**
 * The placeholder character (SPEC.md §6, implementation 1): a tinted circle with a face per state, overlay badges, a
 * mouth bar and a text label, so the state is never conveyed by animation alone. It implements `CharacterRenderer`
 * and hands it to `controller`; whoever owns the state machine drives it.
 */
export function PlaceholderRenderer(props: {
  /** The character's display name, from the persona pack. */
  name: string
  /** The state to start with. */
  state?: CharacterState
  /**
   * Pack portrait; emoji remains the fallback while a pack is unavailable. It is called once, so it gets an accessor:
   * the expression changes with the state.
   */
  portrait?: (expression: Accessor<string>) => JSX.Element
  /** Which way a label wider than the character runs, so it stays on screen; to the right by default. */
  grow?: "left" | "right"
  /** Receives the renderer once it is mounted. */
  controller(renderer: CharacterRenderer): void
}) {
  const ctx = useExtension<typeof definition>()
  const [state, setState] = createSignal<CharacterState>(props.state ?? "idle")
  const [overlays, setOverlays] = createSignal<readonly Overlay[]>([])
  const [mouth, setMouth] = createSignal(0)
  const [reduced, setReduced] = createSignal(false)
  const [grabbed, setGrabbed] = createSignal(false)
  let disposed = false
  let root: HTMLDivElement | undefined
  let face: HTMLDivElement | undefined

  const label = () => {
    if (grabbed()) return ctx.t("companion.label", { name: props.name, state: ctx.t("companion.grabbed") })

    const words = [ctx.t(`companion.state.${state()}`), ...overlays().map((item) => ctx.t(`companion.overlay.${item}`))]

    return ctx.t("companion.label", { name: props.name, state: words.join(", ") })
  }

  const renderer: CharacterRenderer = {
    setState(next, layers) {
      if (disposed) return
      setState(next)
      setOverlays(layers)
    },
    setMouth(next: Mouth) {
      if (!disposed) setMouth(openness(next))
    },
    setReducedMotion(next) {
      if (!disposed) setReduced(next)
    },
    setGrabbed(next) {
      if (!disposed) setGrabbed(next)
    },
    getHitArea() {
      if (disposed || state() === "hidden" || !root || !face) return empty
      const outer = root.getBoundingClientRect()
      const inner = face.getBoundingClientRect()

      return { x: inner.left - outer.left, y: inner.top - outer.top, width: inner.width, height: inner.height }
    },
    dispose() {
      disposed = true
    },
  }

  props.controller(renderer)
  onCleanup(() => renderer.dispose())

  return (
    <div
      ref={root}
      class="inline-flex w-24 flex-col items-center gap-1"
      data-component="companion-placeholder"
      data-state={state()}
    >
      <Show when={state() !== "hidden"}>
        <div
          ref={face}
          role="img"
          aria-label={label()}
          title={label()}
          class={`relative flex size-24 items-center justify-center rounded-full text-[44px] ring-1 ring-v2-icon-icon-accent/40 ${grabbed() ? "bg-v2-icon-icon-accent/20" : tints[state()]}`}
          classList={{
            [motion[state()] ?? ""]: !grabbed() && !reduced() && !!motion[state()],
            "motion-reduce:animate-none": true,
          }}
        >
          <Show
            when={props.portrait}
            fallback={
              <span aria-hidden="true" class="kurisu-glitch">
                {grabbed() ? grabbedFace : faces[state()]}
              </span>
            }
          >
            {(portrait) => portrait()(() => (grabbed() ? "embarrassed" : expressionOf(state())))}
          </Show>
          <span
            aria-hidden="true"
            class="absolute bottom-3 left-1/2 w-6 -translate-x-1/2 rounded-full bg-v2-text-text-base"
            style={{ height: `${Math.round(2 + mouth() * 10)}px`, opacity: mouth() > 0 ? 0.8 : 0 }}
          />
          <div class="absolute end-0 top-0 flex gap-0.5" aria-hidden="true">
            <For each={overlays()}>{(overlay) => <span class="text-[18px]">{badges[overlay]}</span>}</For>
          </div>
        </div>
        <div class="flex w-full [justify-content:safe_center]" dir={props.grow === "left" ? "rtl" : "ltr"}>
          <span dir="auto" class="shrink-0 whitespace-nowrap rounded-full bg-v2-background-bg-layer-01/90 px-2 text-12-medium text-v2-text-text-base shadow-sm">
            {grabbed() ? ctx.t("companion.grabbed") : ctx.t(`companion.state.${state()}`)}
          </span>
        </div>
      </Show>
    </div>
  )
}
