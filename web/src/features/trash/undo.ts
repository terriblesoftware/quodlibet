import { useRestoreIdea } from "../../api/queries";
import type { IdeaId } from "../../api/types";
import { toast } from "../../ui/toast";

/** The idea deleted last in this tab, for `u` on the board and the list. */
let last: IdeaId | null = null;

export function useUndoDelete() {
  const restore = useRestoreIdea();
  const undo = () => {
    if (last === null) return;
    restore.mutate(last);
    last = null;
  };
  /** Call after an idea was moved to the trash: offers to bring it back. */
  const deleted = (id: IdeaId) => {
    last = id;
    toast("Moved to the trash", {
      label: "Undo",
      run: () => {
        last = id;
        undo();
      },
    });
  };
  return { deleted, undo };
}
