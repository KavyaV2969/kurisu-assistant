import { Schema } from "effect"
import { Extension, Store } from "../sdk"
import { Pending } from "./agent"
import { CompanionPrefs, companionDefaults, KurisuCompanion } from "./companion/contract"
import {
  CharacterProviderConfig,
  CharacterSettings,
  defaultCharacterSettings,
  Kurisu,
  PendingCharacterSend,
} from "./contract"
import en from "./i18n/en"
import { defaults, Prefs } from "./presentation"

export default Extension.define({
  id: "kurisu",
  provides: { kurisu: Kurisu, companion: KurisuCompanion },
  stores: {
    // Raw versioned envelope: a newer or damaged record is preserved instead of reset.
    agentPreferences: Store.main(Schema.Unknown, null),
    // Operating mode chosen by the user. Runs keep the configuration they were created with.
    mode: Store.main(Schema.Literals(["chat", "agent"]), "chat"),
    // Run/session associations as a versioned JSON envelope, decoded by execution/execution.ts. Raw JSON here keeps a
    // record this build cannot read instead of letting the store's decode fallback turn it into an empty list.
    executionReferences: Store.main(Schema.Unknown, null),
    // Selected character provider/model and pack configuration, independent of execution configuration. The pack ref
    // lives here so one revision invalidates both model and persona; `selectCharacterPack` increments it.
    characterConfig: Store.main(CharacterProviderConfig, {
      providerID: "",
      modelID: "",
      pack: { id: "kurisu", version: "0.1.0" },
      revision: 0,
    }),
    // Versioned conversation envelope, decoded and migrated by character/store.ts. Raw JSON preserves unreadable data
    // instead of letting the store's initial-value fallback silently discard it.
    characterConversations: Store.main(Schema.Unknown, null),
    // Versioned user-memory envelope (preferences, reported facts, pinned reports), decoded by character/memory.ts.
    // Raw JSON preserves an unreadable envelope instead of replacing it with an empty list.
    characterMemory: Store.main(Schema.Unknown, null),
    // Narration switches and the hourly character request limit. Optional character work only; execution ignores it.
    characterSettings: Store.main(CharacterSettings, defaultCharacterSettings),
    // How dialogue is presented. Window-side only: presentation never changes what is generated or executed.
    presentation: Store.global(Prefs, defaults),
    // The submission whose reply was lost, kept across views and reloads so a retry repeats the same action.
    pending: Store.global(Schema.Struct({ submission: Schema.NullOr(Pending) }), { submission: null }),
    // A character chat whose admission reply was lost, kept separately from Agent's pending submission. Main owns the
    // authoritative record below (`characterPendingSend`); this window value is a legacy home kept readable.
    characterPending: Store.global(Schema.Struct({ send: Schema.NullOr(PendingCharacterSend) }), { send: null }),
    // The one durable, main-owned chat admission awaiting a definitive outcome. Main storage writes reach the database
    // before they return, so a lost IPC reply or a renderer reload recovers this exact key instead of replacing it.
    characterPendingSend: Store.main(Schema.Struct({ send: Schema.NullOr(PendingCharacterSend) }), { send: null }),
    // The taskbar companion's on/off and do-not-disturb choices; main owns them (companion/owner.ts).
    companion: Store.main(CompanionPrefs, companionDefaults),
  },
  i18n: { en },
})
