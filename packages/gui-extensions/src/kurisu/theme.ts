import { resolveThemeVariant, resolveThemeVariantV2, type ThemeVariant } from "@opencode/ui/theme"

/**
 * KURISU's terminal look: green on near-black with a teal accent. It is resolved through the app's own theme
 * functions, so every legacy and v2 token the app reads is derived consistently from one palette instead of being
 * hand-picked.
 */
const variant: ThemeVariant = {
  palette: {
    neutral: "#030703",
    ink: "#3dff8a",
    primary: "#22e06b",
    accent: "#19e6c8",
    success: "#3dff8a",
    warning: "#d7ff4f",
    error: "#ff4f6a",
    info: "#19e6c8",
    interactive: "#19e6c8",
    diffAdd: "#59ff9c",
    diffDelete: "#ff6b7d",
  },
  overrides: {
    "text-weak": "#5fae7a",
    "syntax-comment": "#4f8f63",
    "syntax-keyword": "#19e6c8",
    "syntax-string": "#7dffaf",
    "syntax-primitive": "#19e6c8",
    "syntax-variable": "#b6ffd0",
    "syntax-property": "#5cf2dd",
    "syntax-type": "#d7ff4f",
    "syntax-constant": "#ffc65c",
    "syntax-operator": "#5cf2dd",
    "syntax-punctuation": "#7fbf95",
    "syntax-object": "#b6ffd0",
    "markdown-heading": "#19e6c8",
    "markdown-text": "#b6ffd0",
    "markdown-link": "#19e6c8",
    "markdown-link-text": "#5cf2dd",
    "markdown-code": "#7dffaf",
    "markdown-block-quote": "#5fae7a",
    "markdown-emph": "#ffc65c",
    "markdown-strong": "#d7ff4f",
    "markdown-horizontal-rule": "#2f6b45",
    "markdown-list-item": "#19e6c8",
    "markdown-list-enumeration": "#5cf2dd",
    "markdown-image": "#19e6c8",
    "markdown-image-text": "#5cf2dd",
    "markdown-code-block": "#b6ffd0",
  },
  v2Overrides: {
    "v2-text-text-base": "#b6ffd0",
    "v2-text-text-muted": "#5fae7a",
    "v2-text-text-faint": "#3f7a55",
    "v2-background-bg-accent": "#0f8f6a",
    "v2-text-text-accent": "#19e6c8",
    "v2-text-text-accent-hover": "#5cf2dd",
    "v2-icon-icon-base": "#7fdc9f",
    "v2-icon-icon-accent": "#19e6c8",
    "v2-icon-icon-accent-hover": "#5cf2dd",
    "v2-border-border-focus": "#19e6c8",
  },
}

/** Courier first, then the closest typewriter faces each platform ships. */
const typewriter = `"Courier Prime", "Courier New", Courier, "Nimbus Mono PS", "Liberation Mono", monospace`

/**
 * The stylesheet every KURISU window contributes. Token declarations are `!important` so they hold over the user's
 * selected app theme and the inline font settings the app writes on the root element; the theme is KURISU's identity.
 * It also carries the portrait's glitch and the visual-novel vibration, which only apply to KURISU's own classes.
 */
export function kurisuStyle(): string {
  const tokens = [
    ...Object.entries(resolveThemeVariant(variant, true)),
    ...Object.entries(resolveThemeVariantV2(variant, true)),
  ]
    .map(([key, value]) => `--${key}: ${value} !important;`)
    .join("\n  ")

  return `:root {
  color-scheme: dark !important;
  accent-color: var(--v2-icon-icon-accent);
  --text-mix-blend-mode: plus-lighter !important;
  --font-family-sans: ${typewriter} !important;
  --font-family-mono: ${typewriter} !important;
  ${tokens}
}
/* The app still marks the document light when the system is; its light-only rules (the sent-message bubble) read these
   light primitives, so point them at their dark counterparts. */
:root[data-color-scheme="light"] {
  --v2-blue-100: var(--v2-blue-1200) !important;
  --v2-blue-700: var(--v2-blue-300) !important;
}
/* Courier is wider than the app's face: segmented options grow to fit their label instead of clipping it. */
:root [data-slot="segmented-control-v2"]:not(.segmented-control-v2--full-width) {
  width: fit-content;
  min-width: 232px;
}
:root [data-slot="segmented-control-v2-item"] {
  flex: 1 0 auto;
}
/* Plain controls otherwise get Chromium's faint default ring, invisible on near-black; components' own rings win. */
:where(button, select, a, [tabindex]):focus-visible {
  outline: 2px solid var(--v2-border-border-focus);
  outline-offset: 1px;
}
html, body {
  background-color: #030703 !important;
}
body, button, input, textarea, select, code, pre, kbd {
  font-family: ${typewriter} !important;
}
::selection {
  background: #19e6c855;
}
${effects}`
}

// Frameless KURISU windows move by their headers; controls inside stay clickable. The glitch filter is always on: a
// teal and a blue copy of the art offset by a pixel and a half (a colour split) under faint scanlines; every few seconds it
// bursts for about a third of a second, jittering the art and slicing the copies. The copies sit inside the portrait, so
// its rounded crop cannot hide them. The visual-novel shake runs on a separate wrapper, because two
// animations on one element replace each other. Under reduced motion the filter stays but nothing moves.
const effects = `@keyframes kurisu-glitch {
  0%, 89%, 97%, 100% { transform: none; }
  90% { transform: translate(-2px, 0) skewX(-2deg); }
  92% { transform: translate(2px, 1px); }
  94% { transform: translate(-1px, -1px) skewX(1deg); }
  96% { transform: translate(1px, 0); }
}
@keyframes kurisu-ghost-a {
  0%, 89%, 97%, 100% { opacity: 0.32; transform: translateX(1.5px); clip-path: inset(0); }
  90% { opacity: 0.9; transform: translateX(5px); clip-path: inset(10% 0 55% 0); }
  92% { opacity: 0.75; transform: translateX(-3px); clip-path: inset(48% 0 20% 0); }
  94% { opacity: 0.85; transform: translateX(6px); clip-path: inset(70% 0 4% 0); }
  96% { opacity: 0.55; transform: translateX(-2px); clip-path: inset(28% 0 42% 0); }
}
@keyframes kurisu-ghost-b {
  0%, 89%, 97%, 100% { opacity: 0.27; transform: translateX(-1.5px); clip-path: inset(0); }
  90% { opacity: 0.7; transform: translateX(-5px); clip-path: inset(62% 0 12% 0); }
  92% { opacity: 0.85; transform: translateX(3px); clip-path: inset(5% 0 70% 0); }
  94% { opacity: 0.6; transform: translateX(-6px); clip-path: inset(35% 0 38% 0); }
  96% { opacity: 0.45; transform: translateX(2px); clip-path: inset(80% 0 2% 0); }
}
@keyframes kurisu-vibrate {
  0% { transform: translateY(0); }
  35% { transform: translateY(-1.5px); }
  70% { transform: translateY(1px); }
  100% { transform: translateY(0); }
}
.kurisu-drag {
  -webkit-app-region: drag;
}
.kurisu-drag :is(button, input, textarea, select, a, label, [role="button"], [role="radio"], [role="tab"], [role="img"]) {
  -webkit-app-region: no-drag;
}
.kurisu-glitch {
  animation: kurisu-glitch 4.2s steps(1, end) infinite;
}
.kurisu-glitch::after {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: repeating-linear-gradient(0deg, #19e6c81f 0 1px, transparent 1px 3px);
  mix-blend-mode: screen;
}
.kurisu-ghost {
  pointer-events: none;
  mix-blend-mode: screen;
}
.kurisu-ghost-a {
  opacity: 0.32;
  transform: translateX(1.5px);
  filter: grayscale(1) brightness(1.2) sepia(1) hue-rotate(135deg) saturate(7);
  animation: kurisu-ghost-a 4.2s steps(1, end) infinite;
}
.kurisu-ghost-b {
  opacity: 0.27;
  transform: translateX(-1.5px);
  filter: grayscale(1) brightness(1.2) sepia(1) hue-rotate(180deg) saturate(8);
  animation: kurisu-ghost-b 4.2s steps(1, end) infinite;
}
.kurisu-vibrate {
  animation: kurisu-vibrate 70ms linear 1;
}
@media (prefers-reduced-motion: reduce) {
  .kurisu-glitch, .kurisu-ghost, .kurisu-vibrate { animation: none !important; }
}`
