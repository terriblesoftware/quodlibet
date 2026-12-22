import { useKeyScope } from "../keymap/scope";

/** An inline yes/no prompt. While shown, it captures y/Enter and n/Esc. */
export function ConfirmBar(props: {
  message: string;
  /** What confirming does ("Delete" by default). */
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useKeyScope("confirm", (command) => {
    if (command === "confirm") props.onConfirm();
    else if (command === "cancel") props.onCancel();
  });
  return (
    <div class="confirm-bar" role="alertdialog" aria-label={props.message}>
      <span>{props.message}</span>
      <button type="button" class="danger" onClick={() => props.onConfirm()}>
        {props.confirmLabel ?? "Delete"} <kbd>y</kbd>
      </button>
      <button type="button" onClick={() => props.onCancel()}>
        Cancel <kbd>n</kbd>
      </button>
    </div>
  );
}
