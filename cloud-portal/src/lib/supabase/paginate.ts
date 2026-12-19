export const SUPABASE_PAGE_SIZE = 1000;

export interface PaginatedQueryResult<T> {
  data: T[];
  error: { message: string } | null;
}

/**
 * Fetches every matching row from a Supabase PostgREST query using deterministic `.range()` pages,
 * preventing silent truncation at PostgREST's default 1,000-row response limit.
 */
export async function fetchAllRows<T>(
  buildQuery: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  pageSize: number = SUPABASE_PAGE_SIZE,
): Promise<PaginatedQueryResult<T>> {
  const allRows: T[] = [];
  let from = 0;

  while (true) {
    const to = from + pageSize - 1;
    const { data, error } = await buildQuery(from, to);
    if (error) {
      return { data: allRows, error };
    }
    const batch = data ?? [];
    allRows.push(...batch);
    if (batch.length < pageSize) {
      break;
    }
    from += pageSize;
  }

  return { data: allRows, error: null };
}
