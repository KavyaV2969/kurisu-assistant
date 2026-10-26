import type { Observation } from "../contract"

type Commentary = Extract<Observation, { kind: "commentary" }>

/** Emits complete paragraphs once; an unfinished paragraph waits for more text or the block's ending. */
export function completedSections(observation: Commentary, offset: number) {
  const sections: Commentary[] = []
  let start = Math.max(0, offset - observation.range.start)

  for (const match of observation.content.text.matchAll(/\r?\n[\t ]*\r?\n/g)) {
    const end = match.index + match[0].length

    if (end <= start) continue
    const text = observation.content.text.slice(start, end).trim()

    if (text)
      sections.push({
        ...observation,
        phase: "final",
        range: { start: observation.range.start + start, end: observation.range.start + end },
        content: { text, complete: true },
      })

    start = end
  }

  if (observation.phase === "final" && start < observation.content.text.length) {
    const text = observation.content.text.slice(start).trim()

    if (text)
      sections.push({
        ...observation,
        range: { start: observation.range.start + start, end: observation.range.end },
        content: { text, complete: true },
      })

    start = observation.content.text.length
  }

  return { sections, offset: observation.range.start + start }
}
