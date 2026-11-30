/**
 * Financial totals must never be calculated from a PostgREST-capped page.
 * Query factories MUST request count:"exact"; stable ordering prevents heap
 * changes after settlement from changing which records appear in each page.
 */
const PAGE_SIZE = 500;
class LedgerChanged extends Error {}
export async function allPostpaidRows<T = any>(
  createQuery: () => any,
  orderColumn = "id",
): Promise<{ data: T[]; count: number; error: { message: string } | null }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const rows: T[] = [];
    let expected: number | null = null;
    try {
      while (true) {
        const result = await createQuery()
          .order(orderColumn, { ascending: true })
          .range(rows.length, rows.length + PAGE_SIZE - 1);
        if (result.error) throw new Error("Unable to read the complete Postpaid ledger: " + result.error.message);
        if (!Array.isArray(result.data) || !Number.isSafeInteger(result.count) || result.count < 0)
          throw new Error("The complete Postpaid ledger could not be verified. Please refresh.");
        if (expected !== null && result.count !== expected)
          throw new LedgerChanged("The Postpaid ledger changed while loading. Please refresh.");
        const count: number = result.count;
        expected = count;
        if (!result.data.length && rows.length < count)
          throw new Error("The Postpaid ledger read was incomplete. Please refresh.");
        rows.push(...result.data);
        if (rows.length > count)
          throw new Error("The Postpaid ledger count was inconsistent. Please refresh.");
        if (rows.length === count) return { data: rows, count, error: null };
        // Advance by ACTUAL rows returned, even when the server caps pages
        // below PAGE_SIZE. A short page is not evidence of end-of-ledger.
      }
    } catch (error) {
      if (!(error instanceof LedgerChanged) || attempt === 1) throw error;
    }
  }
  throw new Error("The Postpaid ledger could not be verified.");
}
