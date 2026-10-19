import { OpenCode } from "@opencode/client/promise"
import type { ServerEndpoints } from "../../sdk/main"
import type { ServerId } from "../contract"

export type CharacterGenerationErrorKind =
  | "endpoint-unavailable"
  | "authentication-failed"
  | "unsupported-model"
  | "provider-error"
  | "cancelled"
  | "timeout"
  | "oversized-input"

export class CharacterGenerationError extends Error {
  readonly kind: CharacterGenerationErrorKind
  readonly requestId: string

  constructor(kind: CharacterGenerationErrorKind, requestId: string, message?: string) {
    super(message ?? kind)
    this.name = "CharacterGenerationError"
    this.kind = kind
    this.requestId = requestId
  }
}

export type CharacterGenerationRequest = {
  readonly endpoints: ServerEndpoints
  readonly server: ServerId
  readonly prompt: string
  readonly model?: { readonly providerID: string; readonly modelID: string }
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
  readonly maxPromptChars?: number
  readonly requestId?: string
}

export type CharacterGenerationResult = { readonly text: string; readonly requestId: string }

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")
}

function classify(error: unknown, requestId: string): CharacterGenerationError {
  if (error instanceof CharacterGenerationError) return error

  if (isAbortError(error)) {
    const name = error instanceof Error ? error.name : ""
    return new CharacterGenerationError(name === "TimeoutError" ? "timeout" : "cancelled", requestId, name)
  }

  if (error && typeof error === "object") {
    const status = (error as { status?: unknown; cause?: { status?: unknown } }).status ??
      (error as { cause?: { status?: unknown } }).cause?.status
    if (typeof status === "number") {
      if (status === 401 || status === 403) return new CharacterGenerationError("authentication-failed", requestId)
      if (status === 404) return new CharacterGenerationError("unsupported-model", requestId)
    }
    const name = (error as { name?: unknown }).name
    if (typeof name === "string" && name.toLowerCase().includes("abort")) {
      return new CharacterGenerationError("cancelled", requestId)
    }
  }

  return new CharacterGenerationError("provider-error", requestId)
}

/**
 * Generates one tool-free character response through the selected server's OpenCode
 * `server.generate.text` route. Authentication stays in main; the renderer never sees credentials.
 */
export async function generateCharacterText(request: CharacterGenerationRequest): Promise<CharacterGenerationResult> {
  const requestId = request.requestId ?? crypto.randomUUID()
  const maxPromptChars = request.maxPromptChars ?? 32_768

  if (request.prompt.length === 0 || request.prompt.length > maxPromptChars) {
    throw new CharacterGenerationError("oversized-input", requestId)
  }

  const endpoint = request.endpoints.get(request.server)
  if (!endpoint) throw new CharacterGenerationError("endpoint-unavailable", requestId)

  const client = OpenCode.make({ baseUrl: endpoint.url, headers: endpoint.headers })
  const timeoutMs = request.timeoutMs ?? 30_000
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const signals = [request.signal, timeoutSignal].filter((signal): signal is AbortSignal => Boolean(signal))
  const combined = signals.length > 0 ? AbortSignal.any(signals) : undefined

  try {
    const result = await client.server.generate.text(
      {
        prompt: request.prompt,
        model: request.model ? { providerID: request.model.providerID, modelID: request.model.modelID } : undefined,
      },
      combined ? { signal: combined } : undefined,
    )

    if (request.signal?.aborted) throw new CharacterGenerationError("cancelled", requestId)

    return { text: result.text, requestId }
  } catch (error) {
    throw classify(error, requestId)
  }
}