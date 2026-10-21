# KURISU UI review

A hands-on pass over the KURISU wrapper on branch `kurisu-consolidation`, started at `c4442f6f26`. The app ran from
`bun run kurisu:dev` in the isolated profile `C:\Users\Lenovo\kurisu-final-20261021` and was driven over CDP. Windows
was in light mode, which matters for finding 1.

Screenshots are in the review session's scratchpad, not the repository:
`C:\Users\Lenovo\AppData\Local\Temp\claude\C--Users-Lenovo-Desktop-Kurisu\f570b3a9-32b0-43c4-a88b-a853078693cf\scratchpad\shots\`.
The table names each file relative to that folder.

Severity: **blocker** stops a task or makes text unreadable; **major** hurts a common path or hides a feature;
**minor** is polish.

## Fixed

| # | Severity | Where | Finding | Screenshot (before → after) | Fix |
|---|---|---|---|---|---|
| 1 | blocker | Session timeline, any sent message | With the system in light mode, the sent-message bubble was mint-white with teal text and almost unreadable. KURISU forces dark tokens, but the app still marks the document `light`, so the host's light-only bubble rule read the light end of KURISU's blue ramp. | `session.png`, `panel.png` → `v1-session.png` | `8d95a66210`¹ |
| 2 | major | Command bar and expanded header | The Agent settings button showed the literal text `settings-gear`: the v2 `IconButton` takes an element, not an icon name. | `bar.png`, `expanded.png` → `bar2-782.png`, `exp2.png` | `c59f054a67` |
| 3 | major | Command bar | The input got about 210px at the default width (placeholder cut to "Ask Kurisu to do som") and 0px at the 560px minimum, where "Hide (Esc)" also wrapped. Menu and Hide are now icon buttons with their labels as tooltips, the input keeps at least 160px, and the minimum width is 640. | `bar.png`, `bar-560.png` → `bar2-782.png` | `c59f054a67` |
| 4 | major | Agent settings window | "Hide (Esc)" promised Esc, but Esc did nothing in that window. | `agentsettings.png` | `c59f054a67` |
| 5 | minor | Agent settings window | The heading read "Agent settings…", the button label's ellipsis. | `agentsettings.png` | `c59f054a67` |
| 6 | major | Agent bar, every segmented control | "Continue task" was clipped ("ontinue tasl"): the host control is a fixed 232px with equal parts, too narrow for Courier. Options now grow to fit their label. | `expanded.png`, `panel.png` → `exp2.png` | `8d95a66210`¹ |
| 7 | minor | Settings → KURISU → Sound | The volume slider was the browser's default blue. Native controls now take the accent colour. | `ksettings-5.png` | `8d95a66210`¹ |
| 8 | major | Expanded companion | The conversation got about 60px: the task card took 40vh and never shrank. It now caps at 30vh, yields before the input clips, and the window opens 720px tall instead of 600. At the old size the log doubled to 120px. | `expanded.png` → `exp2.png` (second capture) | `c33ff9a5f3` |
| 9 | major | Expanded companion | Silent / VN / Voice and Mute existed only in the side panel; in the companion they were reachable only through `/presentation` or Settings. The side column now has a presentation list and Mute. | `expanded.png` → `exp2.png`, `conv.png` | `c33ff9a5f3` |
| 10 | major | Task card, report and narration links | Plain buttons (fold toggle, Show report, Generate narration, Show all activity) had only Chromium's 0.8px light-grey focus ring, invisible on near-black. They now get the theme's focus colour; components with their own ring keep it. | `tab-focus.png` | `c33ff9a5f3` |
| 11 | major | Conversation selector | Delete removed a whole conversation in one click with no undo. The first click now arms it ("Delete for good?"), the second deletes, and leaving the button disarms it. | `conv.png` → `conv-delete-armed.png` | `c33ff9a5f3` |
| 12 | minor | Conversation selector | Two untitled conversations both read "Conversation · 2 messages", and one message read "1 messages". Untitled entries now show when they were last used, with a correct plural. | `conv.png` → `conv-delete-armed.png` | `c33ff9a5f3` |
| 13 | major | Expanded companion at its minimum size | At 520×380, Hide was pushed off-screen, the conversation picker shrank to a bare chevron and Send was cut off. The minimum is now 720×520, where every control fits. | `exp-min.png` → `exp-720x520.png` | `3a0d3177ee` |
| 14 | minor | Taskbar character | The overlay badge (for example 🥱 "late night") sat on the window's top and right edges and was clipped. Its ring and grab tint were also raw hex colours, not theme tokens. | `taskbar.png` → `taskbar-after.png` | `3a0d3177ee` |
| 15 | minor | Side panel header at 900px | The mood label ("Embarrassed") ran under the presentation switch; it now truncates like the name. | `main-900.png` | `3a0d3177ee` |
| 16 | major | Taskbar character | After a while the portrait fell back to the 😐 emoji and never recovered. It asked for its image before the window had read the selected pack. | `taskbar.png` | `8d95a66210`² |
| 17 | minor | Settings → KURISU | The page subtitle described only presentation, while the page covers the character, model, keys, agent, memory and sound. | `ksettings-1.png` | `fe909252a1` |
| 18 | major | Conversation log (companion and panel) | Nothing scrolled the log, so a new reply landed below the fold and the companion looked unchanged after a send. The log now follows the newest line, typewriter reveals included, while the reader is at its bottom, and stops when they scroll up. Confirmed with a live reply. | `chat-final.png` → `chat2-final.png` | `fe909252a1` |
| 30 | blocker | Command bar output | In Conversation mode the bar showed only the first segment of the last *successful* reply on one truncated line; after a failed reply it showed nothing or a stale answer. It now shows the newest outcome, the whole reply or the failure with its reason, on up to three lines, and the bar is 150px tall. Failed-reply notices in the conversation also give the recorded reason. | `chat-final.png` | `1a466ee3bb` |
| 31 | blocker | Settings → KURISU → API key and Model | In a profile where OpenAI had never been connected, Save key was refused: main looked up the provider, which does not exist until it has a credential. The model list showed only connected providers, so the user typed "openai / GPT-6 Luna" by hand and the display name was stored as the model id; every reply then failed with `provider-unavailable`. The key row now offers the providers that take a key, sits above Model, and stores the key through the provider's integration; picking a model saves it; manual entry is gone; a configured model the service does not offer is marked. Not yet seen live: the running app's main process needs a restart. | `where.png` | `8f83db564a` |

¹ My change, committed by the parallel validation session in its own commit while both sessions worked in this
worktree. The final theme block in that commit is the one verified here.
² Found here, and fixed by the parallel session before I reached it.

## Left as they are

| # | Severity | Where | Finding | Why it is left |
|---|---|---|---|---|
| 19 | minor | Titlebar "Kurisu" pill | The pill opens to a fixed 68px on hover. "Kurisu" fits, but the waiting label ("Kurisu · 2 waiting") would be clipped. | Host component (`packages/app/src/runtime/extension/titlebar-items.tsx`), shared by every extension. Not seen live: no request was waiting. |
| 20 | minor | Every segmented control | The control's root is an extra Tab stop with the faint default ring before its options. | Host component behaviour (`@opencode/ui/segmented-control`). |
| 21 | minor | Settings → KURISU → Memory | Forget removes an entry in one click. | Entries are short, typed by the user and easy to add again; the conversation delete (11) was the costly one. |
| 22 | minor | Conversation view | With Voice selected and no voice configured, "No voice is configured, so dialogue shows as a visual novel." takes two lines on every view. The Conversation default in this profile was Voice. | A product decision about the default presentation, not a layout fault. |
| 23 | minor | Command palette | Entries mix "Open Kurisu", "Summon Kurisu (Ctrl+Alt+K)" and "Kurisu: …". "Open" and "Summon" read as the same thing. | Naming is the owner's call; both entries work. |
| 24 | minor | Peek card, taskbar state tints | "Requests waiting" uses Tailwind `amber-600`; needs-permission, error and attention tints use `amber`/`red` utilities instead of feedback tokens. | Readable on the dark theme; moving them needs feedback tokens chosen for these states. |
| 25 | minor | Conversation mode | The Agent task card still shows above the conversation. | Deliberate: the card is the current task's status wherever the user is. It now folds and caps (8). |
| 26 | minor | Main window, any automation | Playwright input across windows minimised the main window, and a clipped screenshot of a minimised window left its viewport at the clip size until a reload. | Automation artefact, not product code. |

| 27 | minor | Conversation selector | After new messages the entry still read "· 2 messages" with the old time; the summary is not refreshed on each reply. | A data-refresh question in the chat controller, not a layout fault. |
| 28 | minor | Agent mode, conversation log | In Agent mode the log keeps showing the Conversation history; the task text the user sent appears only in the task card. | The split between conversation and task is deliberate; changing it is a design decision. |
| 29 | minor | Companion during the service's cold start | For about 70 s after launch the card said "State unknown · Not connected" and a send answered "The task's configuration is not ready, so nothing was sent." Both are accurate, but nothing says to wait. | Honest states; a "starting" message needs the host's service state. |

## Live run

With the provider key in the launch environment only:

- **Agent task** from the command bar ("Check whether smoke.txt exists in the workspace. Do not create, edit or delete
  anything, and run no shell commands."): the output line went Running · Agent started working → Running · glob →
  Turn ended · Agent stopped → the report summary, within about 6 s. The expanded card showed the activity, the final
  explanation for report v1 and the report (agent summary, one `glob`, no verification). No file was changed.
  Screenshots `agent2-bar-0.png` … `agent2-bar-final.png`, `agent2-report.png`. The first send, made before the
  service was ready, was refused as in finding 29 (`agent-bar-1.png`).
- **Two short chats**: "Kurisu is replying…" and Stop response showed at once; replies arrived in about 2 s. The first
  exposed finding 18 (`chat-final.png`); the second, after the fix, was followed to the bottom (`chat2-final.png`).

## Not checked

- Ctrl+Alt+K: a global OS shortcut that CDP cannot send.
- The right-click menu and the bar's Menu: native menus that cannot be captured over CDP. The Menu button opens it; its
  items were not inspected.
- Alt+drag: synthetic drags drift because the window moves under the events.
