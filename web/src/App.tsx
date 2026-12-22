import { A, Route, Router, useNavigate } from "@solidjs/router";
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/solid-query";
import { createSignal, Match, type ParentProps, Show, Switch } from "solid-js";
import { ApiError, errorMessage } from "./api/client";
import { VaultContext } from "./api/queries";
import { LoginPage } from "./features/auth/LoginPage";
import { BrowsePage } from "./features/browse/BrowsePage";
import { HelpOverlay } from "./features/help/HelpOverlay";
import { IdeaRoute } from "./features/idea/IdeaPage";
import { SettingsPage } from "./features/settings/SettingsPage";
import { TrashPage } from "./features/trash/TrashPage";
import { useGlobalKeys, useKeyScope } from "./keymap/scope";
import { expired, MeContext, useLogout, useSession } from "./session";
import { Toasts, toast } from "./ui/toast";

const queryClient = new QueryClient({
  // No change fails silently: unless a form shows its own errors, a message does.
  mutationCache: new MutationCache({
    onError: (e, _variables, _context, mutation) => {
      // (On a 401 the sign-in form appears.)
      if (mutation.meta?.["showsOwnErrors"] || (e instanceof ApiError && e.status === 401)) return;
      toast(`That didn't work: ${errorMessage(e)}`);
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      // Client errors won't fix themselves on retry.
      retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
    },
  },
});

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <SessionGate />
    </QueryClientProvider>
  );
}

function SessionGate() {
  const session = useSession();
  return (
    <Switch>
      <Match when={session().status === "loading"}>
        <div class="splash" />
      </Match>
      <Match when={session().status === "signedOut"}>
        <LoginPage />
      </Match>
      <Match
        when={(() => {
          const s = session();
          return s.status === "error" ? s : null;
        })()}
      >
        {(s) => <p class="error pad">Could not reach the server: {s().message}</p>}
      </Match>
      <Match
        when={(() => {
          const s = session();
          return s.status === "signedIn" ? s : null;
        })()}
        keyed
      >
        {(s) => (
          <MeContext.Provider value={{ me: s.me, vault: s.vault }}>
            <VaultContext.Provider value={s.vault.id}>
              <Router root={(p) => <Shell username={s.me.user.username}>{p.children}</Shell>}>
                <Route path="/" component={BrowsePage} />
                <Route path="/i/:id" component={IdeaRoute} />
                <Route path="/settings" component={SettingsPage} />
                <Route path="/trash" component={TrashPage} />
                <Route path="*" component={() => <p class="muted pad">Nothing here.</p>} />
              </Router>
            </VaultContext.Provider>
          </MeContext.Provider>
        )}
      </Match>
    </Switch>
  );
}

function Shell(props: ParentProps<{ username: string }>) {
  const [help, setHelp] = createSignal(false);
  const logout = useLogout();
  const navigate = useNavigate();
  useGlobalKeys((command) => {
    if (command === "help.toggle") setHelp((h) => !h);
    if (command === "settings.open") navigate("/settings");
    if (command === "trash.open") navigate("/trash");
  });
  return (
    <div class="shell">
      <nav class="topbar">
        <span class="spacer" />
        <button
          type="button"
          class="subtle keyboard-only"
          onClick={() => setHelp(true)}
          title="Keyboard shortcuts"
        >
          <kbd>?</kbd>
        </button>
        <A href="/settings" class="topbar-link" title="Settings (gs)">
          {props.username}
        </A>
        <button type="button" class="subtle" onClick={() => logout.mutate()}>
          Sign out
        </button>
      </nav>
      {props.children}
      <Show when={help()}>
        <HelpOverlay onClose={() => setHelp(false)} />
      </Show>
      <Show when={expired()}>
        <SignInAgain />
      </Show>
      <Toasts />
    </div>
  );
}

/** Over the page as it was, so that nothing typed is lost when a session ends. */
function SignInAgain() {
  useKeyScope("modal", () => {});
  return (
    <div class="modal-backdrop">
      <LoginPage message="You were signed out. Sign in to go on where you were." />
    </div>
  );
}
