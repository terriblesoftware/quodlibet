// Vim-style key sequence resolution as a pure state machine.
//
//   idle --digit--> counting --digit--> counting
//   idle|counting --key--> (exact match) fire command with count, back to idle
//                  --key--> (proper prefix) pending
//   pending --key--> (exact match) fire | (prefix) pending | (no match) retry key from idle
//   any --Escape (unbound)--> idle
//
// Bindings within a context must be prefix-free (checked in tests), so an exact match never
// has to wait for a timeout to disambiguate. Pending sequences do time out in the caller.
import type { Binding, Command } from "./bindings";
import type { Key } from "./keys";

export type SeqState = { readonly count: number | null; readonly pending: readonly Key[] };

export const IDLE: SeqState = { count: null, pending: [] };

export type Step = {
  readonly state: SeqState;
  readonly fire: { readonly command: Command; readonly count: number } | null;
  /** Whether the key was used (so the browser default should be prevented). */
  readonly consumed: boolean;
};

const MAX_COUNT = 9999;

function matches(bindings: readonly Binding[], seq: readonly Key[]) {
  let exact: Binding | null = null;
  let prefix = false;
  for (const b of bindings) {
    if (b.keys.length < seq.length) continue;
    if (!seq.every((k, i) => b.keys[i] === k)) continue;
    if (b.keys.length === seq.length) exact = b;
    else prefix = true;
  }
  return { exact, prefix };
}

export function step(state: SeqState, key: Key, bindings: readonly Binding[]): Step {
  // Counts: 1-9 start one, 0 only continues one (so "0" stays bindable).
  if (state.pending.length === 0 && /^[0-9]$/.test(key) && (key !== "0" || state.count !== null)) {
    const count = Math.min((state.count ?? 0) * 10 + Number(key), MAX_COUNT);
    return { state: { count, pending: [] }, fire: null, consumed: true };
  }

  const seq = [...state.pending, key];
  const { exact, prefix } = matches(bindings, seq);
  if (exact) {
    return {
      state: IDLE,
      fire: { command: exact.command, count: state.count ?? 1 },
      consumed: true,
    };
  }
  if (prefix) {
    return { state: { count: state.count, pending: seq }, fire: null, consumed: true };
  }
  if (key === "Escape" && (state.pending.length > 0 || state.count !== null)) {
    return { state: IDLE, fire: null, consumed: true };
  }
  // A dead end mid-sequence: drop the sequence and try the key on its own.
  if (state.pending.length > 0) {
    return step({ count: null, pending: [] }, key, bindings);
  }
  return { state: IDLE, fire: null, consumed: false };
}
