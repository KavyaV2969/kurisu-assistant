import { Schema } from "effect"
import type { ServerEndpoints } from "../../sdk/main"
import type {
  ListCharacterModelsReply,
  ServerId,
  SetCharacterProviderKeyReply,
} from "../contract"
import { call, connect, decoded } from "../native"

export const CHARACTER_MODEL_LIST = 512

export const CHARACTER_PROVIDER_LIST = 256

export const ServiceModel = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  providerID: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  name: Schema.String.check(Schema.isMaxLength(256)),
  enabled: Schema.Boolean,
})

export type ServiceModel = typeof ServiceModel.Type

export const ServiceModels = Schema.Struct({ data: Schema.Array(ServiceModel) })

export const ServiceDefaultModel = Schema.Struct({ data: Schema.NullOr(ServiceModel) })

export const ServiceIntegrations = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
      name: Schema.String.check(Schema.isMaxLength(256)),
      methods: Schema.Array(Schema.Struct({ type: Schema.String })),
      connections: Schema.Array(Schema.Struct({})),
    }),
  ),
})

export const ServiceProvider = Schema.Struct({
  data: Schema.Struct({
    id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
    integrationID: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))),
  }),
})

export function modelOption(model: ServiceModel) {
  return { providerID: model.providerID, modelID: model.id, name: model.name }
}

export async function fetchCharacterModels(
  endpoints: ServerEndpoints,
  server: ServerId,
  signal: AbortSignal,
): Promise<ListCharacterModelsReply> {
  const connection = connect(endpoints, server)

  if (!connection) return { result: "unavailable" }

  const [listed, fallback, integrations] = await Promise.all([
    call((inner) => connection.client.model.list(undefined, { signal: inner }), signal).then((answer) =>
      decoded(answer, ServiceModels),
    ),
    call((inner) => connection.client.model.default(undefined, { signal: inner }), signal).then((answer) =>
      decoded(answer, ServiceDefaultModel),
    ),
    call((inner) => connection.client.integration.list(undefined, { signal: inner }), signal).then((answer) =>
      decoded(answer, ServiceIntegrations),
    ),
  ])

  if (!listed.ok) return { result: "unavailable" }

  const enabled = listed.value.data.filter((model) => model.enabled)
  const execution = fallback.ok && fallback.value.data ? modelOption(fallback.value.data) : undefined

  const providers = integrations.ok
    ? integrations.value.data
        .filter((item) => item.methods.some((method) => method.type === "key"))
        .slice(0, CHARACTER_PROVIDER_LIST)
        .map((item) => ({ id: item.id, name: item.name, connected: item.connections.length > 0 }))
    : []

  const reply = {
    result: "listed" as const,
    models: enabled.slice(0, CHARACTER_MODEL_LIST).map(modelOption),
    truncated: enabled.length > CHARACTER_MODEL_LIST,
    providers,
  }

  return execution ? { ...reply, execution } : reply
}

export async function saveCharacterProviderKey(
  endpoints: ServerEndpoints,
  server: ServerId,
  request: { readonly providerID: string; readonly key: string },
  signal: AbortSignal,
): Promise<SetCharacterProviderKeyReply> {
  const connection = connect(endpoints, server)

  if (!connection) return { result: "rejected", reason: "unavailable" }

  const provider = decoded(
    await call(
      (inner) => connection.client.provider.get({ providerID: request.providerID }, { signal: inner }),
      signal,
    ),
    ServiceProvider,
  )

  const unconnected =
    !provider.ok && provider.rejected
      ? decoded(
          await call(
            (inner) => connection.client.integration.get({ integrationID: request.providerID }, { signal: inner }),
            signal,
          ),
          Schema.Struct({ data: Schema.Struct({ id: Schema.String }) }),
        ).ok
      : false

  if (!provider.ok && !unconnected)
    return {
      result: "rejected",
      reason: provider.rejected || provider.missing ? "provider-unknown" : "unavailable",
    }

  const integrationID = provider.ok
    ? (provider.value.data.integrationID ?? provider.value.data.id)
    : request.providerID

  const saved = await call(
    (inner) => connection.client.integration.connect.key({ integrationID, key: request.key }, { signal: inner }),
    signal,
  )

  if (!saved.ok) return { result: "rejected", reason: saved.rejected ? "refused" : "unavailable" }

  return { result: "saved" }
}
