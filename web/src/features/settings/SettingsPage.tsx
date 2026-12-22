import { A, useNavigate } from "@solidjs/router";
import { useMutation } from "@tanstack/solid-query";
import { createSignal, For, Show } from "solid-js";
import { ApiError, errorMessage, http } from "../../api/client";
import { useImport } from "../../api/queries";
import type { ImportReport } from "../../api/types";
import { useKeyScope } from "../../keymap/scope";
import { useMe } from "../../session";
import { loadViewMode, saveViewMode, type ViewMode } from "../browse/view";

const MIN_PASSWORD = 8;

const signedOutText = (n: number) =>
  n === 0 ? "" : ` ${n} other ${n === 1 ? "session was" : "sessions were"} signed out.`;

export function SettingsPage() {
  const { me, vault } = useMe();
  const navigate = useNavigate();
  useKeyScope("settings", (command) => {
    if (command === "back") navigate("/");
  });

  return (
    <main class="page settings">
      <header class="idea-bar">
        <button type="button" class="link" onClick={() => navigate("/")} title="Back (h)">
          All ideas
        </button>
      </header>
      <h1>Settings</h1>

      <section>
        <h2>Account</h2>
        <dl class="facts">
          <dt>Username</dt>
          <dd>{me.user.username}</dd>
          <dt>Vault</dt>
          <dd>{vault.name}</dd>
        </dl>
      </section>

      <PasswordForm />
      <Sessions />
      <BrowserSettings />

      <section>
        <h2>Trash</h2>
        <p class="muted">Deleted ideas can be restored for 30 days.</p>
        <A href="/trash">Open the trash</A>
      </section>

      <Backup />

      <section>
        <h2>Keyboard</h2>
        <p class="muted">
          Press <kbd>?</kbd> anywhere for every shortcut. <kbd>gs</kbd> opens this page.
        </p>
      </section>
    </main>
  );
}

function PasswordForm() {
  const [current, setCurrent] = createSignal("");
  const [next, setNext] = createSignal("");
  const [repeat, setRepeat] = createSignal("");
  const [done, setDone] = createSignal<string | null>(null);
  const change = useMutation(() => ({
    meta: { showsOwnErrors: true },
    mutationFn: () =>
      http.post("/api/v1/auth/password", {
        body: { current_password: current(), new_password: next() },
      }),
    onSuccess: (res) => {
      setCurrent("");
      setNext("");
      setRepeat("");
      setDone(`Password changed.${signedOutText(res.sessions)}`);
    },
  }));

  // What stops the form from being submitted, in the order a person would fix it.
  const problem = () => {
    if (!current()) return "Enter your current password.";
    if (next().length < MIN_PASSWORD)
      return `The new password needs at least ${MIN_PASSWORD} characters.`;
    if (next() !== repeat()) return "The new passwords don't match.";
    return null;
  };
  const touched = () => next() !== "" || repeat() !== "";

  return (
    <section>
      <h2>Password</h2>
      <form
        class="settings-form"
        onSubmit={(e) => {
          e.preventDefault();
          setDone(null);
          if (!problem()) change.mutate();
        }}
      >
        {/* Lets password managers associate the form with the account. */}
        <input
          type="text"
          autocomplete="username"
          value={useMe().me.user.username}
          hidden
          readOnly
        />
        <label>
          <span>Current password</span>
          <input
            type="password"
            autocomplete="current-password"
            value={current()}
            onInput={(e) => setCurrent(e.currentTarget.value)}
          />
        </label>
        <label>
          <span>New password</span>
          <input
            type="password"
            autocomplete="new-password"
            minLength={MIN_PASSWORD}
            value={next()}
            onInput={(e) => setNext(e.currentTarget.value)}
          />
        </label>
        <label>
          <span>Repeat new password</span>
          <input
            type="password"
            autocomplete="new-password"
            value={repeat()}
            onInput={(e) => setRepeat(e.currentTarget.value)}
          />
        </label>
        <p class="muted hint">Changing it signs you out on every other device.</p>
        <Show when={touched() && problem()}>{(p) => <p class="muted">{p()}</p>}</Show>
        <Show when={change.isError}>
          <p class="error">
            {change.error instanceof ApiError && change.error.is("invalid_credentials")
              ? "That isn't your current password. Nothing was changed."
              : errorMessage(change.error)}
          </p>
        </Show>
        <Show when={done()}>{(d) => <p class="ok">{d()}</p>}</Show>
        <div>
          <button type="submit" class="primary" disabled={problem() !== null || change.isPending}>
            {change.isPending ? "Changing password" : "Change password"}
          </button>
        </div>
      </form>
    </section>
  );
}

function Sessions() {
  const [done, setDone] = createSignal<string | null>(null);
  const signOut = useMutation(() => ({
    meta: { showsOwnErrors: true },
    mutationFn: () => http.delete("/api/v1/auth/sessions", {}),
    onSuccess: (res) =>
      setDone(
        res.sessions === 0
          ? "You weren't signed in anywhere else."
          : `Signed out.${signedOutText(res.sessions)}`,
      ),
  }));
  return (
    <section>
      <h2>Devices</h2>
      <p class="muted">
        Sign out every other browser and device that is signed in to this account.
      </p>
      <Show when={signOut.isError}>
        <p class="error">{errorMessage(signOut.error)}</p>
      </Show>
      <Show when={done()}>{(d) => <p class="ok">{d()}</p>}</Show>
      <button type="button" onClick={() => signOut.mutate()} disabled={signOut.isPending}>
        Sign out everywhere else
      </button>
    </section>
  );
}

function BrowserSettings() {
  const [view, setView] = createSignal<ViewMode>(loadViewMode());
  const options: { value: ViewMode; label: string; hint: string }[] = [
    { value: "board", label: "Board", hint: "every idea in full, side by side" },
    { value: "list", label: "List", hint: "one compact row per idea" },
  ];
  return (
    <section>
      <h2>This browser</h2>
      <fieldset class="choices">
        <legend>Show ideas as</legend>
        <For each={options}>
          {(o) => (
            <label>
              <input
                type="radio"
                name="view"
                value={o.value}
                checked={view() === o.value}
                onChange={() => {
                  setView(o.value);
                  saveViewMode(o.value);
                }}
              />
              <span>
                {o.label} <span class="muted">({o.hint})</span>
              </span>
            </label>
          )}
        </For>
      </fieldset>
      <p class="muted hint">
        Remembered in this browser only. <kbd>v</kbd> switches between them on the list of ideas.
      </p>
    </section>
  );
}

const ideas = (n: number) => (n === 1 ? "1 idea" : `${n} ideas`);

function describeImport(r: ImportReport): string {
  const parts = [`Added ${ideas(r.imported)}.`];
  if (r.existing > 0) parts.push(`Left ${ideas(r.existing)} alone that you already have.`);
  if (r.in_trash > 0) parts.push(`Skipped ${ideas(r.in_trash)} that you have in the trash.`);
  if (r.missing_files > 0) {
    parts.push(
      r.missing_files === 1
        ? "1 file was missing from the ZIP, so it was left out."
        : `${r.missing_files} files were missing from the ZIP, so they were left out.`,
    );
  }
  return parts.join(" ");
}

function Backup() {
  const { vault } = useMe();
  const [progress, setProgress] = createSignal(0);
  const load = useImport((loaded, total) => setProgress(loaded / total));
  let input!: HTMLInputElement;
  return (
    <section>
      <h2>Export and import</h2>
      <p class="muted">
        The export is one ZIP with a Markdown file for each idea, its media and files. (The trash is
        not included.)
      </p>
      <a href={`/api/v1/vaults/${vault.id}/export`} download="">
        Download all ideas
      </a>
      <p class="muted">
        Importing such a ZIP adds the ideas you don't have. It never changes or replaces any.
      </p>
      <input
        ref={input}
        type="file"
        accept=".zip,application/zip"
        hidden
        onChange={() => {
          const file = input.files?.[0];
          input.value = "";
          if (!file) return;
          setProgress(0);
          load.mutate(file);
        }}
      />
      <button type="button" disabled={load.isPending} onClick={() => input.click()}>
        {!load.isPending
          ? "Import a ZIP"
          : progress() < 1
            ? `Uploading ${Math.floor(progress() * 100)}%`
            : "Importing"}
      </button>
      <Show when={load.data}>{(r) => <p role="status">{describeImport(r())}</p>}</Show>
      <Show when={load.error}>
        {(e) => <p class="error">Import failed: {errorMessage(e())}</p>}
      </Show>
    </section>
  );
}
