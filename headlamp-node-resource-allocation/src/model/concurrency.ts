/**
 * Runs `fn` over `items` with at most `limit` calls in flight and keeps the input order. Used for
 * per-node kubelet requests: 300 nodes must not open 300 proxy connections at once.
 */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    const i = next++;
    if (i >= items.length) return;
    results[i] = await fn(items[i]);
    return worker();
  };
  const workers = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results;
}
