import { CharacterPackError } from "./pack"
import type { PromptName } from "./pack"
import { MAX_PROMPT_CHARS } from "./provider"

/** The prompt role a request plays. `core` is always included and is not a mode. */
export type PromptMode = "chat" | "live" | "final"

/** One stored conversation turn. Only its role and text reach the prompt. */
export type PromptHistoryMessage = {
  readonly role: string
  readonly text: string
}

/** How many of the newest turns can enter a prompt before the character budget starts dropping them. */
export const PROMPT_HISTORY_MESSAGES = 8

/**
 * Assembles one character prompt from a pack: the shared core, the mode prompt, recent conversation turns and the new
 * user text. Turns are dropped oldest first when the result would exceed `maxChars`; the core, mode prompt and user text
 * are never cut. Throws `CharacterPackError` when a required prompt is empty or the request cannot fit at all.
 */
export function assembleCharacterPrompt(input: {
  readonly prompts: Readonly<Record<PromptName, string>>
  readonly mode: PromptMode
  readonly history: readonly PromptHistoryMessage[]
  readonly text: string
  readonly maxChars?: number
}): string {
  const core = input.prompts.core.trim()
  const mode = input.prompts[input.mode].trim()
  const missing = [core.length === 0 ? "core" : undefined, mode.length === 0 ? input.mode : undefined].filter(Boolean)

  if (missing.length > 0) throw new CharacterPackError("invalid", `${missing.join(" and ")} prompt is empty`)

  const head = `${core}\n\n${mode}\n\nConversation:`
  const suffix = `\n\nUser: ${input.text}\nCharacter:`
  const budget = (input.maxChars ?? MAX_PROMPT_CHARS) - head.length - suffix.length

  if (budget <= 0) throw new CharacterPackError("too-large", "prompt does not fit the model input bound")

  const kept: string[] = []
  let used = 0

  for (const message of input.history.slice(-PROMPT_HISTORY_MESSAGES).toReversed()) {
    const line = `${message.role}: ${message.text}`
    const cost = line.length + 1

    if (used + cost > budget) break

    kept.push(line)
    used += cost
  }

  const body = kept.length === 0 ? "" : `\n${kept.toReversed().join("\n")}`

  return `${head}${body}${suffix}`
}
