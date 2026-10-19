import { DateTime, Option, Schema, Struct } from "effect"
import { ClientError, OpenCode } from "@opencode/client/promise"
import { PublicSessionMessage } from "@opencode/protocol/groups/message"
import { ServerInfo } from "@opencode/protocol/groups/server"
import { Form } from "@opencode/schema/form"
import { Location } from "@opencode/schema/location"
import { Permission } from "@opencode/schema/permission"
import { Session } from "@opencode/schema/session"
import { SessionID } from "@opencode/schema/session-id"
import { SessionInbox } from "@opencode/schema/session-inbox"
import { SessionMessage } from "@opencode/schema/session-message"
import type { ServerEndpoints } from "../sdk/main"
import type { ConfigurationField, InspectFailure, RunConfiguration, ServerId } from "./contract"

// The public OpenCode boundary shared by preparation, observation and reconciliation: the wire schemas every answer is
// validated with, one client per operation generation, and the fixed failure categories.

/** Bound on each native request, so a stalled service cannot hold an operation forever. Not used for the stream. */
export const REQUEST_TIMEOUT = 15_000

/** The native session as the public API returns it (`Session.Info` with a public location). */
export const NativeSession = Schema.Struct({
  ...Struct.omit(Session.Info.fields, ["location"]),
  location: Location.PublicRef,
})

export type NativeSession = typeof NativeSession.Type

const Cursor = Schema.Struct({
  previous: Schema.optional(Schema.NullOr(Schema.String)),
  next: Schema.optional(Schema.NullOr(Schema.String)),
})

export const NativeSessions = Schema.Struct({ data: Schema.Array(NativeSession), cursor: Cursor })

export const NativeActive = Schema.Record(SessionID, Schema.Struct({ type: Schema.Literal("running") }))

export const NativeInbox = Schema.Array(Schema.Struct({ id: SessionMessage.ID }))

export const NativeMessages = Schema.Struct({ data: Schema.Array(PublicSessionMessage), cursor: Cursor })

/** One message, as `session.message.get` returns it. */
export const NativeMessage = PublicSessionMessage

export type NativeMessage = typeof PublicSessionMessage.Type

/** The prompt reply: the admitted inbox item. */
export const NativeInboxUser = SessionInbox.User

export const NativePermissions = Schema.Array(Permission.Request)

export const NativeForms = Schema.Array(Form.Info)

export { ServerInfo }

const HttpStatus = Schema.Struct({ status: Schema.Number })

/**
 * One resolved endpoint and the client built from it. `fingerprint` (URL and headers) stays in memory so a later
 * resolution can tell that the endpoint or its credential changed; it is never logged or stored.
 */
export type NativeConnection = {
  readonly client: ReturnType<typeof OpenCode.make>
  readonly local: boolean
  readonly fingerprint: string
}

export function connect(endpoints: ServerEndpoints, server: ServerId): NativeConnection | undefined {
  const endpoint = endpoints.get(server)

  if (!endpoint) return undefined
  const headers = Object.entries(endpoint.headers).toSorted(([a], [b]) => a.localeCompare(b))

  return {
    client: OpenCode.make({ baseUrl: endpoint.url, headers: endpoint.headers }),
    local: endpoint.local,
    fingerprint: JSON.stringify([endpoint.url, headers]),
  }
}

/**
 * What a failed call ran into before it is reduced to a public category. `declared` is a protocol error body (its
 * `_tag` becomes `Error.name`); `status` is an HTTP status the client decoded; `abort` separates our timeout from a
 * caller cancellation. A message is retained only to classify, never to show or log.
 */
export type CallCause =
  | { readonly kind: "status"; readonly status: number; readonly message?: string }
  | { readonly kind: "declared"; readonly tag: string; readonly message?: string }
  | { readonly kind: "abort"; readonly timeout: boolean }
  | { readonly kind: "transport" }
  | { readonly kind: "unknown" }

/** A native call's outcome with only what callers need: never the endpoint, request or native cause. */
export type Call<A> =
  | { readonly ok: true; readonly value: A }
  | {
      readonly ok: false
      readonly failure: InspectFailure
      readonly missing: boolean
      readonly rejected: boolean
      readonly cause: CallCause
    }

export function call<A>(
  request: (signal: AbortSignal) => Promise<A>,
  signal: AbortSignal,
  timeoutMs = REQUEST_TIMEOUT,
): Promise<Call<A>> {
  return request(AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])).then(
    (value) => ({ ok: true, value }),
    (error: Error) => classify(error),
  )
}

/** Decodes a successful answer, turning a shape this client does not know into `unsupported-response`. */
export function decoded<A, I>(answer: Call<unknown>, schema: Schema.Codec<A, I>): Call<A> {
  if (!answer.ok) return answer
  const value = Schema.decodeUnknownOption(schema)(answer.value)

  if (Option.isNone(value))
    return {
      ok: false,
      failure: "unsupported-response",
      missing: false,
      rejected: false,
      cause: { kind: "unknown" },
    }

  return { ok: true, value: value.value }
}

// Maps a native failure to a fixed category. `missing` is a declared session-not-found; `rejected` is a declared
// refusal of the request itself, which means nothing was created.
export function classify(error: Error): Call<never> {
  const stopped = aborted(error)

  if (stopped)
    return {
      ok: false,
      failure: "unreachable",
      missing: false,
      rejected: false,
      cause: { kind: "abort", timeout: stopped.timeout },
    }

  if (error instanceof ClientError) {
    const status = Schema.decodeUnknownOption(HttpStatus)(error.cause).pipe(Option.map((value) => value.status))
    const code = Option.getOrUndefined(status)

    const cause: CallCause =
      code === undefined ? { kind: "transport" } : { kind: "status", status: code, message: error.message }

    if (code === 401 || code === 403)
      return { ok: false, failure: "authentication-failed", missing: false, rejected: false, cause }

    if (error.reason === "Transport" || code === 503 || code === 502 || code === 504)
      return { ok: false, failure: "unreachable", missing: false, rejected: false, cause }

    return { ok: false, failure: "unsupported-response", missing: false, rejected: false, cause }
  }

  const cause: CallCause = { kind: "declared", tag: error.name, message: error.message }

  if (error.name === "UnauthorizedError")
    return { ok: false, failure: "authentication-failed", missing: false, rejected: false, cause }

  if (error.name === "SessionNotFoundError" || error.name === "MessageNotFoundError")
    return { ok: false, failure: "unsupported-response", missing: true, rejected: false, cause }

  const refused = [
    "InvalidRequestError",
    "ConflictError",
    "LocationNotFoundError",
    "AgentNotFoundError",
    "ProviderNotFoundError",
  ]

  return {
    ok: false,
    failure: "unsupported-response",
    missing: false,
    rejected: refused.includes(error.name),
    cause,
  }
}

// The client wraps a failed fetch in `ClientError("Transport", { cause })`, so the abort reason is one level down.
function aborted(error: Error): { readonly timeout: boolean } | undefined {
  for (const candidate of [error, error.cause]) {
    if (!(candidate instanceof Error)) continue

    if (candidate.name === "TimeoutError") return { timeout: true }

    if (candidate.name === "AbortError") return { timeout: false }
  }

  return undefined
}

/**
 * Whether a native session still matches its saved association. `identity-changed` means the same ID now names a
 * different session (project or creation time differ from the verified checkpoint).
 */
export function association(
  record: {
    readonly configuration: RunConfiguration
    readonly checkpoint?: { readonly project: string; readonly created: number }
  },
  session: NativeSession,
) {
  const checkpoint = { project: session.projectID, created: DateTime.toEpochMillis(session.time.created) }
  const fields = differences(record.configuration, session)

  if (
    record.checkpoint &&
    (record.checkpoint.project !== checkpoint.project || record.checkpoint.created !== checkpoint.created)
  )
    return { kind: "identity-changed", checkpoint } as const

  if (fields.length > 0) return { kind: "divergent", fields, checkpoint } as const

  return {
    kind: "match",
    checkpoint,
    browserGrant: (session.permissions?.length ?? 0) > record.configuration.permissions.length,
  } as const
}

// Exact comparison: the service stores the directory it was given, and a remote workspace must not be resolved
// against this machine's filesystem. Permission rules are ordered (the last match wins), so order matters.
function differences(requested: RunConfiguration, session: NativeSession) {
  const fields: ConfigurationField[] = []

  if (session.location.directory !== requested.workspace) fields.push("workspace")

  if (session.agent !== requested.agent) fields.push("agent")

  if (
    session.model?.providerID !== requested.model.providerID ||
    session.model.id !== requested.model.id ||
    variant(session.model) !== variant(requested.model)
  )
    fields.push("model")

  if (!permissionsMatch(requested.permissions, session.permissions ?? [])) fields.push("permissions")

  return fields
}

// Native session info reports an absent variant as "default" (core session/info.ts), and model switching compares
// them the same way.
function variant(model: RunConfiguration["model"]) {
  return model.variant ?? "default"
}

function permissionsMatch(requested: Permission.Ruleset, observed: Permission.Ruleset) {
  // The native browser plugin inserts this grant on attachment, even after a requested browser deny/ask.
  // Consume requested rules first: only extra grants may be skipped, never a missing or reordered requested rule.
  return (
    observed.reduce((next, rule) => {
      if (next < 0) return next
      const expected = requested[next]

      if (expected?.action === rule.action && expected.resource === rule.resource && expected.effect === rule.effect)
        return next + 1

      return rule.action === "browser" && rule.resource === "*" && rule.effect === "allow" ? next : -1
    }, 0) === requested.length
  )
}
