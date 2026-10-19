import { Schema } from "effect"
import { Extension, Store } from "../sdk"
import { Kurisu } from "./contract"
import en from "./i18n/en"
import { Pending } from "./agent"
import { defaults, Prefs } from "./presentation"

export default Extension.define({
  id: "kurisu",
  provides: { kurisu: Kurisu },
  stores: {
    // Operating mode chosen by the user. Runs keep the configuration they were created with.
    mode: Store.main(Schema.Literals(["chat", "agent"]), "chat"),
    // Run/session associations as a versioned JSON envelope, decoded by execution/execution.ts. Raw JSON here keeps a
    // record this build cannot read instead of letting the store's decode fallback turn it into an empty list.
    executionReferences: Store.main(Schema.Unknown, null),
    // How dialogue is presented. Window-side only: presentation never changes what is generated or executed.
    presentation: Store.global(Prefs, defaults),
    // The submission whose reply was lost, kept across views and reloads so a retry repeats the same action.
    pending: Store.global(Schema.Struct({ submission: Schema.NullOr(Pending) }), { submission: null }),
  },
  i18n: { en },
})
