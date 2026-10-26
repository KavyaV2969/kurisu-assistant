# Milestone B1 — Prove the generation boundary (plan)

> **Historical plan.** The B1 boundary is implemented on `dev2`; the measured capability and failure facts live in
> [provider-capabilities.md](provider-capabilities.md). B3 superseded its raw-text product route with
> `submitCharacterChat` and retired `generateCharacter`; `generateCharacterText` remains private transport. This file is
> kept as the original plan of record. Two exit items remain unmeasured and are called out in the capability page:
> upstream-generation cancellation and the real-provider smoke.

## Goal
Demonstrate that one explicitly selected character model generates text through a verified, tool-free
transport, with cancellation, failure isolation and sanitised diagnostics. No execution session is
created and no tools are exposed.

## Scope (B1 only)
In scope: provider/model selection, endpoint availability/auth/model errors, bounded input, timeout,
cancellation, late-response discarding, sanitised diagnostics, capability record, transport smoke test.
Out of scope: structured dialogue validation (B3), live/final narration (B7), memory (B11), speech (B12).

## Files to touch
- `packages/gui-extensions/src/kurisu/character/provider.ts` — extend the thin transport.
- `packages/gui-extensions/src/kurisu/contract.ts` — add `characterConfig`, `setCharacterConfig`, `generateChat` (or equivalent) methods + events.
- `packages/gui-extensions/src/kurisu/index.ts` — add `Store.main` for character provider/model/config revision.
- `packages/gui-extensions/src/kurisu/main.ts` — construct runtime, provide IPC, keep one instance.
- `packages/gui-extensions/src/kurisu/character/capabilities.ts` (new) — capability record schema.
- `packages/gui-extensions/src/kurisu/character/provider.test.ts` (new) — transport tests using real inputs.
- `docs/kurisu/provider-capabilities.md` (new) — capability table + cancellation observations.

## Implementation steps

1. **Trace the route.** Document `client.server.generate.text({ prompt, model })` → server handler → provider call.
   Record whether upstream cancellation actually cancels generation (test with a slow prompt + abort).

2. **Capability record.** Define `CharacterCapabilities` with verified/unknown/unavailable for:
   structured output, usage accounting, output token limit, cancellation. Store as a main-owned value,
   refreshed on config change. Never claim support that was not verified.

3. **Provider config.** One coherent record (`providerID`, `modelID`, `revision`) stored via `Store.main`.
   Independent of execution model. Revision increments on any change.

4. **Transport.** Extend `generateCharacterText` to:
   - resolve endpoint via `ServerEndpoints` (main only),
   - apply `AbortSignal` (combine caller + instance lifetime),
   - enforce bounded prompt size before sending,
   - apply request timeout,
   - return `{ text }` or throw a classified error (endpoint-unavailable, authentication-failed,
     unsupported-model, provider-error, cancelled, timeout),
   - discard late responses after abort (compare request id / revision),
   - log only classified error + request id, never prompt/credentials/raw response.

5. **IPC.** Add methods: `getCharacterConfig`, `setCharacterConfig`, `generateCharacter` (chat mode; B3 later replaced
   this raw-text method with `submitCharacterChat`).
   Event: `characterGenerationChanged` with status (generating/unavailable/cancelled/failed/ready) +
   request id + revision. No arbitrary system prompts from renderer.

6. **Cancellation.** Separate: cancel character generation (this), stop audio (later), interrupt execution (C).
   Cancelling generation must not touch execution.

7. **Tests.** Transport tests with real inputs (not mocks where avoidable): endpoint missing, auth failure,
   timeout, abort before/after response, late response discarded, oversized prompt rejected, no tools in request.

## Exit evidence
- Smoke: one bounded request/response with a real provider (recorded separately if credentials available).
- Failure table: endpoint-unavailable, authentication-failed, unsupported-model, provider-error, timeout, cancelled.
- Cancellation observation: whether upstream generation actually stops.
- Capability table documented in `docs/kurisu/provider-capabilities.md`.
- Deterministic test proving a late response cannot become current after cancellation.

## Risks / open questions
- Whether `server.generate.text` supports structured output, usage, output-token limits (likely not).
  If structured output is required for B3, decide then between a narrow direct transport vs. prompt-based JSON + validation.
- Provider fallback must never silently reroute content; only explicit user selection changes destination.