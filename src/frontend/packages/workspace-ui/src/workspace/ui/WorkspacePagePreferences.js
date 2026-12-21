import { snapPlaybackRate } from "./workspacePlaybackPreferences";

export const PLAYER_PLAYBACK_RATE_KEY = "video-include.player-playback-rate";
export const LAYOUT_PERSIST_DEBOUNCE_MS = 250;

export function readPreferenceValue(storage, key) {
  const target = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  try {
    return target?.getItem?.(key) ?? null;
  } catch {
    return null;
  }
}

export function writePreferenceValue(storage, key, value) {
  const target = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  try {
    target?.setItem?.(key, String(value));
  } catch {
    // Ignore storage quota or restricted-mode errors.
  }
}

export function loadSavedPlaybackRate(storage) {
  const raw = Number(readPreferenceValue(storage, PLAYER_PLAYBACK_RATE_KEY));
  if (Number.isFinite(raw) && raw >= 0.25 && raw <= 4) {
    return snapPlaybackRate(raw);
  }
  return 1;
}
