import { Button } from "@opencode/ui/button"
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { useExtension } from "../sdk"
import type { Blips } from "./audio/blips"
import type definition from "./index"
import { page, recent, type DialogueEntry, type DialogueSegment, type Expression } from "./model"
import type { Presentation, Reveal } from "./presentation"

type CharacterEntry = Extract<DialogueEntry, { kind: "character" }>

/** How the dialogue renders; every field is read when it is used, so a change applies mid-reveal. */
export interface DialogueProps {
  /** Conversation history, oldest first. */
  readonly entries: readonly DialogueEntry[]
  /** The character's display name. */
  readonly name: string
  /** The presentation that renders (after any fallback). */
  readonly presentation: Presentation
  /** Visual Novel reveal style. */
  readonly reveal: Reveal
  /** The user asked for reduced motion; text appears at once. */
  readonly reducedMotion: boolean
  /** The window's blip player. */
  readonly blips: Blips
  /**
   * The expression of the segment being revealed, or undefined when nothing is revealing.
   *
   * @param expression - The active segment's expression.
   */
  onExpression(expression: Expression | undefined): void
}

/**
 * One dialogue renderer for every presentation. Entries present when it mounts (history, or the state after a reload)
 * show at once and make no sound; only a character entry that arrives later is revealed. Switching presentation never
 * asks for new dialogue: it changes how the same segments show, and stops sound that no longer fits.
 */
export function Dialogue(props: DialogueProps) {
  const ctx = useExtension<typeof definition>()
  // Read once: entries already here at mount are history.
  const seen = new Set(props.entries.map((entry) => entry.id))

  const live = createMemo(() => {
    const last = props.entries.at(-1)

    return last?.kind === "character" && !seen.has(last.id) ? last : undefined
  })

  // Only the newest page is on screen; earlier entries load a page at a time on request.
  const [limit, setLimit] = createSignal(page)
  const history = createMemo(() => recent(live() ? props.entries.slice(0, -1) : props.entries, limit()))

  return (
    <>
      <Show when={history().hidden > 0}>
        <Button class="self-center" size="small" variant="ghost" onClick={() => setLimit((current) => current + page)}>
          {ctx.plural("dialogue.earlier", history().hidden)}
        </Button>
      </Show>
      <For each={history().shown}>
        {(entry) => (
          <Show
            when={entry.kind === "character" ? entry : undefined}
            fallback={
              <p class="max-w-[85%] self-end whitespace-pre-wrap rounded-[6px] bg-v2-background-bg-layer-02 px-3 py-2 text-13-regular">
                {entry.kind === "user" ? entry.text : ""}
              </p>
            }
          >
            {(character) => (
              <div class="flex max-w-[85%] flex-col gap-1 self-start">
                <span class="text-12-medium text-v2-text-text-muted">{props.name}</span>
                <For each={character().segments}>
                  {(segment) => <p class="whitespace-pre-wrap text-13-regular">{segment.text}</p>}
                </For>
              </div>
            )}
          </Show>
        )}
      </For>
      <Show when={live()} keyed>
        {(entry) => <Revealing entry={entry} {...props} skip={ctx.t("dialogue.skip")} />}
      </Show>
    </>
  )
}

/** The newest character entry while it reveals; keyed by entry, so each new response starts its own reveal. */
function Revealing(props: DialogueProps & { entry: CharacterEntry; skip: string }) {
  const segments: readonly DialogueSegment[] = props.entry.segments
  const total = segments.reduce((sum, segment) => sum + segment.text.length, 0)
  const [shown, setShown] = createSignal(0)
  // Typewriter text is paced to finish within eight seconds, the longest an extended effect may run.
  const step = Math.min(30, Math.max(8, Math.floor(8000 / Math.max(1, total))))
  let timer: ReturnType<typeof setInterval> | undefined

  const animated = () => props.presentation === "vn" && props.reveal === "typewriter" && !props.reducedMotion

  // The segment the reveal is in, and its expression.
  const active = (count: number) => {
    let left = count

    for (const segment of segments) {
      if (left < segment.text.length) return segment
      left -= segment.text.length
    }

    return segments.at(-1)
  }

  const finish = (silence: boolean) => {
    if (timer !== undefined) clearInterval(timer)
    timer = undefined
    setShown(total)
    props.onExpression(undefined)

    if (silence) props.blips.stop()
  }

  const tick = () => {
    // Presentation changed mid-reveal: show everything, and silence sound that no longer fits.
    if (!animated()) return finish(true)
    const next = shown() + 1
    const segment = active(next - 1)
    const character = segment ? segment.text[next - 1 - offset(segment)] : undefined

    setShown(next)
    props.onExpression(segment?.expression)

    if (character && character.trim() !== "") props.blips.tick()

    if (next >= total) finish(false)
  }

  // The character count before a segment, for indexing into its text.
  const offset = (segment: DialogueSegment) => {
    let sum = 0

    for (const item of segments) {
      if (item === segment) return sum
      sum += item.text.length
    }

    return sum
  }

  if (animated() && total > 0) {
    props.onExpression(segments[0]?.expression)
    timer = setInterval(tick, step)
  } else {
    finish(false)

    if (props.presentation === "vn" && total > 0) props.blips.cue()
  }

  onCleanup(() => {
    if (timer !== undefined) clearInterval(timer)
    props.blips.stop()
    props.onExpression(undefined)
  })

  // The visible text of one segment after `shown` characters.
  const visible = (segment: DialogueSegment) => segment.text.slice(0, Math.max(0, shown() - offset(segment)))

  return (
    <div class="flex max-w-[85%] flex-col gap-1 self-start">
      <span class="text-12-medium text-v2-text-text-muted">{props.name}</span>
      {/* Screen readers get the whole response once; the revealing copy is hidden from them. */}
      <span class="sr-only">{segments.map((segment) => segment.text).join(" ")}</span>
      <div aria-hidden="true" class="flex flex-col gap-1">
        <For each={segments}>
          {(segment) => (
            <Show when={visible(segment) !== ""}>
              <p class="whitespace-pre-wrap text-13-regular">{visible(segment)}</p>
            </Show>
          )}
        </For>
      </div>
      <Show when={shown() < total}>
        <Button class="self-start" size="small" variant="ghost" onClick={() => finish(true)}>
          {props.skip}
        </Button>
      </Show>
    </div>
  )
}
