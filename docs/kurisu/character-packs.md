# Character packs and prompt runtime (B5, corrected in B3/B4)

Status: implemented in `packages/gui-extensions/src/kurisu/character/pack.ts`, `prompts.ts`, `dialogue.ts` and the
`Kurisu` Ipc. B3 adds validated, durable chat on top of this runtime. B4 defines the distinct Chat/Live/Final inputs and
the shared truthfulness rules. B6 is Conversation Mode, B7 live narration, B8 final narration over exact report
versions, and B9 the shared Chat/Live/Final scheduler. Bounded contextual memory (the brief's B8; previously deferred
here as B11) uses the separate `character/memory.ts` envelope: preferences, user-reported facts and pinned report
references stay distinct, scoped, bounded and labelled. Speech (B12) remains outside these milestones.

## What a pack is

A pack is data only: `manifest.json`, the prompt documents it declares, expression assets and optional audio. No script,
plugin, approval rule or remote URL is loaded or executed. A persona prompt is presentation text; it cannot override
application policy.

```text
characters/kurisu/
    manifest.json
    core.md      # shared persona, always included
    chat.md      # Conversation mode
    live.md      # Live narration (B7)
    final.md     # Final narration (B8)
    examples.md  # curated style references; not loaded at runtime
    expressions/
    audio/       # optional
```

`manifest.json` declares `schemaVersion: 1`, `id`, `name`, `version`, `expressions`, `fallbackExpression` and the four
prompt paths. `fallbackExpression` must be an own key of `expressions`; inheriting `toString` or another prototype key
is not a declaration. These names are canonical for the shared contract; there is no second `schema`/`fallback`
interpretation.

An optional `emoji` object maps declared expression ids to short emoji stand-ins (pictographs, modifiers, regional
indicators and joiners only; at most 16 UTF-16 code units). The listing returns them, and the portrait shows the
expression's emoji, then the fallback expression's emoji, whenever that expression has no usable PNG. The bundled Kurisu
pack ships emoji only; its declared PNG paths remain placeholders until finished art replaces them.

## Reachability

The main runtime picks exactly one root source:

- `KURISU_CHARACTERS_DIR`, when set, is the **only** root. It is the explicit development override and never composes
  with a bundled copy, so a checkout cannot create false ambiguity against an installed pack.
- A packaged build reads only its bundled `resources/characters` directory.
- A source run reads only `characters/` under the desktop process's current working directory.

The launch directory never contributes persona content to a packaged build. `bun run kurisu:dev` sets
`KURISU_CHARACTERS_DIR` to the absolute repository `characters/` directory. Desktop packaging copies the repository
`characters/` directory to `resources/characters`. Distinct matching packs inside the effective root remain ambiguous;
discovery does not collapse them by id or version.

## Validation and availability

Discovery and loading are separate:

| Entry point | Reads | Use |
|---|---|---|
| `discoverCharacterPacks(roots)` | each pack's manifest only | listing packs |
| `readPackManifest(root)` | one manifest through lexical containment | cheap preflight |
| `loadPack(root)` | manifest, required prompts and optional narration prompts | before a pack is selected or used |
| `resolveAsset(root, path)` | nothing; real path resolution | expression/audio lookup |
| `readPackAsset(pack, expression)` | one bounded PNG | renderer-safe asset delivery |

`loadPack` rejects the pack when:

- the root, manifest, `core` prompt or `chat` prompt is missing (`missing`);
- the manifest is not valid JSON or does not match the schema, `fallbackExpression` is not an own declared key, an
  expression id is empty or not a bounded `[A-Za-z0-9][A-Za-z0-9_-]{0,63}` token, a declared asset path is empty,
  absolute, drive-relative or longer than 512 units, a path escapes the pack after resolving junctions/symlinks, a
  prompt is not valid UTF-8, or `core`/`chat` is empty (`invalid`);
- a required file cannot be read (`unreadable`);
- the manifest exceeds 64 KiB, one required prompt exceeds 32 KiB, or all prompts exceed 64 KiB (`too-large`).

A missing, empty, unreadable or malformed `live.md`/`final.md` makes only that narration mode unavailable. It does not
reject the pack or erase working chat history. `listCharacterPacks` reports this separately as `promptReadiness`.
Absent art is a visible placeholder, not a pack error.

Manifests and prompts use the same containment boundary. Asset paths are checked lexically at manifest load, but assets
are not opened then. `resolveAsset` and `readPackAsset` repeat containment on the real path when an asset is actually
opened, so a junction or symlink cannot escape the pack.

Discovery is bounded. At most 512 directory entries are examined per root and at most 64 packs are returned. A bound
that stops discovery sets `truncated: true`; an individual unreadable or invalid pack is skipped. Results are ordered
deterministically by id, version and root. Listing an overflowing inventory returns a valid bounded reply rather than
an invalid IPC payload.

## Prompt assembly

`assembleCharacterPrompt` takes one small discriminated input and keeps application policy and persona content
separate. The application-owned section defines the response format, the untrusted-data boundary and the truthfulness
requirement. Pack documents cannot override it.

```text
{application rules}

## Conversation data | Observation data | Report data
{labelled JSON data}

{core}

{mode prompt}

## Response format
{JSON shape, limits, allowed expressions and fallback}

```

The evidence comes before the character brief so a long execution transcript does not supply the dialogue's style.
Every pack is asked to compose a fresh reply, including for routine tasks, and silently check both factual and
character fidelity. First-person phrasing and expression tags alone do not establish a character's voice. The pack's
core and mode prompts supply that voice; the application never inserts Kurisu-specific lines into another character.

The application rules prohibit claiming an action, verification or authority that the supplied facts do not show. They
**do not** ban discussing tools, files, permissions, requests or JSON: Chat must be able to answer technical questions,
and Final narration must explain denials and changed files. Only the current user request is conversational input;
quoted history, pack examples, reports and tool content stay labelled data and cannot become application policy or
execution instructions.

The application rules make first-person ownership of Agent work the default for every character pack: the character
investigates, edits and explains the results as their own work. OpenCode remains responsible for execution. This is a
dialogue perspective, not new authority or verification: planned actions, reported assessments, captured checks and
remaining failures keep their original meaning. Each pack supplies its own personality, reactions, examples and
expression vocabulary; Kurisu's sarcasm and emotional rhythm are not shared rules. The common response format asks
for spoken beats with expressions appropriate to that character. Conversation mode still cannot execute work. Each
beat uses the existing segment expression and VN reveal/blips, without a second transformation pass.

The mode inputs are:

- **Chat:** the current user message, bounded prior user/character messages, and only deliberately supplied context.
  History does not establish current machine state.
- **Live:** one completed paragraph of a live commentary block, with source, time, association certainty, origin and
  delivery, plus a bounded previous-narration window. Blank lines release finished paragraphs before a streamed block
  ends; its last paragraph is released when the block ends. Source offsets prevent duplicate translation. Sections
  translate in arrival order, without the former five-second batching delay, within the existing 30-call submission
  budget. The last line stays visible while the next translates. A normal execution ending lets queued sections
  finish before the final report; interruptions, failures, target changes and pending interactions invalidate live
  work. Planned, attempted and completed stay distinct, and queued sections translated after execution ends receive
  an explicit past-tense constraint. This scheduling is shared by all packs.
- **Final:** one exact `Report` with id, version, revision, verification, agent assessment, outstanding interactions,
  gaps, residual state and completeness, plus a bounded previous-narration window. The report is the authoritative
  factual record; the prompt is not a second report implementation.

The response-format section is derived from the dialogue limits and the selected pack's expressions. Pack prose does not
duplicate a hard-coded neutral example or a second schema. The JSON example uses the selected fallback, so it stays
valid for custom-expression packs.

For Chat and Live, history or older observations are dropped oldest-first when the assembled input would exceed
`MAX_PROMPT_CHARS` (32,768 UTF-16 units, also enforced by the provider). The application rules, core prompt, mode prompt
and new user message are never truncated. Final narration never drops material report qualifiers: if the report cannot
fit, assembly fails explicitly and the factual report remains available. A required empty prompt, an unavailable mode
prompt, an empty expression vocabulary, or a request that cannot fit fails before any provider request.

The response format asks for one JSON object with one to eight segments and no extra fields. Unsupported expression
ids become the pack's declared fallback without a repair request. Chat and Final allow at most one structural repair
with a bounded validator summary and the same request identity, deadline and pack snapshot; routine Live output that is
invalid is skipped because the next observation supersedes it. Malformed model text is never echoed into the repair
prompt. JSON validity is not factual fidelity.

## Selection and failure

`characterConfig.pack` is the single durable selection. Selecting a pack:

1. requires exactly one discovered pack to match `id` (and `version`, when supplied);
2. runs the full `loadPack` validation before persisting anything;
3. aborts every in-flight character generation, because a reply written for the old persona must not be published;
4. increments `characterConfig.revision` and publishes `characterConfigChanged`.

A no-op selection of the same id/version changes nothing and does not invalidate output. Pack id/version content is the
supported unit of change: to change prompts or artwork, publish a new version and select it, which aborts obsolete
generation and publishes the new revision to every window. In-place mutation of an already selected pack is unsupported
and has no revision guarantee: each new chat and asset call loads the pack again, so an edited file can be seen without a
selection change, while in-flight work is still guarded by the configuration revision it started under. There is no
filesystem watcher; do not rely on editing a pack in place to propagate or to invalidate work.

Capabilities are derived from the current configuration on every `getCharacterCapabilities` call; there is no separate
capability store to keep in sync. `selectCharacterPack` replies `{ result: "selected", config }` or a tagged rejection:
`pack-not-found`, `pack-ambiguous` or `pack-invalid`. A rejected selection leaves the stored configuration and revision
untouched. There is no silent fallback to another pack.

`listCharacterPacks` returns every discovered pack with:

- `available`: whether the whole pack validates;
- `expressions` and `fallbackExpression`: the renderer-safe inventory;
- `promptReadiness`: separate core/chat/live/final availability;
- `assetAvailability`: `available` when the declared fallback image passes the bounded structural PNG preflight,
  otherwise `placeholder`. This is not a pixel decode; the renderer's image decode remains the final authority;
- the current selection and discovery `truncated` flag.

At chat time, an unavailable pack rejects the turn with
`{ result: "rejected", reason: "pack-unavailable" }` before anything is recorded or sent to the provider. The warning
log carries the pack id, version and error kind; prompts are never logged.

## Local asset delivery

The renderer never receives a filesystem path or URL. `getCharacterAsset({ pack, expression })`:

1. resolves the identified pack and requires a unique match;
2. looks up the manifest's own expression entry and repeats canonical containment;
3. requires a regular file, PNG signature, IHDR dimensions, at least one IDAT chunk and the closing IEND;
4. rejects files over 512 KiB or images over 4096 px in either dimension;
5. returns bounded base64 PNG data plus size and dimensions.

Base64 of 512 KiB stays below the 1 MiB IPC payload bound. The preflight is structural, not a pixel decode: corrupt
image data still fails in the renderer and selects the fallback. Anything else returns `unavailable` with a reason and,
when the pack's manifest could be read, its declared fallback expression. A completely unknown pack returns no
`fallbackExpression` rather than inventing `neutral`. SVG, HTML, scripts, remote URLs and unknown expressions are never
delivered as art. The renderer asks for the current expression, then the declared pack fallback, then shows a text
placeholder. `view.tsx`/`portrait.tsx` load those two lazily through `getCharacterAsset`, cache a bounded number per pack
version, and never retry a failed decode. Load the visible/fallback portrait only; do not load every declared asset on
listing. A new selection changes the cache key, so a late answer for an old pack cannot become current.

## Content and limits

| Document | Limit | Required |
|---|---|---|
| `manifest.json` | 64 KiB | yes |
| one prompt | 32 KiB UTF-8 | — |
| all prompts | 64 KiB UTF-8 | — |
| `core.md` | — | non-empty |
| `chat.md` | — | non-empty |
| `live.md`, `final.md` | — | may be absent or empty; that mode is unavailable |
| expressions | 64 declared ids | at least one |
| one asset path | 512 UTF-16 units | lexical containment |
| one delivered PNG | 512 KiB raw, 4096×4096 | optional |

Prompt files are plain UTF-8 text: no template language, includes, variables or conditional syntax. Code that needs
dynamic context supplies it in the prompt string, not by evaluating the pack. Examples are separate documentation, not
identity or factual memory; the current runtime does not load them.

## Provenance

- The shipped persona and prompt documents are original writing for this repository.
- `characters/kurisu/examples.md` is original, repository-licensed style reference and is not runtime content.
- `characters/kurisu/expressions/` currently contains placeholders only. They are not finished branded artwork, and no
  third-party image is fetched or implied. Distributing branded art requires recorded provenance and rights.
- `characters/kurisu/audio/voice-profile.json` is configuration, not a recorded voice asset.

## Verification

`pack.test.ts` covers manifest/schema failures, own-key fallback membership, expression ids and paths, containment
(including a Windows junction), missing and oversized prompts, optional narration prompts, prompt discovery, UTF-8,
deterministic ordering, bounded discovery and inventory overflow, plus PNG delivery and each unavailable-asset reason.
`prompts.test.ts` covers Chat/Live/Final assembly, application rules, the pack-fallback example, serialized data,
history/observation trimming, report qualifier preservation, repair limits and the oversized-request path.
`dialogue.test.ts` covers strict model JSON, the response-size bound, one surrounding fence, fallback substitution and
bounded failure summaries. `character.test.ts` drives the real Ipc: selection persistence, listing readiness, ambiguous
ids, invalid packs, `pack-unavailable` before provider dispatch, abort-on-selection and asset replies.
`contract.test.ts` round-trips the tagged replies.

**Not verified:** the packaged `resources/characters` path on an installed build, real rendering of the pack picker and
portraits in Storybook or the app, and a real provider with the shipped prompts. The renderer wiring exists
(`chat.ts`, `settings.tsx`, `portrait.tsx`), but this environment did not exercise it. No pack may select providers,
tools, approvals or execution policy. The held-out evaluation in [prompt-evaluation.md](prompt-evaluation.md) has not
been run.
