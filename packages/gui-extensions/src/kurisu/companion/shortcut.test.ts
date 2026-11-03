import { describe, expect, test } from "bun:test"
import { acceleratorFrom, readable, type KeyPress } from "./shortcut"

const press = (key: string, code: string, mods: Partial<KeyPress> = {}): KeyPress => ({
  key,
  code,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
})

describe("recording a shortcut", () => {
  test("Ctrl+Alt+K", () => {
    expect(acceleratorFrom(press("k", "KeyK", { ctrlKey: true, altKey: true }))).toBe("Control+Alt+K")
  })

  test("uses the physical key, so Shift or a layout does not change it", () => {
    expect(acceleratorFrom(press("K", "KeyK", { ctrlKey: true, shiftKey: true }))).toBe("Control+Shift+K")
    expect(acceleratorFrom(press("!", "Digit1", { altKey: true, shiftKey: true }))).toBe("Alt+Shift+1")
  })

  test("F-keys, named keys and the Windows key", () => {
    expect(acceleratorFrom(press("F9", "F9", { ctrlKey: true }))).toBe("Control+F9")
    expect(acceleratorFrom(press(" ", "Space", { altKey: true }))).toBe("Alt+Space")
    expect(acceleratorFrom(press("j", "KeyJ", { metaKey: true, shiftKey: true }))).toBe("Shift+Super+J")
  })

  test("nothing yet while only modifiers are held, or without Ctrl, Alt or Win", () => {
    expect(acceleratorFrom(press("Control", "ControlLeft", { ctrlKey: true }))).toBeUndefined()
    expect(acceleratorFrom(press("k", "KeyK"))).toBeUndefined()
    expect(acceleratorFrom(press("K", "KeyK", { shiftKey: true }))).toBeUndefined()
  })

  test("Escape cancels", () => {
    expect(acceleratorFrom(press("Escape", "Escape", { ctrlKey: true }))).toBe("cancel")
  })

  test("reads as people write it", () => {
    expect(readable("Control+Alt+K")).toBe("Ctrl+Alt+K")
    expect(readable("Shift+Super+J")).toBe("Shift+Win+J")
  })
})
