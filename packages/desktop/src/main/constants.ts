import { app } from "electron"

type Channel = "local" | "dev" | "beta" | "prod"

const raw = import.meta.env.OPENCODE_CHANNEL

export const CHANNEL: Channel = raw === "local" || raw === "dev" || raw === "beta" || raw === "prod" ? raw : "dev"

export const VERSION = app.isPackaged ? app.getVersion() : (process.env.OPENCODE_VERSION ?? app.getVersion())

// Local renderer/server mode keeps the dev application identity.
export const APP_NAME = app.isPackaged ? "Kurisu" : "OpenCode Dev"

export const APP_ID = app.isPackaged ? "ai.kurisu.desktop" : "ai.opencode.desktop.dev"
