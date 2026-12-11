import { validasi } from "../domain/errors.js";
import type { EventLedger } from "../domain/types.js";
import type { Ledger } from "./ledger.js";

type EventRow = Omit<EventLedger, "data"> & { data: string };

export class Events {
  constructor(private readonly l: Ledger) {}

  /**
   * Event setelah `since`: bilangan = ID event (kursor, disarankan), atau waktu ISO 8601.
   * Urut naik menurut ID, dibatasi `limit` (maks 1000).
   */
  list(filter: { since?: string; limit?: number } = {}): EventLedger[] {
    const limit = Math.min(Math.max(filter.limit ?? 500, 1), 1000);
    let rows: EventRow[];
    const since = filter.since?.trim();
    if (!since) {
      rows = this.l.core.db
        .prepare("SELECT * FROM event ORDER BY id LIMIT ?")
        .all(limit) as EventRow[];
    } else if (/^\d+$/.test(since)) {
      rows = this.l.core.db
        .prepare("SELECT * FROM event WHERE id > ? ORDER BY id LIMIT ?")
        .all(Number(since), limit) as EventRow[];
    } else if (!Number.isNaN(Date.parse(since))) {
      rows = this.l.core.db
        .prepare("SELECT * FROM event WHERE waktu > ? ORDER BY id LIMIT ?")
        .all(new Date(since).toISOString(), limit) as EventRow[];
    } else {
      throw validasi("since harus ID event (bilangan) atau waktu ISO 8601");
    }
    return rows.map((r) => ({ ...r, data: JSON.parse(r.data) }));
  }
}
