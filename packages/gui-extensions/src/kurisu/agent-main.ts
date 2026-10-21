import { ConfigModel } from "@opencode/schema/config/model"
import { Schema } from "effect"
import type { MainContext, SurfaceWindow } from "../sdk/main"
import { createAgentPreferences, validWorkspace, validateAgentSelection } from "./agent-preferences"
import { AgentPreferences, ServerId, type AgentChoices } from "./contract"
import type definition from "./index"
import { call, connect, decoded } from "./native"

// Decode only fields intended for display. Secrets are discarded at the service boundary.
const Projects = Schema.Array(Schema.Struct({ canonical: Schema.String, name: Schema.optional(Schema.String) }))

const Agents = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      mode: Schema.String,
      hidden: Schema.Boolean,
    }),
  ),
})

const Models = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      providerID: Schema.String,
      name: Schema.String,
      enabled: Schema.Boolean,
      variants: Schema.Array(Schema.Struct({ id: Schema.String })),
    }),
  ),
})

const Location = Schema.Struct({ directory: Schema.String })

const Config = Schema.Array(
  Schema.Struct({
    type: Schema.String,
    info: Schema.optional(
      Schema.Struct({ model: Schema.optional(ConfigModel.Selection), default_agent: Schema.optional(Schema.String) }),
    ),
  }),
)

/** Main's preferences and choice boundary. No execution is created or changed by this screen. */
export function createAgentSettings(ctx: MainContext<typeof definition>, changed: (revision: number) => void) {
  const preferences = createAgentPreferences(ctx.stores.agentPreferences)
  let surface: SurfaceWindow | undefined

  ctx.scope.addFinalizer(() => surface?.close())

  const choices = async (request: { workspace?: string }, signal: AbortSignal) => {
    if (request.workspace && !(await validWorkspace(request.workspace)))
      return { result: "rejected" as const, reason: "invalid-workspace" as const }
    const connection = connect(ctx.serverEndpoints, ServerId.make("sidecar"))

    if (!connection) return { result: "rejected" as const, reason: "unavailable" as const }
    const options = request.workspace ? { location: { directory: request.workspace } } : undefined

    const [projects, agents, models, location, config] = await Promise.all([
      call((inner) => connection.client.project.list(undefined, { signal: inner }), signal).then((reply) =>
        decoded(reply, Projects),
      ),
      call((inner) => connection.client.agent.list(options, { signal: inner }), signal).then((reply) =>
        decoded(reply, Agents),
      ),
      call((inner) => connection.client.model.list(options, { signal: inner }), signal).then((reply) =>
        decoded(reply, Models),
      ),
      call((inner) => connection.client.location.get(options, { signal: inner }), signal).then((reply) =>
        decoded(reply, Location),
      ),
      call((inner) => connection.client.config.get(options, { signal: inner }), signal).then((reply) =>
        decoded(reply, Config),
      ),
    ])

    if (!projects.ok || !agents.ok || !models.ok || !location.ok || !config.ok)
      return { result: "rejected" as const, reason: "unavailable" as const }
    const documents = config.value.flatMap((layer) => (layer.type === "document" && layer.info ? [layer.info] : []))
    const model = documents.findLast((item) => item.model !== undefined)?.model
    const defaultModel = model ? { providerID: model.providerID, id: model.model } : undefined

    const value: AgentChoices = {
      workspace: location.value.directory,
      projects: projects.value.map((item) => ({ directory: item.canonical, name: item.name ?? item.canonical })),
      agents: agents.value.data
        .filter((item) => !item.hidden && item.mode !== "subagent")
        .map((item) => ({ id: item.id, name: item.name })),
      models: models.value.data
        .filter((item) => item.enabled)
        .map((item) => ({
          id: item.id,
          providerID: item.providerID,
          name: item.name,
          variants: item.variants.map((variant) => variant.id),
        })),
      defaults: {
        agent: documents.findLast((item) => item.default_agent !== undefined)?.default_agent ?? "build",
        model:
          defaultModel && model?.variant !== undefined ? { ...defaultModel, variant: model.variant } : defaultModel,
      },
    }

    return { result: "listed" as const, choices: value }
  }

  return {
    closeAgentSettings: () => surface?.close(),
    getAgentPreferences: () => preferences.load() ?? null,
    async setAgentPreferences(request: AgentPreferences, caller: { signal: AbortSignal }) {
      const current = preferences.load()

      if (!current) return { result: "rejected" as const, reason: "store-unreadable" as const }

      if (request.revision !== current.revision)
        return { result: "rejected" as const, reason: "stale-revision" as const }
      const listed = await choices(request, AbortSignal.any([ctx.scope.signal, caller.signal]))

      if (listed.result === "rejected") return listed
      const failure = validateAgentSelection(request, listed.choices)

      if (failure) return { result: "rejected" as const, reason: failure }

      if (ctx.scope.signal.aborted || caller.signal.aborted)
        return { result: "rejected" as const, reason: "unavailable" as const }
      const reply = preferences.save(request)

      if (reply.result === "saved") changed(reply.preferences.revision)

      return reply
    },
    listAgentChoices: (request: { workspace?: string }, caller: { signal: AbortSignal }) =>
      choices(request, AbortSignal.any([ctx.scope.signal, caller.signal])),
    async chooseWorkspaceFolder(_input: void, caller: { window: number; signal: AbortSignal }) {
      const { dialog } = await import("electron")

      if (ctx.scope.signal.aborted || caller.signal.aborted) return null
      const parent = ctx.windows.get(caller.window) ?? surface?.window
      const options = { properties: ["openDirectory" as const] }
      const reply = await (parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options))

      if (ctx.scope.signal.aborted || caller.signal.aborted || reply.canceled) return null
      const folder = reply.filePaths[0]

      return folder && (await validWorkspace(folder)) ? folder : null
    },
    openAgentSettings() {
      if (ctx.scope.signal.aborted) return

      if (!surface) {
        const opened = ctx.surfaces.open({
          id: "agent-settings",
          width: 720,
          height: 650,
          resizable: true,
          focusable: true,
        })

        surface = opened
        opened.window.setMinimumSize(540, 460)
        opened.on("closed", () => {
          if (surface === opened) surface = undefined
        })
      }

      surface.show()

      if (surface.window.isMinimized()) surface.window.restore()
      surface.window.focus()
    },
  }
}
