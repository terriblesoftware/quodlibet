/** Whether an event belongs to an interactive control (inside a card, or a node view). */
export const isControl = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  target.closest("button, audio, video, canvas, input, progress, a") !== null;
