import { createSignal, Show } from "solid-js";
import { errorMessage } from "../../api/client";
import { useLogin } from "../../session";

export function LoginPage(props: { message?: string }) {
  const login = useLogin();
  const [username, setUsername] = createSignal("");
  const [password, setPassword] = createSignal("");

  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    login.mutate({ username: username(), password: password() });
  };

  return (
    <main class="login">
      <form onSubmit={submit} class="login-card">
        <Show when={props.message}>{(m) => <p>{m()}</p>}</Show>
        <label>
          <span>Username</span>
          <input
            ref={(el) => queueMicrotask(() => el.focus())}
            autocomplete="username"
            value={username()}
            onInput={(e) => setUsername(e.currentTarget.value)}
          />
        </label>
        <label>
          <span>Password</span>
          <input
            type="password"
            autocomplete="current-password"
            value={password()}
            onInput={(e) => setPassword(e.currentTarget.value)}
          />
        </label>
        <Show when={login.isError}>
          <p class="error">{errorMessage(login.error)}</p>
        </Show>
        <button
          type="submit"
          class="primary"
          disabled={login.isPending || !username() || !password()}
        >
          {login.isPending ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </main>
  );
}
