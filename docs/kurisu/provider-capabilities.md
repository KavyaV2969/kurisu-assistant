# Character provider capabilities (B1)

Status: implemented on `dev2`. This page separates what was **measured by a fixture test**, what is **derived from the
public route schema**, and what is **still unmeasured**. Do not read an `unavailable` row as a guess: each one is either
a protocol fact or a recorded observation.

## Route trace

`client.generate.text({ prompt, model })` (`packages/client/src/promise/generated/client.ts`, generated from
`packages/protocol/src/groups/generate.ts`) → `POST /api/experimental/generate` → `GenerateHandler`
(`packages/server/src/handlers/generate.ts`) → `Generate.Service.text` (`packages/core/src/generate.ts`) → `llm.generate`.
The client method unwraps the envelope, so callers receive `{ text }`.

The request body is only `{ prompt, model }` (`model` is `{ providerID, id, variant? }`). The success body is only
`{ data: { text } }`. Nothing else is sent or returned.

## Capability table

| Capability | State | How established |
|---|---|---|
| Structured output | `unavailable` | Protocol schema: the payload has only `prompt` and `model`; no schema/format field exists. |
| Usage accounting | `unavailable` | Protocol schema: the response is `{ data: { text } }`; no usage field exists. |
| Output token limit | `unavailable` | Protocol schema: no request field exists, and the handler sets none on `LLM.request`. |
| Cancellation (HTTP request) | `verified` | Fixture test: aborting the caller signal rejects the call and is classified `cancelled`. |
| Cancellation (upstream generation) | **unmeasured** | Requires the isolated server plus a slow fake provider; see *Cancellation observation*. |
| Tools exposed | **unknown** | The generate route's request shape has no `tools`/`tool_choice`; whether the upstream provider saw tools needs the B1 exit evidence. |

`character/capabilities.ts` derives these from whether a provider/model is configured: with none, every capability is
`unknown` and the entry reports `unavailable`; with both, the states above apply. `getCharacterCapabilities` derives the
result from the current configuration on every call; there is no separately written capability store to become stale.
Structured output remains `unavailable`: B3 requests JSON in the prompt and validates it locally instead of claiming a
provider-enforced response format.

## Failure table

| Case | Source | Kind |
|---|---|---|
| No endpoint for the server | client | `endpoint-unavailable` |
| Empty prompt | client | `empty-input` |
| Prompt over `MAX_PROMPT_CHARS` | client | `oversized-input` |
| `400 InvalidRequestError` (incl. "Model unavailable") | declared body | `unsupported-model` |
| `401` / `403` | declared body / status | `authentication-failed` |
| `503 ServiceUnavailableError` with "credentials are unavailable" | declared body | `authentication-failed` |
| `503` otherwise, `502`, `504`, transport failure | declared body / status | `provider-error` |
| Response body not `{ text }` | client | `provider-error` |
| Model text over the local dialogue response bound (65,536 UTF-8 bytes) | B3 validator | `oversized-output` -> `invalid-output` |
| Request timeout (`DEFAULT_TIMEOUT_MS`, or the call's `timeoutMs`) | client | `timeout` |
| Caller/instance abort | client | `cancelled` |

The response bound is a local parsing/publication guard, not a provider token or spend limit.

Every non-`cancelled`, non-`timeout` failure is logged as `{ requestId, kind, revision, durationMs }` only. The prompt,
the credential and the provider's message never reach a log, the Ipc reply, or the status event — asserted with a
canary prompt and credential in `character/character.test.ts`.

## Cancellation observation

Aborting the HTTP request stops the client wait and is verified by fixture. Whether OpenCode interrupts the upstream
provider's generation is **not yet measured**: it needs the isolated service with a slow local provider that records
whether its connection closes. Until that is recorded, correctness does not depend on it — `submitCharacterChat`
accepts a reply only while the request still owns its conversation and request slot and `characterConfig.revision` is
unchanged, so a response produced after a cancel or a configuration change is discarded (fixture: "a configuration
change discards a late reply without publishing it").

## Evidence

- `character/provider.test.ts` — real loopback server + real client: the failure matrix, timeout, abort, empty/oversized
  input and output, the model-reference shape, and the absent `tools`/`tool_choice`.
- `character/character.test.ts` — the real main entry: validated JSON and stable ids, repair, cancel, config-change
  and pack-change discard, unload without post-scope writes, failed cancellation settlement, concurrent/joined requests,
  the desktop concurrency bound, storage failure, execution-read isolation and log/reply/event sanitisation.
- Real-provider smoke (bounded JSON request, abort, bad model) is **not recorded here**: it requires
  `bun run kurisu:dev` with a configured key and stays out of the repository. Record it separately when run.
