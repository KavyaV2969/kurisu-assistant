import { Button } from "@opencode/ui/button"
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { useExtension } from "../sdk"
import type { Blips } from "./audio/blips"
import type definition from "./index"
import type { DialogueEntry, DialogueSegment, Expression } from "./model"
import type { Presentation, Reveal } from "./presentation"

/** How the dialogue renders; every field is read when it is used, so a change applies mid-reveal. */
export interface DialogueProps {
  /** Conversation history, oldest first. */
  readonly entries: readonly DialogueEntry[]
  /** The character's display name for entries of the currently selected pack. */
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
   * The id of the one entry that may reveal and play. Everything else is history: restored pages, an old conversation,
   * a reconnect read, or a reply the foreground view does not own. Undefined makes every entry silent.
   */
  readonly fresh?: string
  /** Whether an older page can be fetched from main. */
  readonly hasEarlier?: boolean
  /** An earlier page is being fetched. */
  readonly earlier?: boolean
  /** Fetches the preceding page. */
  onEarlier?(): void
  /** Whether the reading window is detached from the newest page. */
  readonly hasLatest?: boolean
  /** Returns to the newest page. */
  onLatest?(): void
  /**
   * The expression of the segment being revealed, or undefined when nothing is revealing.
   *
   * @param expression - The active segment's expression.
   */
  onExpression(expression: Expression | undefined): void
}

/**
 * One dialogue renderer for every presentation. Freshness is explicit: an entry reveals and makes sound only while the
 * caller marks its id as `fresh`. Entries loaded after mount, restored history and replies owned by another view are
 * shown at once and silently.
 */
export function Dialogue(props: DialogueProps) {
  const ctx = useExtension<typeof definition>()

  const live = createMemo(() => {
    const last = props.entries.at(-1)

    return last?.kind === "character" && !last.legacy && last.id === props.fresh ? last : undefined
  })

  const history = createMemo(() => (live() ? props.entries.slice(0, -1) : props.entries))

  return (
    <>
      <Show when={props.hasEarlier}>
        <Button class="self-center" size="small" variant="ghost" disabled={props.earlier} onClick={() => props.onEarlier?.()}>
          {props.earlier ? ctx.t("dialogue.loadingEarlier") : ctx.t("dialogue.loadEarlier")}
        </Button>
      </Show>
      <Show when={props.hasLatest}>
        <Button class="self-center" size="small" variant="neutral" onClick={() => props.onLatest?.()}>
          {ctx.t("dialogue.loadLatest")}
        </Button>
      </Show>
      <For each={history()}>
        {(entry) => (
          <Show
            when={entry.kind === "character" ? entry : undefined}
            fallback={
              <Show
                when={entry.kind === "notice" ? entry : undefined}
                fallback={
                  <p class="max-w-[85%] self-end whitespace-pre-wrap rounded-[6px] bg-v2-background-bg-layer-02 px-3 py-2 text-13-regular">
                    {entry.kind === "user" ? entry.text : ""}
                  </p>
                }
              >
                {(notice) => (
                  <p class="max-w-[85%] self-start text-12-regular text-v2-text-text-muted" role="status">
                    {ctx.t(`dialogue.outcome.${notice().failure}`)}
                    <Show when={notice().failure === "failed" ? notice().reason : undefined}>
                      {(reason) => ` ${ctx.t(`character.reason.${reason()}`)}`}
                    </Show>
                  </p>
                )}
              </Show>
            }
          >
            {(character) => (
              <div class="flex max-w-[85%] flex-col gap-1 self-start">
                <span class="text-12-medium text-v2-text-text-muted">
                  {character().current === false
                    ? ctx.t("dialogue.historical", { name: character().name ?? ctx.t("dialogue.unknownCharacter") })
                    : (character().name ?? props.name)}
                </span>
                <For each={character().segments}>
                  {(segment) => <p class="whitespace-pre-wrap text-13-regular">{segment.text}</p>}
                </For>
              </div>
            )}
          </Show>
        )}
      </For>
      <Show when={live()} keyed>
        {(entry) => (
          <Revealing
            segments={entry.segments}
            name={entry.name ?? props.name}
            presentation={props.presentation}
            reveal={props.reveal}
            reducedMotion={props.reducedMotion}
            blips={props.blips}
            skip={ctx.t("dialogue.skip")}
            onExpression={props.onExpression}
          />
        )}
      </Show>
    </>
  )
}

/** The props one fresh segment list reveals with; the same path serves chat and narration. */
export interface RevealingProps {
  /** The segments to reveal. */
  readonly segments: readonly DialogueSegment[]
  /** The speaker shown above the text. */
  readonly name: string
  /** The presentation that renders (after any fallback). */
  readonly presentation: Presentation
  /** Visual Novel reveal style. */
  readonly reveal: Reveal
  /** The user asked for reduced motion; text appears at once. */
  readonly reducedMotion: boolean
  /** The window's blip player. */
  readonly blips: Blips
  /** The skip control's label. */
  readonly skip: string
  /**
   * The expression of the segment being revealed, or undefined when nothing is revealing.
   *
   * @param expression - The active segment's expression.
   */
  onExpression(expression: Expression | undefined): void
}

/** Reveals one fresh segment list with typewriter text and blips; used by a fresh reply and fresh narration. */
export function Revealing(props: RevealingProps) {
  const segments: readonly DialogueSegment[] = props.segments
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
