import Database from "better-sqlite3";
import { migrate } from "./migrate.js";

export type Db = Database.Database;

/** Membuka file ledger (atau ":memory:") dengan pengaturan aman, lalu menjalankan migrasi. */
export function openDb(path: string): Db {
  const db = new Database(path);
  if (path !== ":memory:") db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  db.pragma("synchronous = NORMAL");
  migrate(db);
  return db;
}
