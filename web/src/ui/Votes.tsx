// The votes that apply to a record in a given state, as buttons. `only` names the row they stand on; without it
// they act on the selection, or on the record under the cursor.
import type { VNode } from "preact";
import type { Store } from "../core/store";
import type { RecordState } from "../core/types";
import { Act } from "./parts";

export function VoteButtons({ store, state, only, small }: { store: Store; state: RecordState; only?: string; small?: boolean }): VNode | null {
  const busy = false;
  const id = only === undefined ? "vote-" : "row-";
  const keys = (key: string): string | undefined => (small === true ? undefined : key);
  const options = only === undefined ? {} : { only };
  if (state === "inbox" || state === "parked") {
    return (
      <div class={small === true ? "row-actions" : "votes"}>
        <Act label="Promote" keys={keys("p")} kind="primary" small={small} disabled={busy} testid={id + "promote"}
          title="Make it permanent memory" onPress={() => void store.vote("promote", options)} />
        <Act label="Keep" keys={keys("h")} small={small} disabled={busy} testid={id + "keep"}
          title="Park it for some weeks; it stays provisional" onPress={() => void store.vote("keep", options)} />
        <Act label="Discard" keys={keys("d")} small={small} disabled={busy} testid={id + "discard"}
          title="Archive it with no verdict" onPress={() => void store.vote("discard", options)} />
        <Act label="Reject" keys={keys("r")} kind="danger" small={small} disabled={busy} testid={id + "reject"}
          title="Mark it wrong" onPress={() => void store.vote("reject", options)} />
        {state === "parked" ? <Act label="To inbox" keys={keys("s")} small={small} testid={id + "restore"}
          title="End the keep" onPress={() => void store.vote("restore", options)} /> : null}
      </div>
    );
  }
  if (state === "rejected" || state === "discarded") {
    return (
      <div class={small === true ? "row-actions" : "votes"}>
        <Act label="To inbox" keys={keys("s")} small={small} testid={id + "restore"} title="Take the vote back"
          onPress={() => void store.vote("restore", options)} />
      </div>
    );
  }
  if (state === "promoted") {
    return (
      <div class={small === true ? "row-actions" : "votes"}>
        <Act label="To inbox" keys={keys("s")} small={small} testid={id + "restore"}
          title="Retract the permanent record and reopen this one" onPress={() => void store.vote("restore", options)} />
        <Act label="Retract" keys={keys("r")} kind="danger" small={small} testid={id + "reject"}
          title="Retract the permanent record and mark this one wrong" onPress={() => void store.vote("reject", options)} />
      </div>
    );
  }
  return null;
}
