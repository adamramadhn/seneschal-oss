import Database from "better-sqlite3";
import { describe, expect, test } from "vitest";
import { openDb } from "../src/db/connection.js";
import { migrate, versiSkema } from "../src/db/migrate.js";
import { migrations } from "../src/db/migrations.js";

describe("migrasi", () => {
  test("menerapkan semua migrasi dan idempoten", () => {
    const db = new Database(":memory:");
    const pertama = migrate(db);
    expect(pertama).toEqual(migrations.map((m) => m.version));
    expect(versiSkema(db)).toBe(migrations.at(-1)?.version);
    expect(migrate(db)).toEqual([]);
  });

  test("migrasi yang gagal tidak menaikkan versi", () => {
    const db = new Database(":memory:");
    expect(() =>
      migrate(db, [{ version: 1, name: "rusak", sql: "CREATE TABLE x(a); BUKAN SQL;" }]),
    ).toThrow();
    expect(versiSkema(db)).toBe(0);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='x'").get()).toBeUndefined();
  });
});

describe("tabel event append-only", () => {
  const db = openDb(":memory:");
  db.prepare(
    "INSERT INTO event (waktu, pelaku, peran, aksi, rujukan) VALUES ('2026-01-01', 'uji', 'agent', 'uji.aksi', 'PRJ-1')",
  ).run();

  test("UPDATE ditolak", () => {
    expect(() => db.prepare("UPDATE event SET aksi = 'palsu'").run()).toThrow(/append-only/);
  });

  test("DELETE ditolak", () => {
    expect(() => db.prepare("DELETE FROM event").run()).toThrow(/append-only/);
    expect(db.prepare("SELECT COUNT(*) n FROM event").get()).toEqual({ n: 1 });
  });
});

describe("batasan skema", () => {
  const db = openDb(":memory:");
  test("foreign key aktif", () => {
    expect(() =>
      db
        .prepare(
          "INSERT INTO task (id, project, judul, repo, status, dibuat, diperbarui) VALUES ('T-1','PRJ-X','j','r','spec','t','t')",
        )
        .run(),
    ).toThrow(/FOREIGN KEY/);
  });
  test("status task di luar daftar ditolak", () => {
    db.prepare("INSERT INTO project (id, nama, tujuan, dibuat) VALUES ('PRJ-1','n','t','t')").run();
    expect(() =>
      db
        .prepare(
          "INSERT INTO task (id, project, judul, repo, status, dibuat, diperbarui) VALUES ('T-1','PRJ-1','j','r','selesai','t','t')",
        )
        .run(),
    ).toThrow(/CHECK/);
  });
});
