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
  --text-mix-blend-mode: plus-lighter !important;
  --font-family-sans: ${typewriter} !important;
  --font-family-mono: ${typewriter} !important;
  ${tokens}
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

// Frameless KURISU windows move by their headers; controls inside stay clickable. A brief teal channel split now and
// then, and a short vertical shake per visual-novel blip; both stop under reduced motion and the glitch is mostly still.
const effects = `@keyframes kurisu-glitch {
  0%, 91%, 100% { transform: none; filter: drop-shadow(0 0 0 transparent); clip-path: none; }
  92% { transform: translateX(-1px); filter: drop-shadow(2px 0 0 #19e6c8cc) drop-shadow(-1px 0 0 #3dff8a99); }
  93% { transform: translateX(1px); clip-path: inset(18% 0 52% 0); filter: drop-shadow(-2px 0 0 #19e6c8cc); }
  94% { transform: translateX(0); clip-path: inset(62% 0 8% 0); filter: drop-shadow(2px 0 0 #19e6c8aa); }
  95% { transform: none; clip-path: none; filter: drop-shadow(1px 0 0 #19e6c866); }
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
  animation: kurisu-glitch 4.7s steps(1, end) infinite;
}
.kurisu-vibrate {
  animation: kurisu-vibrate 70ms linear 1;
}
@media (prefers-reduced-motion: reduce) {
  .kurisu-glitch, .kurisu-vibrate { animation: none !important; }
}`
