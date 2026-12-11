import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, test } from "vitest";
import { openDb } from "../src/db/connection.js";
import { migrate, versiSkema } from "../src/db/migrate.js";
import { migrations } from "../src/db/migrations.js";
import { Ledger } from "../src/service/ledger.js";
import { FIXTURE_V1 } from "./fixtures/ledger-v1.js";
import { AGENT, OWNER, SYSTEM } from "./helpers.js";

/**
 * Migrasi 2 (MC1) pada ledger lama berisi data: fixture ditulis dengan skema versi 1 saja (SQL
 * mentah, seperti data produksi), lalu dimigrasi dan dibaca dengan kode baru. Tes "aditif" memakai
 * migrasi 1–2 saja; migrasi sesudahnya diuji di berkasnya sendiri (mis. migrasi-mc2.test.ts).
 */

function dbLama(): Database.Database {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  migrate(db, migrations.slice(0, 1));
  expect(versiSkema(db)).toBe(1);
  db.exec(FIXTURE_V1);
  return db;
}

/** Bacaan lama (sebelum migrasi) untuk dibandingkan: kolom v1 saja. */
function bacaan(db: Database.Database) {
  return {
    task: db.prepare("SELECT * FROM task ORDER BY rowid").all(),
    approval: db.prepare("SELECT * FROM approval ORDER BY rowid").all(),
    pending: db.prepare("SELECT * FROM pending").all(),
    queue: db.prepare("SELECT * FROM queue").all(),
    event: db.prepare("SELECT * FROM event").all(),
  };
}

describe("migrasi 2 (MC1) pada data lama", () => {
  test("aditif dan idempoten: baris lama utuh, kolom baru berbawaan, versi naik sekali", () => {
    const db = dbLama();
    const sebelum = bacaan(db);
    const sampaiV2 = migrations.slice(0, 2);
    expect(migrate(db, sampaiV2)).toEqual([2]);
    expect(migrate(db, sampaiV2)).toEqual([]);
    expect(versiSkema(db)).toBe(2);
    const sesudah = bacaan(db);
    // Kolom v1 identik; kolom baru: induk NULL, warisan_dicabut 0, anak NULL.
    expect(sesudah.task).toEqual(
      (sebelum.task as object[]).map((t) => ({ ...t, induk: null, warisan_dicabut: 0 })),
    );
    expect(sesudah.approval).toEqual(
      (sebelum.approval as object[]).map((a) => ({ ...a, anak: null })),
    );
    expect(sesudah.pending).toEqual(sebelum.pending);
    expect(sesudah.queue).toEqual(sebelum.queue);
    expect(sesudah.event).toEqual(sebelum.event);
    expect(db.pragma("foreign_key_check")).toEqual([]);
    expect(db.pragma("integrity_check")).toEqual([{ integrity_check: "ok" }]);
  });

  test("query lama lewat Ledger tetap benar sesudah migrasi", () => {
    const db = dbLama();
    migrate(db);
    const l = new Ledger(db);
    expect(l.tasks.list().map((t) => [t.id, t.status, t.induk, t.warisan_dicabut])).toEqual([
      ["T-1", "review", null, false],
      ["T-2", "blocked", null, false],
      ["T-3", "kontrak", null, false],
      ["T-4", "merged", null, false],
    ]);
    expect(l.tasks.get("T-2").alasan_blocked).toEqual(["APR-4 (kontrak) menunggu keputusan"]);
    const apr = l.approvals.list();
    expect(apr.map((a) => [a.id, a.anak, a.digantikan_oleh])).toEqual(
      ["APR-1", "APR-2", "APR-3", "APR-4", "APR-5", "APR-6"].map((id) => [id, null, null]),
    );
    expect(l.approvals.get("APR-2").kartu).toEqual({ keputusan: "kontrak T-1" });
    expect(l.approvals.list({ status: "waiting" }).map((a) => a.id)).toEqual(["APR-4"]);
    expect(l.queue.list().map((q) => [q.task, q.status])).toEqual([["T-1", "ready"]]);
    expect(l.pending.gerbangRilis("PRJ-1").lolos).toBe(false);
    expect(l.digest.get("PRJ-1").digest).toContain("Data sebelum MC1");

    // Rekonsiliasi semua task lama tidak mengubah apa pun (perilaku task tanpa induk sama).
    const statusSebelum = l.tasks.list();
    for (const t of statusSebelum) l.tasks.rekonsiliasi(SYSTEM, t.id);
    expect(l.tasks.list()).toEqual(statusSebelum);

    // Alur lama tetap jalan: build dengan approval lama, putuskan approval lama, merged lewat antrean.
    expect(l.tasks.transisi(AGENT, "T-3", { status: "build" }).status).toBe("build");
    l.approvals.decide(OWNER, "APR-4", { keputusan: "setuju" });
    expect(l.tasks.get("T-2").status).toBe("kontrak");
    // Kontrak baru untuk task lama tanpa anak: klien lama (tanpa anak[]) tetap diterima.
    expect(l.approvals.create(AGENT, { task: "T-3", jenis: "kontrak", kartu: "x" }).anak).toEqual(
      [],
    );
  });

  test("berkas ledger nyata: openDb memigrasi otomatis; CHECK snapshot menolak data rusak", () => {
    const dir = mkdtempSync(join(tmpdir(), "cairn-mc1-"));
    const path = join(dir, "cairn.db");
    const lama = new Database(path);
    lama.pragma("journal_mode = WAL");
    migrate(lama, migrations.slice(0, 1));
    lama.exec(FIXTURE_V1);
    lama.close();
    const db = openDb(path);
    expect(versiSkema(db)).toBe(migrations.at(-1)?.version);
    const sisip = (jenis: string, anak: string) =>
      db
        .prepare(
          `INSERT INTO approval (id, project, task, jenis, kartu, status, dibuat, anak)
           VALUES ('APR-99', 'PRJ-1', 'T-3', ?, '"x"', 'waiting', 't', ?)`,
        )
        .run(jenis, anak);
    expect(() => sisip("spec", "[]")).toThrow(/CHECK/);
    expect(() => sisip("kontrak", "bukan json")).toThrow(/CHECK/);
    expect(() => sisip("kontrak", '{"task":"T-1"}')).toThrow(/CHECK/);
    expect(() => db.prepare("UPDATE task SET warisan_dicabut = 2 WHERE id = 'T-1'").run()).toThrow(
      /CHECK/,
    );
    db.close();
  });
});
