// The session is a small state machine derived from the `me` query:
//   loading -> signedOut | signedIn(me)
// When the session ends while signed in (any 401), the app stays as it is, unsaved edits
// included, under a sign-in form (`expired`).
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/solid-query";
import { createContext, createMemo, createSignal, onCleanup, useContext } from "solid-js";
import { ApiError, http, onUnauthenticated } from "./api/client";
import { keys } from "./api/queries";
import type { Me, VaultInfo } from "./api/types";

/** The signed-in user and their vault, available everywhere inside the session. */
export const MeContext = createContext<{ me: Me; vault: VaultInfo }>();

export function useMe() {
  const v = useContext(MeContext);
  if (!v) throw new Error("useMe() outside of a session");
  return v;
}

/** Whether the session ended under a signed-in user. */
const [expired, setExpired] = createSignal(false);

export { expired };

export type Session =
  | { status: "loading" }
  | { status: "signedOut" }
  | { status: "signedIn"; me: Me; vault: VaultInfo }
  | { status: "error"; message: string };

export function useSession(): () => Session {
  const qc = useQueryClient();
  const me = useQuery(() => ({
    queryKey: keys.me,
    queryFn: async (): Promise<Me | null> => {
      try {
        return await http.get("/api/v1/me", {});
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  }));

  onCleanup(
    onUnauthenticated(() => {
      if (qc.getQueryData(keys.me)) setExpired(true);
    }),
  );

  return createMemo((): Session => {
    if (me.isPending) return { status: "loading" };
    if (me.isError) return { status: "error", message: me.error.message };
    const data = me.data;
    if (!data) return { status: "signedOut" };
    // The server guarantees at least one vault; one vault per user is all the UI shows for now.
    const vault = data.vaults[0];
    if (!vault) return { status: "error", message: "this account has no vault" };
    return { status: "signedIn", me: data, vault };
  });
}

/**
 * Forgets everything but the session itself. (`queryClient.clear()` would also drop the `me`
 * query that the session gate is observing, so the gate would never see the new value.)
 */
function dropVaultData(qc: QueryClient) {
  qc.removeQueries({ predicate: (q) => q.queryKey[0] !== keys.me[0] });
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation(() => ({
    mutationFn: (creds: { username: string; password: string }) =>
      http.post("/api/v1/auth/login", { body: creds }),
    meta: { showsOwnErrors: true },
    onSuccess: (me: Me) => {
      if (expired()) {
        const before = qc.getQueryData<Me>(keys.me);
        // Someone else signed in: nothing on the page is theirs.
        if (before?.user.id !== me.user.id) return window.location.assign("/");
        setExpired(false);
        void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== keys.me[0] });
        return;
      }
      dropVaultData(qc);
      qc.setQueryData(keys.me, me);
    },
  }));
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation(() => ({
    mutationFn: () => http.post("/api/v1/auth/logout", {}),
    onSuccess: () => {
      qc.setQueryData(keys.me, null);
      dropVaultData(qc);
    },
  }));
}
