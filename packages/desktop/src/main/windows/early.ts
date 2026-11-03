import { randomUUID } from "node:crypto"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { app, BrowserWindow, screen, shell } from "electron"
import { Schema } from "effect"
import { APP_NAME } from "../constants"
import { resolveExternalURL } from "../files/external-url"
import { windowArguments } from "./bootstrap"
import { WINDOW_IDS_KEY } from "../storage/keys"
import { getStore } from "../storage/store"
import { keepPackagedTitle, storedBackgroundColor, titlebarOverlay } from "./defaults"
import { registerRendererProtocol } from "./protocol"
import { loadWindow } from "./scheme"
import { allowRendererPermissions, wireNavigationPolicy, wireRendererHeaders } from "./security"
import {
  manageWindowState,
  readWindowState,
  resolveWindowState,
  windowStateFile,
  type WindowState,
} from "./window-state"

export type EarlyWindow = {
  id: string
  win: BrowserWindow
  state: WindowState
  // Navigation policy is wired before the layers exist; the adopter swaps in the logged version.
  openExternal: (url: string) => void
}

let pending: EarlyWindow | undefined

const displays = {
  all: () => screen.getAllDisplays().map((display) => display.bounds),
  primary: () => screen.getPrimaryDisplay().bounds,
  matching: (bounds: Electron.Rectangle) => screen.getDisplayMatching(bounds).bounds,
}

// Boots the first restored renderer in a hidden window for background integrations. Restoring the
// app must never flash its shell before the companion appears; explicit navigation shows it later.
// restoreWindows() adopts it through takeEarlyWindow().
export function createEarlyWindow() {
  const ids = getStore().get(WINDOW_IDS_KEY)
  const id = Array.isArray(ids) && Schema.is(Schema.String)(ids[0]) ? ids[0] : randomUUID()
  const root = path.dirname(fileURLToPath(import.meta.url))
  const file = path.join(app.getPath("userData"), windowStateFile(id))
  const state = resolveWindowState(readWindowState(file), { width: 1280, height: 800 }, displays)
  const icons = app.isPackaged ? path.join(process.resourcesPath, "icons") : path.join(root, "../../resources/icons")

  const options: Electron.BrowserWindowConstructorOptions = {
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    show: false,
    autoHideMenuBar: true,
    title: APP_NAME,
    icon: path.join(icons, `icon.${process.platform === "win32" ? "ico" : "png"}`),
    backgroundColor: storedBackgroundColor(),
    webPreferences: {
      preload: path.join(root, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: windowArguments(id),
    },
  }

  if (process.platform === "darwin") {
    options.titleBarStyle = "hidden"
    options.trafficLightPosition = { x: 14, y: 14 }
  }

  if (process.platform === "win32") {
    options.frame = false
    options.titleBarStyle = "hidden"
    options.titleBarOverlay = titlebarOverlay()
  }

  const win = new BrowserWindow(options)

  keepPackagedTitle(win)
  manageWindowState(win, file, state, displays)
  // Closing the only window before the rest of the app has adopted it is a quit.
  win.once("closed", () => {
    if (pending?.win !== win) return
    pending = undefined
    app.quit()
  })

  const record: EarlyWindow = {
    id,
    win,
    state,
    openExternal: (url) => {
      const target = resolveExternalURL(url)

      if (target) void shell.openExternal(target)
    },
  }

  pending = record
  // The renderer boots while the main bundle and layers load, instead of after them. Everything the
  // page needs before its first request is wired here; the IPC port arrives once the layers are up.
  registerRendererProtocol(path.join(root, "../renderer"))
  allowRendererPermissions(win)
  wireNavigationPolicy(win, (url) => record.openExternal(url))
  wireRendererHeaders(win)
  loadWindow(win, "index.html")
}

export function takeEarlyWindow() {
  const taken = pending
  pending = undefined

  return taken
}
