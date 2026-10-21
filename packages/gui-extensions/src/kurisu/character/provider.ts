import { Option, Schema } from "effect"
import type { ServerEndpoints } from "../../sdk/main"
import type { ServerId } from "../contract"
import { call, connect } from "../native"
import type { CharacterMeter } from "./usage"
import type { CallCause } from "../native"

export type CharacterGenerationErrorKind =
  | "endpoint-unavailable"
  | "authentication-failed"
  | "unsupported-model"
  | "provider-error"
  | "cancelled"
  | "timeout"
  | "empty-input"
  | "oversized-input"
  | "oversized-output"
  | "limit-reached"

/**
 * One transport failure. The message is the classified kind, never the provider's text: provider messages may echo
 * the prompt or a credential, and this error reaches the renderer.
 */
export class CharacterGenerationError extends Error {
  readonly kind: CharacterGenerationErrorKind
  readonly requestId: string

  constructor(kind: CharacterGenerationErrorKind, requestId: string) {
    super(kind)
    this.name = "CharacterGenerationError"
    this.kind = kind
    this.requestId = requestId
  }
}

/**
 * Bound on the assembled prompt, in UTF-16 code units. The contract bounds the user's text at
 * `ExecutionLimits.contextText`; this leaves room for the pack prompts and the bounded conversation history around it.
 */
export const MAX_PROMPT_CHARS = 32_768

/** The generate route's default request timeout. */
export const DEFAULT_TIMEOUT_MS = 30_000

/** Bound on the text the route may return, in UTF-16 code units, before dialogue validation sees it. */
export const MAX_RESPONSE_CHARS = 65_536

export type CharacterGenerationRequest = {
  readonly endpoints: ServerEndpoints
  readonly server: ServerId
  readonly prompt: string
  readonly model?: { readonly providerID: string; readonly modelID: string }
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
  readonly maxPromptChars?: number
  readonly requestId?: string
  /** Counts this call against main's request limit and records its outcome. Omitted calls are not metered. */
  readonly meter?: CharacterMeter
}

export type CharacterGenerationResult = { readonly text: string; readonly requestId: string }

const GeneratedText = Schema.Struct({ text: Schema.String })

/**
 * Generates one tool-free character response through the selected server's OpenCode `/api/experimental/generate`
 * route. Authentication stays in main; the renderer never sees credentials. The route exposes no tools and creates no
 * persisted session, so this is the generation boundary itself, not an execution agent told not to use tools.
 */
export async function generateCharacterText(request: CharacterGenerationRequest): Promise<CharacterGenerationResult> {
  const requestId = request.requestId ?? crypto.randomUUID()
  const maxPromptChars = request.maxPromptChars ?? MAX_PROMPT_CHARS

  if (request.prompt.length === 0) throw new CharacterGenerationError("empty-input", requestId)

  if (request.prompt.length > maxPromptChars) throw new CharacterGenerationError("oversized-input", requestId)

  const connection = connect(request.endpoints, request.server)

  if (!connection) throw new CharacterGenerationError("endpoint-unavailable", requestId)

  // The limit counts requests that reach the provider; a refused call sends nothing.
  if (request.meter && !request.meter.admit()) throw new CharacterGenerationError("limit-reached", requestId)

  const started = performance.now()

  const answer = await call(
    (signal) =>
      connection.client.generate.text(
        {
          prompt: request.prompt,
          model: request.model ? { providerID: request.model.providerID, id: request.model.modelID } : undefined,
        },
        { signal },
      ),
    request.signal ?? new AbortController().signal,
    request.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  )

  if (!answer.ok) {
    const failure = generationFailure(answer.cause, requestId)
    request.meter?.settle(
      failure.kind === "cancelled" || failure.kind === "timeout" ? failure.kind : "failed",
      performance.now() - started,
    )

    throw failure
  }

  request.meter?.settle(request.signal?.aborted ? "cancelled" : "ready", performance.now() - started)

  // The transport can resolve after the caller stopped caring; the reply is discarded rather than published.
  if (request.signal?.aborted) throw new CharacterGenerationError("cancelled", requestId)

  const text = Schema.decodeUnknownOption(GeneratedText)(answer.value)

  if (Option.isNone(text)) throw new CharacterGenerationError("provider-error", requestId)

  if (text.value.text.length > MAX_RESPONSE_CHARS)
    throw new CharacterGenerationError("oversized-output", requestId)

  return { text: text.value.text, requestId }
}

function generationFailure(cause: CallCause, requestId: string): CharacterGenerationError {
  if (cause.kind === "abort")
    return new CharacterGenerationError(cause.timeout ? "timeout" : "cancelled", requestId)

  if (cause.kind === "status") {
    if (cause.status === 400) return new CharacterGenerationError("unsupported-model", requestId)

    if (cause.status === 401 || cause.status === 403)
      return new CharacterGenerationError("authentication-failed", requestId)

    return new CharacterGenerationError("provider-error", requestId)
  }

  if (cause.kind === "declared") {
    if (cause.tag === "InvalidRequestError") return new CharacterGenerationError("unsupported-model", requestId)

    if (cause.tag === "UnauthorizedError") return new CharacterGenerationError("authentication-failed", requestId)

    // `GenerateHandler` reports model selection as 400 and every other generation failure as 503, including a
    // provider without credentials ("Generation credentials are unavailable").
    if (cause.tag === "ServiceUnavailableError")
      return new CharacterGenerationError(
        /credentials are unavailable/i.test(cause.message ?? "") ? "authentication-failed" : "provider-error",
        requestId,
      )
  }

  return new CharacterGenerationError("provider-error", requestId)
}
