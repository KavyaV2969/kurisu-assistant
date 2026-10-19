import { Schema } from "effect"
import { Extension, Store } from "../sdk"
import { CharacterProviderConfig, Kurisu } from "./contract"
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
    // Selected character provider/model configuration, independent of execution configuration.
    characterConfig: Store.main(CharacterProviderConfig, { providerID: "", modelID: "", revision: 0 }),
  },
  i18n: { en },
})
