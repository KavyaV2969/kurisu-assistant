import path from "node:path"
import { createRequire } from "node:module"
import type { Configuration } from "electron-builder"
import { getConfig } from "./electron-builder.config"

const base = getConfig()

/** Local Windows build: separate app identity, bundled character icons and no upstream update channel. */
export default {
  ...base,
  appId: "ai.kurisu.desktop",
  productName: "Kurisu",
  executableName: "Kurisu",
  directories: { ...base.directories, output: "dist/kurisu" },
  electronDist: path.join(path.dirname(createRequire(import.meta.url).resolve("electron/package.json")), "dist"),
  protocols: [],
  publish: [],
  win: { ...base.win, icon: "icons/kurisu/icon.ico" },
  extraResources: [
    ...(Array.isArray(base.extraResources) ? base.extraResources : []),
    { from: "icons/kurisu", to: "icons" },
  ],
} satisfies Configuration
