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
 * Migrasi 4 (task `dibatalkan`) membangun ulang tabel task pada ledger berisi data skema 3 (produksi
 * saat ini: MC-D, skema 3): induk/anak, warisan dicabut, dependensi, pending, approval, antrean berisi
 * pr/head_sha, event. Baris, rowid, FK, indeks, dan trigger lama wajib bertahan.
 */
const FIXTURE_V3 = `
UPDATE seq SET n = 7 WHERE prefix = 'T';
UPDATE seq SET n = 8 WHERE prefix = 'APR';
INSERT INTO task (id, project, judul, repo, status, alasan_blocked, dibuat, diperbarui, induk, warisan_dicabut) VALUES
  ('T-5', 'PRJ-1', 'Induk', 'a/lama', 'kontrak', '[]', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', NULL, 0),
  ('T-6', 'PRJ-1', 'Anak mewarisi', 'a/lama', 'kontrak', '[]', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'T-5', 0),
  ('T-7', 'PRJ-1', 'Anak dicabut', 'a/lama', 'kontrak', '[]', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'T-5', 1);
INSERT INTO task_dep (task, depends_on) VALUES ('T-3', 'T-1');
INSERT INTO approval (id, project, task, jenis, kartu, status, keputusan, dibuat, diputuskan, diputuskan_oleh, anak, dibuat_peran) VALUES
  ('APR-7', 'PRJ-1', 'T-5', 'spec', '"s"', 'decided', 'setuju', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'owner:x', NULL, 'system'),
  ('APR-8', 'PRJ-1', 'T-5', 'kontrak', '"k"', 'decided', 'setuju', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'owner:x',
   '[{"task":"T-6","judul":"Anak mewarisi","cakupan":{}},{"task":"T-7","judul":"Anak dicabut","cakupan":{}}]', 'system');
UPDATE queue SET pr = 12, head_sha = '${"a".repeat(40)}' WHERE task = 'T-1';
`;

const semua = (db: Database.Database, tabel: string) =>
  db.prepare(`SELECT rowid AS rowid_, * FROM ${tabel} ORDER BY rowid`).all() as Record<
    string,
    unknown
  >[];
const skema = (db: Database.Database, jenis: string, tabel: string) =>
  (
    db
      .prepare("SELECT name FROM sqlite_schema WHERE type = ? AND tbl_name = ? ORDER BY name")
      .all(jenis, tabel) as { name: string }[]
  ).map((r) => r.name);

function dbV3(): Database.Database {
  const d = new Database(":memory:");
  d.pragma("foreign_keys = ON");
  migrate(d, migrations.slice(0, 1));
  d.exec(FIXTURE_V1);
  migrate(d, migrations.slice(0, 3));
  d.exec(FIXTURE_V3);
  expect(versiSkema(d)).toBe(3);
  return d;
}

const TABEL = [
  "project",
  "task_dep",
  "approval",
  "pending",
  "queue",
  "event",
  "seq",
  "idempotency",
];

describe("migrasi 4 (task dibatalkan) pada data skema 3", () => {
  test("baris task identik (+alasan_dibatalkan NULL, rowid sama), tabel lain identik, idempoten", () => {
    const d = dbV3();
    // rowid sengaja tidak berurutan dengan id (task disisipkan lewat INSERT eksplisit).
    d.prepare("UPDATE task SET judul = judul WHERE id = 'T-1'").run();
    const sebelum = Object.fromEntries(["task", ...TABEL].map((t) => [t, semua(d, t)]));
    expect(migrate(d)).toEqual([4]);
    expect(migrate(d)).toEqual([]);
    expect(versiSkema(d)).toBe(4);
    expect(semua(d, "task")).toEqual(
      (sebelum.task as object[]).map((t) => ({ ...t, alasan_dibatalkan: null })),
    );
    for (const t of TABEL) expect(semua(d, t)).toEqual(sebelum[t]);
    expect(d.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(d.pragma("foreign_key_check")).toEqual([]);
    expect(d.pragma("integrity_check")).toEqual([{ integrity_check: "ok" }]);
    expect(skema(d, "table", "task_baru")).toEqual([]);
    expect(skema(d, "index", "task")).toEqual(
      expect.arrayContaining(["task_induk", "task_project"]),
    );
    expect(skema(d, "trigger", "task")).toEqual([
      "task_dibatalkan_akhir",
      "task_induk_tetap",
      "task_merged_tidak_dibatalkan",
      "task_warisan_dicabut_permanen",
    ]);
  });

  test("FK tabel lain menunjuk tabel task baru dan tetap ditegakkan", () => {
    const d = dbV3();
    migrate(d);
    for (const tabel of ["task_dep", "approval", "pending", "queue"]) {
      const fk = d.pragma(`foreign_key_list(${tabel})`) as { table: string; from: string }[];
      expect(fk.filter((f) => f.table === "task").length).toBeGreaterThan(0);
    }
    expect(() =>
      d.prepare("INSERT INTO task_dep (task, depends_on) VALUES ('T-3', 'T-99')").run(),
    ).toThrow(/FOREIGN KEY/);
    expect(() =>
      d
        .prepare(
          "INSERT INTO task (id, project, judul, repo, status, dibuat, diperbarui, induk) VALUES ('T-50', 'PRJ-1', 'x', 'a/lama', 'spec', 'w', 'w', 'T-99')",
        )
        .run(),
    ).toThrow(/FOREIGN KEY/);
    // Trigger lama tetap.
    expect(() => d.prepare("UPDATE task SET induk = NULL WHERE id = 'T-6'").run()).toThrow(
      /induk tidak bisa diubah/,
    );
    expect(() => d.prepare("UPDATE task SET warisan_dicabut = 0 WHERE id = 'T-7'").run()).toThrow(
      /permanen/,
    );
  });

  test("sesudah migrasi: perilaku lama sama, pembatalan bekerja pada data lama", () => {
    const d = dbV3();
    migrate(d);
    const l = new Ledger(d);
    const sebelum = l.tasks.list();
    for (const t of sebelum) l.tasks.rekonsiliasi(SYSTEM, t.id);
    expect(l.tasks.list()).toEqual(sebelum);
    expect(l.tasks.faktaGerbang("T-6").setuju).toEqual({ spec: true, kontrak: true });
    // T-2 blocked (APR-4 waiting) → dibatalkan; APR-4 ikut dibatalkan.
    expect(l.tasks.batalkan(OWNER, "T-2", { alasan: "duplikat" }).status).toBe("dibatalkan");
    expect(l.approvals.get("APR-4").status).toBe("dibatalkan");
    // T-1 punya dependen aktif T-3 dan item antrean ready.
    expect(() => l.tasks.batalkan(OWNER, "T-1", { alasan: "x" })).toThrow(/dependensi/);
    l.tasks.batalkan(OWNER, "T-3", { alasan: "x" });
    l.tasks.batalkan(OWNER, "T-1", { alasan: "x" });
    expect(l.queue.get("T-1")).toMatchObject({ status: "halted", pr: 12 });
    // Induk T-5 dengan anak aktif ditolak.
    expect(() => l.tasks.batalkan(OWNER, "T-5", { alasan: "x" })).toThrow(/anak aktif/);
    expect(() => l.tasks.batalkan(OWNER, "T-4", { alasan: "x" })).toThrow(/merged/);
    expect(l.tasks.create(AGENT, { project: "PRJ-1", judul: "baru" }).id).toBe("T-8");
  });

  test("pelanggaran FK yang sudah ada → migrasi gagal, rollback utuh, foreign_keys kembali ON", () => {
    const d = dbV3();
    d.pragma("foreign_keys = OFF");
    d.prepare("INSERT INTO task_dep (task, depends_on) VALUES ('T-3', 'T-404')").run();
    d.pragma("foreign_keys = ON");
    const sebelum = semua(d, "task");
    expect(() => migrate(d)).toThrow(/foreign_key_check/);
    expect(versiSkema(d)).toBe(3);
    expect(semua(d, "task")).toEqual(sebelum);
    expect(skema(d, "table", "task_baru")).toEqual([]);
    expect(d.pragma("foreign_keys", { simple: true })).toBe(1);
  });

  test("migrasi bangunUlang di dalam transaksi ditolak", () => {
    const d = dbV3();
    expect(() => d.transaction(() => migrate(d))()).toThrow(/di dalam transaksi/);
    expect(versiSkema(d)).toBe(3);
  });

  test("berkas WAL nyata skema 3: openDb memigrasi ke 4, data utuh", () => {
    const dir = mkdtempSync(join(tmpdir(), "cairn-batal-"));
    const path = join(dir, "cairn.db");
    const lama = new Database(path);
    lama.pragma("journal_mode = WAL");
    lama.pragma("foreign_keys = ON");
    migrate(lama, migrations.slice(0, 1));
    lama.exec(FIXTURE_V1);
    migrate(lama, migrations.slice(0, 3));
    lama.exec(FIXTURE_V3);
    const sebelum = semua(lama, "task");
    lama.close();
    const d = openDb(path);
    expect(versiSkema(d)).toBe(4);
    expect(semua(d, "task")).toEqual(sebelum.map((t) => ({ ...t, alasan_dibatalkan: null })));
    expect(d.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(d.pragma("integrity_check")).toEqual([{ integrity_check: "ok" }]);
    d.close();
  });
});
