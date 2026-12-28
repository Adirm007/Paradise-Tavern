/**
 * How conditional event blocks compare values: a variable reads as text (an absent one stays absent), and ordering
 * is numeric when both sides look like numbers, alphabetical otherwise, and never true against something absent.
 */
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const numeric = (value: unknown) => NUMBER.test(String(value).trim());

export const conditionText = (value: unknown): string | null | undefined => (value === null || value === undefined ? value : typeof value === 'object' ? JSON.stringify(value) : String(value));
export const conditionValue = (value: unknown): string => String(value ?? '');

export function conditionOrder(a: unknown, op: unknown, b: unknown): boolean {
  if (a === null || a === undefined || b === null || b === undefined) return false;
  const [left, right] = numeric(a) && numeric(b) ? [Number(a), Number(b)] : [String(a), String(b)];
  return op === '>' ? left > right : op === '>=' ? left >= right : op === '<' ? left < right : left <= right;
}

/** The same functions by the names compiled conditions call them. */
export const CONDITION_TOOLS = {
  text: conditionText, val: conditionValue, order: conditionOrder,
  ok: (test: () => unknown): boolean => { try { return Boolean(test()); } catch { return false; } },
};
