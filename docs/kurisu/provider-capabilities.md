# Character provider capabilities (B1)

## Route
- `client.server.generate.text({ prompt, model })` → `POST /api/experimental/generate`
- Returns `{ text }`. No structured-output enforcement, usage accounting or output-token limit is provided by this route.

## Verified / unknown / unavailable
| Capability | State | Notes |
|---|---|---|
| Structured output | unknown | Prompt-based JSON only; validate at dialogue boundary (B3). |
| Usage accounting | unknown | Report unknown, not zero. |
| Output token limit | unknown | Enforce client-side prompt bound only. |
| Cancellation | unknown | Test whether aborting the HTTP request stops upstream generation; document result. |

## Failure classification
endpoint-unavailable, authentication-failed, unsupported-model, provider-error, cancelled, timeout, oversized-input.

## Route trace
`client.generate.text` → `POST /api/experimental/generate` → `GenerateHandler` (`packages/server/src/handlers/generate.ts`) →
`Generate.Service.text` → core generate → `llm.generate`. The outgoing request carries no tools and creates no persisted execution session.

## Cancellation observation
Aborting the HTTP request cancels the client wait; whether upstream generation stops is provider-dependent and must be measured. Mandatory response invalidation (request id + config revision) applies regardless.

## Failure table
| Case | Status | Kind |
|---|---|---|
| Missing endpoint | n/a | endpoint-unavailable |
| 400 InvalidRequestError (bad model) | 400 | unsupported-model |
| 401/403 | 401/403 | authentication-failed |
| 503 with auth/credential detail | 503 | authentication-failed |
| 503 otherwise | 503 | provider-error |
| Timeout | client | timeout |
| Abort | client | cancelled |
| Empty/oversized prompt | client | oversized-input |