# Character pack runtime (B5)

Status: implemented in `packages/gui-extensions/src/kurisu/character/pack.ts`, `prompts.ts` and the `Kurisu` Ipc.
Dialogue validation (B3), live/final narration (B6), memory (B8) and speech (B9) are out of scope here.

## What a pack is

A pack is data only: `manifest.json`, the four prompt documents it declares, expression assets and optional audio. No
script, plugin, approval rule or remote URL is loaded or executed. A persona prompt is presentation text; it cannot
override application policy.

```text
characters/kurisu/
    manifest.json
    core.md      # shared persona, always included
    chat.md      # Conversation mode
    live.md      # Live narration (B6)
    final.md     # Final narration (B6)
    expressions/
    audio/       # optional
```

`manifest.json` declares `schemaVersion: 1`, `id`, `name`, `version`, `expressions`, `fallbackExpression` and the four
prompt paths. `fallbackExpression` must name a declared expression.

## Validation

Discovery and loading are separate:

| Entry point | Reads | Use |
|---|---|---|
| `discoverCharacterPacks(roots)` | each pack's manifest only | listing packs |
| `readPackManifest(root)` | one manifest and its lexical path containment | cheap preflight |
| `loadPack(root)` | manifest and all four prompts | before a pack is selected or used |
| `resolveAsset(root, path)` | nothing; real path resolution | expression/audio lookup |

`loadPack` rejects the pack when:

- the root, manifest or a declared prompt file is missing (`missing`);
- the manifest is not valid JSON or does not match the schema, `fallbackExpression` is undeclared, a path escapes the
  pack after resolving junctions/symlinks, a prompt is not valid UTF-8, or `core`/`chat` is empty (`invalid`);
- a file cannot be read (`unreadable`);
- the manifest exceeds 64 KiB, one prompt exceeds 32 KiB, or all prompts exceed 64 KiB (`too-large`).

`live` and `final` may be empty until their modes ship. Assets are not read by `loadPack`; containment is checked when an
asset is resolved, so a missing PNG does not make chat unavailable.

Paths must be relative and stay inside the pack. The check resolves the real path, so a junction or symlink inside the
pack cannot point outside it. Absolute paths and Windows drive-relative paths (`C:foo`) are rejected.

## Prompt assembly

`assembleCharacterPrompt` builds one text prompt from the pack:

```text
{core}

{mode}

Conversation:
{history}

User: {text}
Character:
```

`mode` is `chat`, `live` or `final`; `core` is always included. Only the newest eight history turns are candidates, and
turns are dropped oldest first when the result would exceed `MAX_PROMPT_CHARS` (32,768 UTF-16 units, enforced by the
provider). The core prompt, mode prompt and new user text are never truncated. A mode prompt that is empty, or a request
that cannot fit without history, fails before any provider request.

Conversation history is captured before the new user message is appended, so the new text appears once.

## Selection and failure

`characterConfig.pack` is the single durable selection. Selecting a pack:

1. requires exactly one discovered pack to match `id` (and `version`, when supplied);
2. runs the full `loadPack` validation before persisting anything;
3. aborts every in-flight character generation, because a reply written for the old persona must not be published;
4. increments `characterConfig.revision` and updates the measured capabilities.

`selectCharacterPack` replies `{ result: "selected", config }` or a tagged rejection: `pack-not-found`,
`pack-ambiguous` or `pack-invalid`. A rejected selection leaves the stored configuration and revision untouched. There is
no silent fallback to another pack.

`listCharacterPacks` returns every discovered pack with `available: false` when `loadPack` fails, plus the currently
selected ref (available or not), so the UI can show a broken selection instead of hiding it.

At chat time, an unavailable pack rejects the turn with `pack-unavailable` and emits
`characterGenerationChanged { status: "unavailable", reason: "pack-unavailable" }` before contacting the provider. The
warning log carries the pack id, version and error kind; prompts are never logged.

## Content and limits

| Document | Limit | Required |
|---|---|---|
| `manifest.json` | 64 KiB | yes |
| one prompt | 32 KiB UTF-8 | — |
| all prompts | 64 KiB UTF-8 | — |
| `core.md` | — | non-empty |
| `chat.md` | — | non-empty |
| `live.md`, `final.md` | — | may be empty until B6 |

Prompt files are plain UTF-8 text: no template language, includes, variables or conditional syntax. Code that needs
dynamic context supplies it in the prompt string, not by evaluating the pack.

## Verification

`pack.test.ts` covers manifest/schema failures, containment (including a Windows junction), missing and oversized
prompts, prompt discovery, UTF-8 and deterministic ordering. `prompts.test.ts` covers assembly order, mode selection,
history trimming and the oversized-request path. `character.test.ts` drives the real Ipc: selection persistence,
listing availability, ambiguous ids, invalid packs, `pack-unavailable` and abort-on-selection. `contract.test.ts`
round-trips the tagged replies.
