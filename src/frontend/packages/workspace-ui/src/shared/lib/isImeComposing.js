/**
 * True while an IME (e.g. Chinese pinyin) composition is in progress.
 *
 * React's SyntheticEvent does not expose `isComposing`; it lives on the native
 * event. Safari also fires the composition-ending keydown with keyCode 229 after
 * `compositionend`, so we check that too. Works for both React synthetic events
 * and raw DOM KeyboardEvents.
 *
 * @param {KeyboardEvent | import("react").KeyboardEvent | null | undefined} event
 * @returns {boolean}
 */
export function isImeComposing(event) {
  if (!event) return false;
  return Boolean(event.nativeEvent?.isComposing ?? event.isComposing) || event.keyCode === 229;
}
