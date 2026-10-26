import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { BrowserWindow, Rectangle } from "electron"
import { Option, Schema } from "effect"

// Remembers a window's bounds and maximized / fullscreen flags across launches in the same JSON
// file electron-window-state wrote, so existing profiles restore where they were.

export type WindowState = {
  x?: number
  y?: number
  width: number
  height: number
  displayBounds?: Rectangle
  isMaximized?: boolean
  isFullScreen?: boolean
}

export type Displays = {
  all: () => Rectangle[]
  primary: () => Rectangle
  matching: (bounds: Rectangle) => Rectangle
}

const StoredState = Schema.Struct({
  x: Schema.optional(Schema.Number),
  y: Schema.optional(Schema.Number),
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number),
  displayBounds: Schema.optional(
    Schema.Struct({ x: Schema.Number, y: Schema.Number, width: Schema.Number, height: Schema.Number }),
  ),
  isMaximized: Schema.optional(Schema.Boolean),
  isFullScreen: Schema.optional(Schema.Boolean),
})

// Bounds are only trusted when they still fit on one of the current displays; otherwise the window
// falls back to the default size on the primary display. A saved maximized or fullscreen state
// without bounds is kept so manage() can restore it.
export function resolveWindowState(
  state: Partial<WindowState> | undefined,
  defaults: { width: number; height: number },
  displays: Displays,
) {
  if (!state) return { width: defaults.width, height: defaults.height } satisfies WindowState

  if (!hasBounds(state)) {
    return state.isMaximized || state.isFullScreen
      ? ({ ...state, width: defaults.width, height: defaults.height } satisfies WindowState)
      : ({ width: defaults.width, height: defaults.height } satisfies WindowState)
  }

  if (!state.displayBounds) return state
  const visible = displays.all().some((bounds) => within(state, bounds))

  if (visible) return state

  return {
    width: defaults.width,
    height: defaults.height,
    x: 0,
    y: 0,
    displayBounds: displays.primary(),
  } satisfies WindowState
}

export function windowStateFile(id: string) {
  return `window-state-${id.replace(/[^a-zA-Z0-9._-]/g, "-")}.json`
}

export function readWindowState(file: string): Partial<WindowState> | undefined {
  if (!existsSync(file)) return undefined

  try {
    return Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.fromJsonString(StoredState))(readFileSync(file, "utf8")),
    )
  } catch {
    return undefined
  }
}

// Tracks the window until it closes and writes the final state then. Bounds are recorded while
// the window is in its normal state so a maximized window restores to its previous size.
export function manageWindowState(win: BrowserWindow, file: string, initial: WindowState, displays: Displays) {
  const state = { ...initial }

  let restored = false

  const restore = () => {
    restored = true

    if (state.isMaximized) win.maximize()

    if (state.isFullScreen) win.setFullScreen(true)
  }

  // Maximising or entering fullscreen can show a hidden window. Restore those flags only when opened.
  if (win.isVisible()) restore()

  if (!restored) win.once("show", restore)

  let timer: ReturnType<typeof setTimeout> | undefined

  const update = () => {
    if (!restored || win.isDestroyed()) return
    const bounds = win.getBounds()

    if (!win.isMaximized() && !win.isMinimized() && !win.isFullScreen()) {
      state.x = bounds.x
      state.y = bounds.y
      state.width = bounds.width
      state.height = bounds.height
    }

    state.isMaximized = win.isMaximized()
    state.isFullScreen = win.isFullScreen()
    state.displayBounds = displays.matching(bounds)
  }

  const changed = () => {
    clearTimeout(timer)
    timer = setTimeout(update, 100)
  }

  const closed = () => {
    clearTimeout(timer)
    win.off("resize", changed)
    win.off("show", restore)
    win.off("move", changed)
    win.off("close", update)
    win.off("closed", closed)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(`${file}.tmp`, JSON.stringify(state))
    renameSync(`${file}.tmp`, file)
  }

  win.on("resize", changed)
  win.on("move", changed)
  win.on("close", update)
  win.on("closed", closed)
}

function hasBounds(state: Partial<WindowState>): state is WindowState & Required<Pick<WindowState, "x" | "y">> {
  return (
    Number.isInteger(state.x) &&
    Number.isInteger(state.y) &&
    Number.isInteger(state.width) &&
    (state.width ?? 0) > 0 &&
    Number.isInteger(state.height) &&
    (state.height ?? 0) > 0
  )
}

function within(state: WindowState & { x: number; y: number }, bounds: Rectangle) {
  return (
    state.x >= bounds.x &&
    state.y >= bounds.y &&
    state.x + state.width <= bounds.x + bounds.width &&
    state.y + state.height <= bounds.y + bounds.height
  )
}
