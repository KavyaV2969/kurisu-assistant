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
  readonly fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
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
    const record = error as {
      status?: unknown
      cause?: { status?: unknown; message?: unknown } | Error
      detail?: unknown
      message?: unknown
      name?: unknown
    }
    const causeStatus = record.cause && typeof record.cause === "object" ? (record.cause as { status?: unknown }).status : undefined
    const status = typeof record.status === "number" ? record.status : typeof causeStatus === "number" ? causeStatus : undefined
    const detail = [record.detail, record.cause instanceof Error ? record.cause.message : (record.cause as { message?: unknown })?.message, record.message]
      .filter((value) => typeof value === "string")
      .join(" ")

    if (typeof status === "number") {
      if (status === 400) return new CharacterGenerationError("unsupported-model", requestId)
      if (status === 401 || status === 403) return new CharacterGenerationError("authentication-failed", requestId)
      if (status === 503) {
        if (/credential|auth|unauthor|forbidden/i.test(detail)) {
          return new CharacterGenerationError("authentication-failed", requestId)
        }
        return new CharacterGenerationError("provider-error", requestId)
      }
    }
    const name = typeof record.name === "string" ? record.name : ""
    const reason = (error as { reason?: unknown }).reason
    if (name === "InvalidRequestError") return new CharacterGenerationError("unsupported-model", requestId)
    if (name === "ServiceUnavailableError") {
      if (/credential|auth|unauthor|forbidden/i.test(detail)) {
        return new CharacterGenerationError("authentication-failed", requestId)
      }
      return new CharacterGenerationError("provider-error", requestId)
    }
    if (reason === "Transport" || /timed out/i.test(detail)) {
      if (/timed out/i.test(detail)) return new CharacterGenerationError("timeout", requestId)
      return new CharacterGenerationError("cancelled", requestId)
    }
    if (name.toLowerCase().includes("abort") || /abort/i.test(detail)) {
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

  const client = OpenCode.make({ baseUrl: endpoint.url, headers: endpoint.headers, fetch: request.fetch as unknown as typeof globalThis.fetch })
  const timeoutMs = request.timeoutMs ?? 30_000
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const signals = [request.signal, timeoutSignal].filter((signal): signal is AbortSignal => Boolean(signal))
  const combined = signals.length > 0 ? AbortSignal.any(signals) : undefined

  try {
    const result = await client.generate.text(
      {
        prompt: request.prompt,
        model: request.model ? { providerID: request.model.providerID, id: request.model.modelID } : undefined,
      },
      combined ? { signal: combined } : undefined,
    )

    if (request.signal?.aborted) throw new CharacterGenerationError("cancelled", requestId)

    return { text: result.text, requestId }
  } catch (error) {
    throw classify(error, requestId)
  }
}