# Character packs and prompt runtime (B5, corrected in B3)

Status: implemented in `packages/gui-extensions/src/kurisu/character/pack.ts`, `prompts.ts`, `dialogue.ts` and the
`Kurisu` Ipc. B3 adds validated, durable chat on top of this runtime. Live/final narration (B7), memory (B11) and
speech (B12) are outside these milestones; Conversation Mode's full product UI (B6) is still a scaffold.

## What a pack is

A pack is data only: `manifest.json`, the four prompt documents it declares, expression assets and optional audio. No
script, plugin, approval rule or remote URL is loaded or executed. A persona prompt is presentation text; it cannot
override application policy.

```text
characters/kurisu/
    manifest.json
    core.md      # shared persona, always included
    chat.md      # Conversation mode
    live.md      # Live narration (B7)
    final.md     # Final narration (B7)
    expressions/
    audio/       # optional
```

`manifest.json` declares `schemaVersion: 1`, `id`, `name`, `version`, `expressions`, `fallbackExpression` and the four
prompt paths. `fallbackExpression` must be an own key of `expressions`; inheriting `toString` or another prototype key
is not a declaration.

## Reachability

The main runtime discovers packs under an effective root set:

- when `KURISU_CHARACTERS_DIR` is set, it is the **only** root, so an override never composes with or creates false
  ambiguity against a bundled copy;
- otherwise the packaged `resources/characters` root is used when it exists, followed by `characters/` under the
  desktop process's current working directory.

`bun run kurisu:dev` sets `KURISU_CHARACTERS_DIR` to the absolute repository `characters/` directory. Desktop packaging
copies the repository `characters/` directory to `resources/characters`. Distinct matching packs inside the effective
root set remain ambiguous; discovery does not collapse them by id or version.

## Validation

Discovery and loading are separate:

| Entry point | Reads | Use |
|---|---|---|
| `discoverCharacterPacks(roots)` | each pack's manifest only | listing packs |
| `readPackManifest(root)` | one manifest through lexical containment | cheap preflight |
| `loadPack(root)` | manifest and all four prompts | before a pack is selected or used |
| `resolveAsset(root, path)` | nothing; real path resolution | expression/audio lookup |

`loadPack` rejects the pack when:

- the root, manifest or a declared prompt file is missing (`missing`);
- the manifest is not valid JSON or does not match the schema, `fallbackExpression` is not an own declared key, an
  expression id is empty or not a bounded `[A-Za-z0-9][A-Za-z0-9_-]{0,63}` token, a declared asset path is empty,
  absolute, drive-relative or longer than 512 units, a path escapes the pack after resolving junctions/symlinks, a
  prompt is not valid UTF-8, or `core`/`chat` is empty (`invalid`);
- a file cannot be read (`unreadable`);
- the manifest exceeds 64 KiB, one prompt exceeds 32 KiB, or all prompts exceed 64 KiB (`too-large`).

Manifests and prompts use the same containment boundary. Asset paths are checked lexically at manifest load, but assets
are not opened then: a missing PNG does not make text chat unavailable. `resolveAsset` repeats containment on the real
path when an asset is actually opened, so a junction or symlink cannot escape the pack.

Discovery is bounded. At most 512 directory entries are examined per root and at most 64 packs are returned. A bound
that stops discovery sets `truncated: true`; an individual unreadable or invalid pack is skipped. Results are ordered
deterministically by id, version and root. Listing an overflowing inventory returns a valid bounded reply rather than
an invalid IPC payload.

## Prompt assembly

`assembleCharacterPrompt` keeps application policy and persona content separate. The application-owned section defines
the response format, the untrusted-data boundary and the allowed expression vocabulary; pack documents cannot override
it.

```text
{application rules}

{core}

{mode}

## Response format
{JSON shape, limits, allowed expressions and fallback}

## Conversation data
{"history":[...],"message":"..."}
```

The JSON example uses the selected pack's fallback expression, so it is valid even when the pack does not declare
`neutral`. History and the new user text are serialized together as data; labels such as `User:` are not trusted as a
boundary. The new user turn is captured before it is appended to the durable conversation, so it appears once.

Only the newest eight history turns are candidates, and turns are dropped oldest first when the result would exceed
`MAX_PROMPT_CHARS` (32,768 UTF-16 units, enforced by the provider). The application rules, core prompt, mode prompt and
new user text are never truncated. A required empty prompt, an empty expression vocabulary, or a request that cannot
fit without history fails before any provider request.

The response format asks for one JSON object with one to eight segments and no extra fields. Unsupported expression
ids become the pack's declared fallback without a repair request. Structural or schema failure gets one repair attempt
with a bounded validator summary and the same request identity, deadline and pack snapshot; malformed model text is
never echoed into the repair prompt. Transport, authentication, cancellation and expired-deadline failures do not
repair.

## Selection and failure

`characterConfig.pack` is the single durable selection. Selecting a pack:

1. requires exactly one discovered pack to match `id` (and `version`, when supplied);
2. runs the full `loadPack` validation before persisting anything;
3. aborts every in-flight character generation, because a reply written for the old persona must not be published;
4. increments `characterConfig.revision`.

Capabilities are derived from the current configuration on every `getCharacterCapabilities` call; there is no separate
capability store to keep in sync. `selectCharacterPack` replies `{ result: "selected", config }` or a tagged rejection:
`pack-not-found`, `pack-ambiguous` or `pack-invalid`. A rejected selection leaves the stored configuration and revision
untouched. There is no silent fallback to another pack.

`listCharacterPacks` returns every discovered pack with `available: false` when `loadPack` fails, its declared
`expressions` and `fallbackExpression` for renderer-safe presentation, plus the currently selected ref (available or
not) and the discovery `truncated` flag, so the UI can show a broken selection instead of hiding it.

At chat time, an unavailable pack rejects the turn with
`{ result: "rejected", reason: "pack-unavailable" }` before anything is recorded or sent to the provider. The warning
log carries the pack id, version and error kind; prompts are never logged.

## Content and limits

| Document | Limit | Required |
|---|---|---|
| `manifest.json` | 64 KiB | yes |
| one prompt | 32 KiB UTF-8 | — |
| all prompts | 64 KiB UTF-8 | — |
| `core.md` | — | non-empty |
| `chat.md` | — | non-empty |
| `live.md`, `final.md` | — | may be empty until B7 |
| expressions | 64 declared ids | at least one |
| one asset path | 512 UTF-16 units | lexical containment |

Prompt files are plain UTF-8 text: no template language, includes, variables or conditional syntax. Code that needs
dynamic context supplies it in the prompt string, not by evaluating the pack.

## Verification

`pack.test.ts` covers manifest/schema failures, own-key fallback membership, expression ids and paths, containment
(including a Windows junction), missing and oversized prompts, prompt discovery, UTF-8, deterministic ordering,
bounded discovery and inventory overflow. `prompts.test.ts` covers assembly order, mode selection, the pack-fallback
example, serialized history, history trimming and the oversized-request path. `dialogue.test.ts` covers strict model
JSON, the response-size bound, one surrounding fence, fallback substitution and bounded failure summaries.
`character.test.ts` drives the real Ipc: selection persistence, listing availability, ambiguous ids, invalid packs,
`pack-unavailable` before provider dispatch, and abort-on-selection. `contract.test.ts` round-trips the tagged replies.

**Not verified:** the packaged `resources/characters` path on an installed build, the pack picker and actual image
rendering (no window consumer yet), and a real provider with the shipped prompts. `characters/kurisu/expressions/`
still has placeholders; the manifest declares the seven expected files, and missing images intentionally do not block
text chat. `view.tsx` remains a placeholder.
