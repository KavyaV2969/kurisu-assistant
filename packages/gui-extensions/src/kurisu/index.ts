import { Schema } from "effect"
import { Extension, Store } from "../sdk"
import { Kurisu } from "./contract"
import en from "./i18n/en"

export default Extension.define({
  id: "kurisu",
  provides: { kurisu: Kurisu },
  stores: {
    // Operating mode chosen by the user. Runs keep the configuration they were created with.
    mode: Store.main(Schema.Literals(["chat", "agent"]), "chat"),
  },
  i18n: { en },
})
