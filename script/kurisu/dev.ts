// Runs the desktop from source in an isolated development profile. Nothing it starts can read or replace the
// maintainer's everyday OpenCode service, database, config, credentials or `opencode://` handler.
//
//   bun run kurisu:dev [--mock] [-- <electron-vite args>]
//
// Isolation, from the outside in:
//   1. HOME, USERPROFILE, APPDATA, LOCALAPPDATA, TEMP and every XDG_* point into the profile root, so service
//      discovery (service.json), the database, config, auth and logs live there.
//   2. OPENCODE_DB and OPENCODE_CONFIG_DIR are set explicitly as well, and every inherited OPENCODE_*, OTEL_* and
//      SENTRY_* variable is dropped.
//   3. OPENCODE_DESKTOP_TEST_ROOT moves Electron's userData and sessionData into the profile.
//   4. OPENCODE_DESKTOP_DISABLE_PROTOCOL_REGISTRATION stops dev builds from taking over `opencode://`.
//   5. `bun dev` itself runs the source CLI as a private service (OPENCODE_DESKTOP_ISOLATED_SERVER).
// --mock also starts a scripted local model and configures it as the only provider, so tasks run without keys.
import { Service } from "@opencode/client/service"
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { homedir } from "node:os"
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path"

const repo = resolve(import.meta.dirname, "../..")
const realHome = homedir()
const root = resolve(process.env.KURISU_DEV_ROOT ?? join(realHome, "kurisu-dev-profile"))
const mock = process.argv.includes("--mock")
const passthrough = process.argv.slice(2).filter((arg) => arg !== "--mock" && arg !== "--")
const cdpPort = Number(process.env.KURISU_CDP_PORT ?? 9333)
const mockPort = Number(process.env.KURISU_MOCK_LLM_PORT ?? 4010)
// `bun dev` hard-codes the isolated service port (0x0c0c) in packages/desktop/src/main/service/background-service.ts.
const servicePort = 0x0c0c

const inside = (parent: string, child: string) => {
  const path = relative(parent, child)
  return path !== "" && !path.startsWith("..") && !isAbsolute(path)
}

// Refuse a root that is, or sits inside, the real profile's OpenCode and app-data locations or this repository.
const forbidden = [join(realHome, ".local"), join(realHome, ".config"), join(realHome, ".cache"), join(realHome, "AppData"), repo]
if (root === realHome || forbidden.some((path) => root === resolve(path) || inside(path, root)))
  throw new Error(`Refusing to use ${root} as the dev profile: it overlaps the real profile or the repository`)

const sentinel = join(root, ".kurisu-dev-profile")
if (existsSync(root) && readdirSync(root).length > 0 && !existsSync(sentinel))
  throw new Error(`${root} exists, is not empty and is not a KURISU dev profile`)

const free = (port: number) =>
  new Promise<boolean>((done) => {
    const server = createServer()
    server.once("error", () => done(false))
    server.listen(port, "127.0.0.1", () => server.close(() => done(true)))
  })

for (const [label, port] of [
  ["isolated service", servicePort],
  ["remote debugging", cdpPort],
  ...(mock ? [["mock model", mockPort] as const] : []),
] as const)
  if (!(await free(port))) throw new Error(`Port ${port} (${label}) is already in use; stop that process or change it`)

const paths = {
  appData: join(root, "AppData", "Roaming"),
  localAppData: join(root, "AppData", "Local"),
  temp: join(root, "AppData", "Local", "Temp"),
  data: join(root, ".local", "share"),
  state: join(root, ".local", "state"),
  config: join(root, ".config", "opencode"),
  cache: join(root, ".cache"),
  desktop: join(root, "desktop-test-root"),
  workspace: join(root, "workspace"),
}
for (const path of [...Object.values(paths), join(paths.data, "opencode")]) mkdirSync(path, { recursive: true })
writeFileSync(sentinel, "Disposable KURISU development profile. Safe to delete when no dev app is running.\n")

if (mock) {
  const file = join(paths.config, "opencode.json")
  if (!existsSync(file))
    writeFileSync(
      file,
      JSON.stringify(
        {
          model: "kurisu-mock/scripted",
          providers: {
            "kurisu-mock": {
              name: "KURISU mock",
              package: "@opencode/ai/providers/openai-compatible",
              env: ["KURISU_MOCK_API_KEY"],
              settings: { baseURL: `http://127.0.0.1:${mockPort}/v1` },
              models: { scripted: {} },
            },
          },
        },
        undefined,
        2,
      ),
    )
}

const env: Record<string, string | undefined> = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(OPENCODE_|OTEL_|SENTRY_)/.test(key))),
  HOME: root,
  USERPROFILE: root,
  APPDATA: paths.appData,
  LOCALAPPDATA: paths.localAppData,
  TEMP: paths.temp,
  TMP: paths.temp,
  XDG_DATA_HOME: paths.data,
  XDG_CONFIG_HOME: join(root, ".config"),
  XDG_CACHE_HOME: paths.cache,
  XDG_STATE_HOME: paths.state,
  OPENCODE_DB: join(paths.data, "opencode", "opencode.db"),
  OPENCODE_CONFIG_DIR: paths.config,
  // The repository's content, so a source run sees the same packs a packaged build ships. An explicit override, not
  // an addition: a bundled copy can never make a development id ambiguous.
  KURISU_CHARACTERS_DIR: join(repo, "characters"),
  OPENCODE_DESKTOP_TEST_ROOT: paths.desktop,
  OPENCODE_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: "1",
  OPENCODE_DESKTOP_REMOTE_DEBUGGING_PORT: String(cdpPort),
  // A placeholder, not a credential: the scripted model ignores it.
  ...(mock ? { KURISU_MOCK_API_KEY: "mock-not-a-secret" } : {}),
}

// The desktop main process starts the source CLI with a bare `bun` and no shell. npm and Corepack install `bun` as a
// shim that Windows cannot spawn that way (`spawn bun ENOENT`), so put the real bun.exe running this script first.
const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH"
env[pathKey] = [dirname(process.execPath), env[pathKey]].filter(Boolean).join(delimiter)

console.log(`[kurisu:dev] profile    ${root}`)
console.log(`[kurisu:dev] workspace  ${paths.workspace}`)
console.log(`[kurisu:dev] service    127.0.0.1:${servicePort} (private)   CDP 127.0.0.1:${cdpPort}${mock ? `   mock model :${mockPort}` : ""}`)
console.log(`[kurisu:dev] real home ${realHome} is not touched`)

// Only processes spawned here are ever stopped, by PID and with their own tree, plus the profile's own service below.
const children: number[] = []

const run = (command: string, args: string[], options: { cwd: string }) => {
  const child = spawn(command, args, { cwd: options.cwd, env, stdio: "inherit", windowsHide: false })
  if (child.pid) children.push(child.pid)
  return child
}

// The desktop starts its service detached, so it is in none of our process trees and would outlive the app, holding
// the service port until the next launch fails. Stop that one service through the profile's private registration, as
// `opencode service stop` would; the real registration is never read.
const stopService = () =>
  Service.stop({ file: join(paths.desktop, "desktop", "opencode", "service-local.json") }).catch((error: Error) =>
    console.warn(`[kurisu:dev] the isolated service did not stop: ${error.message}`),
  )

const stop = async (code: number) => {
  for (const pid of children) spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" })
  await stopService()
  process.exit(code)
}
process.on("SIGINT", () => void stop(130))

if (mock) run(process.execPath, [join(repo, "script/kurisu/mock-llm.ts")], { cwd: repo })

const desktop = run(process.execPath, ["run", "dev", ...passthrough], { cwd: join(repo, "packages/desktop") })
desktop.on("exit", (code) => void stop(code ?? 0))
