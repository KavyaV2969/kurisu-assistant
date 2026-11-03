import { BrowserWindow, screen } from "electron"
import { windowBootstrapArgument } from "../../shared/window-bootstrap"
import { APP_NAME } from "../constants"
import { windowBootstrap } from "./bootstrap"
import { keepPackagedTitle } from "./defaults"
import { loadWindow } from "./scheme"
import { allowRendererPermissions, wireNavigationPolicy, wireRendererHeaders } from "./security"

// Surface windows: frameless windows that show one extension `Surface` and no app shell (gui-extensions SDK
// `Surfaces`). They load the same renderer page and preload as app windows, with the same security policies, but are
// not in the persisted window list, are never restored, and close when the last app window closes, so they never keep
// the app running on their own.

/** What an extension asks for. Sizes and positions are DIPs. */
export interface SurfaceWindowInput {
  /** The extension that owns the surface. */
  readonly extension: string
  /** The surface's id within the extension. */
  readonly id: string
  /** Initial width. */
  readonly width: number
  /** Initial height. */
  readonly height: number
  /** Initial left edge; centred on the primary display's work area when omitted. */
  readonly x?: number
  /** Initial top edge; centred on the primary display's work area when omitted. */
  readonly y?: number
  /** Transparent background. */
  readonly transparent?: boolean
  /** Above other windows. */
  readonly alwaysOnTop?: boolean
  /** Can take focus; defaults to true. */
  readonly focusable?: boolean
  /** Out of the taskbar and Alt+Tab. */
  readonly skipTaskbar?: boolean
  /** User-resizable. */
  readonly resizable?: boolean
}

/** What the module needs from the app before it can open surfaces. */
export interface SurfaceSetup {
  /** The preload every app window uses. */
  readonly preload: string
  /** Opens a URL outside the app, as app windows do. */
  openExternal(url: string): void
}

const open = new Set<BrowserWindow>()

const listeners = new Set<(win: BrowserWindow) => void>()

/** Every open surface window. */
export function getSurfaceWindows(): readonly BrowserWindow[] {
  return [...open].filter((win) => !win.isDestroyed())
}

/**
 * Whether a window is a surface window.
 *
 * @param win - Any window.
 * @returns True for a surface window.
 */
export function isSurfaceWindow(win: BrowserWindow): boolean {
  return open.has(win)
}

/**
 * Runs for each surface window as it opens, before its renderer loads.
 *
 * @param listener - Receives the window.
 * @returns Removes the listener.
 */
export function onSurfaceWindow(listener: (win: BrowserWindow) => void) {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

/** Closes every surface window, as when the last app window closes. */
export function closeSurfaceWindows() {
  getSurfaceWindows().forEach((win) => win.destroy())
}

/**
 * The bootstrap id of a surface window: stable per surface, so its renderer reuses one per-window storage slot across
 * openings instead of leaving a new one behind each time.
 *
 * @param extension - The owning extension.
 * @param id - The surface id.
 * @returns The window id.
 */
export function surfaceWindowId(extension: string, id: string) {
  return `surface:${extension}:${id}`
}

/**
 * Opens a hidden surface window.
 *
 * @param input - The surface and window behaviour.
 * @param setup - The preload and external-URL policy app windows use.
 * @returns The window, not yet shown.
 */
export function createSurfaceWindow(input: SurfaceWindowInput, setup: SurfaceSetup): BrowserWindow {
  const area = screen.getPrimaryDisplay().workArea
  const transparent = input.transparent ?? false

  const win = new BrowserWindow({
    x: input.x ?? Math.round(area.x + (area.width - input.width) / 2),
    y: input.y ?? Math.round(area.y + (area.height - input.height) / 2),
    width: input.width,
    height: input.height,
    show: false,
    frame: false,
    transparent,
    backgroundColor: transparent ? "#00000000" : undefined,
    hasShadow: !transparent,
    alwaysOnTop: input.alwaysOnTop ?? false,
    focusable: input.focusable ?? true,
    skipTaskbar: input.skipTaskbar ?? false,
    resizable: input.resizable ?? false,
    // A surface has no title bar or taskbar button to come back from, so it is never minimised.
    minimizable: false,
    autoHideMenuBar: true,
    title: APP_NAME,
    webPreferences: {
      preload: setup.preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [
        windowBootstrapArgument({
          ...windowBootstrap(surfaceWindowId(input.extension, input.id)),
          surface: { extension: input.extension, id: input.id },
        }),
      ],
    },
  })

  // The constructor option alone does not keep a frameless transparent window topmost on Windows (seen live: the
  // window stayed under a maximised app), so it is applied explicitly as well.
  if (input.alwaysOnTop) win.setAlwaysOnTop(true)
  keepPackagedTitle(win)
  allowRendererPermissions(win)
  wireNavigationPolicy(win, (url) => setup.openExternal(url))
  wireRendererHeaders(win)
  open.add(win)
  win.once("closed", () => open.delete(win))
  listeners.forEach((listener) => listener(win))
  loadWindow(win, "index.html")

  return win
}
