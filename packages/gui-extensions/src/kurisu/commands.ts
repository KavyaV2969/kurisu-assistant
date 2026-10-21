/**
 * KURISU input's own slash commands. They are application commands, never shell syntax, and only KURISU's input reads
 * them: the native composer keeps its own `/agent` and `/model`, so nothing here is registered there.
 */

/** Commands that work in this build. */
export const available = ["chat", "agent", "presentation", "settings", "help"] as const

/** Commands the architecture defines that need another subsystem first; they answer honestly instead of acting. */
export const pending = ["backend", "model", "project", "character", "tasks", "history"] as const

/** One available command. */
export type Available = (typeof available)[number]

/** What a submitted line means. */
export type Parsed =
  | {
      /** Ordinary text for the selected operation. */
      readonly kind: "text"
      /** The text, trimmed. */
      readonly text: string
    }
  | {
      /** A command that works now. */
      readonly kind: "command"
      /** Its name. */
      readonly name: Available
      /** Text after the name, trimmed; empty when none. */
      readonly argument: string
    }
  | {
      /** A defined command whose subsystem is not connected yet. */
      readonly kind: "pending"
      /** Its name. */
      readonly name: (typeof pending)[number]
    }
  | {
      /** A slash word that is no KURISU command. It is not sent anywhere. */
      readonly kind: "unknown"
      /** The word after the slash. */
      readonly name: string
    }

const isAvailable = (name: string): name is Available => available.some((item) => item === name)

const isPending = (name: string): name is (typeof pending)[number] => pending.some((item) => item === name)

/**
 * Reads one submission. Only a single line that starts with `/` and a lowercase word is a command, so pasted
 * multi-line text, quoted paths and URLs stay text.
 *
 * @param input - The draft as typed.
 * @returns What the draft means.
 */
export function parse(input: string): Parsed {
  const text = input.trim()
  const match = /^\/([a-z]+)(?:[ \t]+([^\n]*))?$/.exec(text)

  if (!match) return { kind: "text", text }
  const name = match[1] ?? ""
  const argument = (match[2] ?? "").trim()

  if (isAvailable(name)) return { kind: "command", name, argument }

  if (isPending(name)) return { kind: "pending", name }

  return { kind: "unknown", name }
}
