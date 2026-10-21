# Kurisu character pack

Data-only pack: manifest, prompts, expression PNGs, optional audio. Assets resolve only within this directory.

- `core.md` is the shared persona and is always included.
- `chat.md`, `live.md` and `final.md` are the mode prompts. A missing or empty `live.md`/`final.md` makes only that narration mode unavailable.
- `examples.md` is curated style reference, not runtime content or factual memory; it is not listed in the manifest.
- Prompt documents are plain UTF-8 text, at most 32 KiB each and 64 KiB together. No template language.
- `manifest.json` must keep `fallbackExpression` pointing at a declared expression.

Expressions: neutral, thinking, smug, annoyed, happy, embarrassed, worried.

The bundled expression PNGs are 512px copies of the final artwork, optimised losslessly after resizing to fit the
pack's 512 KiB per-image IPC limit. The panel, companion and taskbar icon use the same pack assets.

See `docs/kurisu/character-packs.md` for validation, selection and failure behaviour.
