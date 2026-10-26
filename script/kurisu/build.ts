import { copyFile } from "node:fs/promises"
import path from "node:path"
import { createRequire } from "node:module"

if (process.platform !== "win32" || process.arch !== "x64") throw new Error("This build targets Windows x64")

const root = path.resolve(import.meta.dirname, "../..")
const desktop = path.join(root, "packages/desktop")
const cli = path.join(root, ".cache/kurisu-cli")
const require = createRequire(path.join(desktop, "package.json"))
const version = `2.0.32-kurisu.${new Date().toISOString().replace(/\D/g, "").slice(0, 12)}`
const env = {
  ...process.env,
  OPENCODE_CHANNEL: "dev",
  OPENCODE_VERSION: version,
  ELECTRON_BUILDER_CACHE: path.join(root, ".cache/electron-builder"),
  CSC_IDENTITY_AUTO_DISCOVERY: "false",
}

const run = async (command: string, args: string[], cwd = root) => {
  const code = await Bun.spawn([command, ...args], {
    cwd,
    env,
    stdio: ["inherit", "inherit", "inherit"],
    windowsHide: true,
  }).exited

  if (code !== 0) throw new Error(`${path.basename(command)} failed with exit code ${code}`)
}

// This fixed build output is inside the checkout; the CLI builder replaces only this disposable directory.
await run(
  process.execPath,
  ["run", "script/build.ts", "--single", "--skip-install", "--skip-web-ui", `--outdir=${cli}`],
  path.join(root, "packages/cli"),
)
await copyFile(path.join(cli, "cli-windows-x64/bin/opencode.exe"), path.join(desktop, "resources/opencode-cli.exe"))
await Bun.write(path.join(desktop, "resources/opencode-cli.version"), `${version}\n`)
// Invoke the bundler directly: the upstream prebuild downloads a CLI instead of using the fork just built.
await run(
  "node",
  [path.join(path.dirname(require.resolve("electron-vite")), "../bin/electron-vite.js"), "build"],
  desktop,
)
await run(
  "node",
  [
    require.resolve("electron-builder/cli.js"),
    "--config",
    "electron-builder.kurisu.ts",
    "--win",
    "--x64",
    "--dir",
    "--publish",
    "never",
  ],
  desktop,
)

const executable = path.join(desktop, "dist/kurisu/win-unpacked/Kurisu.exe")

if (Bun.file(executable).size === 0) throw new Error("The packaged application is missing")
console.log(`Double-click ${executable}`)
