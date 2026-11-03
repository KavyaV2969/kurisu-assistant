/** The parts of a keyboard event a shortcut is built from. */
export interface KeyPress {
  readonly key: string
  readonly code: string
  readonly ctrlKey: boolean
  readonly altKey: boolean
  readonly shiftKey: boolean
  readonly metaKey: boolean
}

// Keys that are only modifiers: pressing them alone records nothing yet.
const isModifier = (key: string) =>
  key === "Control" || key === "Alt" || key === "Shift" || key === "Meta" || key === "AltGraph" || key === "OS"

// Named keys Electron accelerators accept, by `KeyboardEvent.key`.
const named = (key: string): string | undefined => {
  if (key === " ") return "Space"

  if (key.startsWith("Arrow")) return key.slice("Arrow".length)

  const same = ["Enter", "Tab", "Backspace", "Delete", "Insert", "Home", "End", "PageUp", "PageDown"]

  return same.includes(key) ? key : undefined
}

// The key part of an accelerator: letters and digits from the physical key, so Shift or a keyboard layout does not
// change "K" into "k" or another symbol; F-keys and named keys by name.
const keyPart = (press: KeyPress): string | undefined => {
  const letter = /^Key([A-Z])$/.exec(press.code)

  if (letter) return letter[1]

  const digit = /^Digit([0-9])$/.exec(press.code)

  if (digit) return digit[1]

  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(press.key)) return press.key

  return named(press.key)
}

/**
 * The Electron accelerator for a key press, for recording the summon shortcut. A global shortcut needs Control, Alt or
 * the Windows key plus one ordinary key, so typing alone never triggers it; Escape cancels recording.
 *
 * @param press - The key press.
 * @returns The accelerator, "cancel" for Escape, or undefined while the combination is incomplete or not allowed.
 */
export function acceleratorFrom(press: KeyPress): string | "cancel" | undefined {
  if (press.key === "Escape") return "cancel"

  if (isModifier(press.key)) return undefined

  const key = keyPart(press)

  if (!key || !(press.ctrlKey || press.altKey || press.metaKey)) return undefined

  const parts = [
    press.ctrlKey ? "Control" : "",
    press.altKey ? "Alt" : "",
    press.shiftKey ? "Shift" : "",
    press.metaKey ? "Super" : "",
    key,
  ]

  return parts.filter((part) => part !== "").join("+")
}

/**
 * A shortcut for display: "Control+Alt+K" reads "Ctrl+Alt+K".
 *
 * @param accelerator - An Electron accelerator.
 * @returns The readable form.
 */
export function readable(accelerator: string): string {
  return accelerator.replace("Control", "Ctrl").replace("Super", "Win")
}
