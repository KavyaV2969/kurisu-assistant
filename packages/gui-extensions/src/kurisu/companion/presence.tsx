import { useExtension } from "../../sdk/solid"
import type definition from "../index"
import type { Presence } from "./states"

// Plain colours, not theme tokens: the terminal theme turns its warning token olive, and these must read as named.
const colours: Readonly<Record<Presence, string>> = {
  available: "bg-[#22c55e]",
  busy: "bg-[#ef4444]",
  away: "bg-[#f97316]",
}

/**
 * The status dot: green when available, red when busy, orange when left alone for a long time. Its name is in the
 * hover text and for screen readers, so the colour never carries the meaning alone. The caller sets its place and size.
 */
export function PresenceDot(props: {
  /** What the dot says. */
  presence: Presence
  /** Position and size. */
  class: string
}) {
  const ctx = useExtension<typeof definition>()

  return (
    <span
      role="img"
      aria-label={ctx.t(`companion.presence.${props.presence}`)}
      title={ctx.t(`companion.presence.${props.presence}`)}
      data-presence={props.presence}
      class={`rounded-full ring-2 ring-v2-background-bg-layer-01 ${colours[props.presence]} ${props.class}`}
    />
  )
}
