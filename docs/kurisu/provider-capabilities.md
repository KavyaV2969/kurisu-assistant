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

## Cancellation observation
To be recorded from a real provider smoke: whether aborting the HTTP request cancels upstream generation. Mandatory response invalidation applies regardless.