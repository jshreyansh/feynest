export type NotifyValue = string | number | boolean | null | undefined;

/**
 * Whether a change in an icon's `notify` value is news worth a nod: it turned
 * on, or a count went up. A count going down, or news clearing, isn't.
 */
export function isNews(before: NotifyValue, after: NotifyValue): boolean {
  if (before === after || !after) return false;
  if (typeof after === "number") return after > (typeof before === "number" ? before : 0);
  return true;
}
