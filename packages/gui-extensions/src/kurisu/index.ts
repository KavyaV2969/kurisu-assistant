import { Schema } from "effect"
import { Extension, Store } from "../sdk"
import { CharacterCapabilities, CharacterConversationState, CharacterProviderConfig, Kurisu } from "./contract"
import { defaultCapabilities } from "./character/capabilities"
import en from "./i18n/en"

export default Extension.define({
  id: "kurisu",
  provides: { kurisu: Kurisu },
  stores: {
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
    characterConversations: Store.main(CharacterConversationState, { conversations: [], activeConversationId: undefined }),
    characterCapabilities: Store.main(CharacterCapabilities, defaultCapabilities),
  },
  i18n: { en },
})
