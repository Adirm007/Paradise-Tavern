export { equalJson } from '../shared/values';

/** Best-effort text for logging arbitrary values. */
export function nativeSafe(value: unknown): string {
  try {
    if (value instanceof Error) return value.message;
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
