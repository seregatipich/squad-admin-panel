/**
 * Structural equality for decoded JSON values: primitives by `Object.is`,
 * arrays element by element, plain objects key by key. Any other object
 * (`Date`, `Map`, a class instance) is equal only to itself, so a caller
 * holding such a value never loses an update to a false "unchanged".
 *
 * Used to keep a polled resource's previous data when the server answers with
 * the same JSON, so unchanged polls do not re-render their consumers.
 */
export function isDeepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    return left.every((item, index) => isDeepEqual(item, right[index]));
  }
  if (!isPlainObject(left) || !isPlainObject(right)) return false;
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every((key) => Object.hasOwn(right, key) && isDeepEqual(left[key], right[key]));
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Returns `next` with every part that equals the matching part of `previous`
 * replaced by that previous object, so a list that gained one entry keeps the
 * identity of all its other entries and memoized rows skip them.
 *
 * Arrays of records that carry a primitive `id` are matched by `id`, not by
 * index, because new entries are usually prepended and shift every index.
 * When nothing differs the result is `previous` itself.
 *
 * @param previous The value on screen.
 * @param next The freshly decoded value; it is not mutated.
 */
export function shareEqualParts<T>(previous: unknown, next: T): T {
  if (previous === next) return next;
  if (Array.isArray(previous) && Array.isArray(next)) {
    // Array.isArray narrows `unknown` to `any[]`; keep the elements `unknown`.
    const previousItems: readonly unknown[] = previous;
    const nextItems: readonly unknown[] = next;
    const previousById = indexById(previousItems);
    let identical = previousItems.length === nextItems.length;
    const shared = nextItems.map((item, index) => {
      const id = idOf(item);
      const counterpart = id === undefined ? previousItems[index] : previousById?.get(id);
      const result = shareEqualParts(counterpart, item);
      if (result !== previousItems[index]) identical = false;
      return result;
    });
    return (identical ? previousItems : shared) as T;
  }
  if (isRecordValue(previous) && isRecordValue(next)) {
    const keys = Object.keys(next);
    let identical = keys.length === Object.keys(previous).length;
    const shared: Record<string, unknown> = {};
    for (const key of keys) {
      const result = shareEqualParts(previous[key], next[key]);
      shared[key] = result;
      if (result !== previous[key] || !Object.hasOwn(previous, key)) identical = false;
    }
    return (identical ? previous : shared) as T;
  }
  return next;
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' && value !== null && !Array.isArray(value) && isPlainObject(value)
  );
}

function idOf(item: unknown): string | number | undefined {
  if (!isRecordValue(item)) return undefined;
  const id = item.id;
  return typeof id === 'string' || typeof id === 'number' ? id : undefined;
}

function indexById(items: readonly unknown[]): Map<string | number, unknown> | undefined {
  const byId = new Map<string | number, unknown>();
  for (const item of items) {
    const id = idOf(item);
    if (id !== undefined) byId.set(id, item);
  }
  return byId.size > 0 ? byId : undefined;
}
