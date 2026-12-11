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
 * Migrasi 3 (MC2) pada ledger berisi data: dari skema v1 (Cairn produksi versi sebelum MC1) dan
 * dari skema v2 berisi data MC1 (induk, snapshot, warisan dicabut).
 */
const FIXTURE_V2 = `
UPDATE seq SET n = 7 WHERE prefix = 'T';
UPDATE seq SET n = 8 WHERE prefix = 'APR';
INSERT INTO task (id, project, judul, repo, status, alasan_blocked, dibuat, diperbarui, induk, warisan_dicabut) VALUES
  ('T-5', 'PRJ-1', 'Induk', 'a/lama', 'kontrak', '[]', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', NULL, 0),
  ('T-6', 'PRJ-1', 'Anak mewarisi', 'a/lama', 'kontrak', '[]', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'T-5', 0),
  ('T-7', 'PRJ-1', 'Anak dicabut', 'a/lama', 'kontrak', '[]', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'T-5', 1);
INSERT INTO approval (id, project, task, jenis, kartu, status, keputusan, dibuat, diputuskan, diputuskan_oleh, anak) VALUES
  ('APR-7', 'PRJ-1', 'T-5', 'spec', '"s"', 'decided', 'setuju', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'owner:x', NULL),
  ('APR-8', 'PRJ-1', 'T-5', 'kontrak', '"k"', 'decided', 'setuju', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'owner:x',
   '[{"task":"T-6","judul":"Anak mewarisi","cakupan":{}},{"task":"T-7","judul":"Anak dicabut","cakupan":{}}]');
`;

const semua = (db: Database.Database, tabel: string) =>
  db.prepare(`SELECT * FROM ${tabel} ORDER BY rowid`).all() as Record<string, unknown>[];

function db(sampai: 1 | 2): Database.Database {
  const d = new Database(":memory:");
  d.pragma("foreign_keys = ON");
  migrate(d, migrations.slice(0, 1));
  d.exec(FIXTURE_V1);
  if (sampai === 2) {
    migrate(d, migrations.slice(0, 2));
    d.exec(FIXTURE_V2);
  }
  expect(versiSkema(d)).toBe(sampai);
  return d;
}

describe("migrasi 3 (MC2) pada data lama", () => {
  test.each([1, 2] as const)(
    "dari v%i: aditif, idempoten, kolom lama identik, kolom baru NULL",
    (v) => {
      const d = db(v);
      const sebelum = Object.fromEntries(
        ["task", "approval", "pending", "queue", "event", "seq"].map((t) => [t, semua(d, t)]),
      );
      // Hanya sampai migrasi 3 (migrasi 4 diuji di migrasi-batal.test.ts).
      const sampai3 = migrations.slice(0, 3);
      expect(migrate(d, sampai3)).toEqual(v === 1 ? [2, 3] : [3]);
      expect(migrate(d, sampai3)).toEqual([]);
      expect(versiSkema(d)).toBe(3);
      expect(semua(d, "approval")).toEqual(
        (sebelum.approval as object[]).map((a) => ({
          ...(v === 1 ? { anak: null } : {}),
          ...a,
          dibuat_peran: null,
        })),
      );
      expect(semua(d, "queue")).toEqual(
        (sebelum.queue as object[]).map((q) => ({
          ...q,
          pr: null,
          head_sha: null,
          merge_sha: null,
        })),
      );
      if (v === 2) expect(semua(d, "task")).toEqual(sebelum.task);
      for (const t of ["pending", "event", "seq"]) expect(semua(d, t)).toEqual(sebelum[t]);
      expect(d.pragma("foreign_key_check")).toEqual([]);
      expect(d.pragma("integrity_check")).toEqual([{ integrity_check: "ok" }]);
    },
  );

  test("dari v2: warisan MC1 tetap berlaku; approval/antrean lama tampil null; alur baru jalan", () => {
    const d = db(2);
    migrate(d);
    const l = new Ledger(d);
    expect(l.tasks.faktaGerbang("T-6").setuju).toEqual({ spec: true, kontrak: true });
    expect(l.tasks.faktaGerbang("T-7").setuju).toEqual({ spec: false, kontrak: false });
    expect(l.approvals.get("APR-8").anak).toHaveLength(2);
    expect(l.approvals.list().every((a) => a.dibuat_peran === null)).toBe(true);
    expect(l.queue.get("T-1")).toMatchObject({ status: "ready", pr: null, head_sha: null });
    // Rekonsiliasi semua task tidak mengubah apa pun.
    const sebelum = l.tasks.list();
    for (const t of sebelum) l.tasks.rekonsiliasi(SYSTEM, t.id);
    expect(l.tasks.list()).toEqual(sebelum);
    // Item lama tanpa pr/head_sha bisa menerima keduanya lewat transisi, lalu merged + merge_sha.
    const k = l.locks.acquire(SYSTEM, { repo: "a/lama", holder: "antrean" }).token;
    l.queue.transisi(SYSTEM, "T-1", { status: "ci", token: k, pr: 1, head_sha: "1".repeat(40) });
    l.queue.transisi(SYSTEM, "T-1", { status: "merged", token: k, merge_sha: "2".repeat(40) });
    expect(l.queue.get("T-1")).toMatchObject({ pr: 1, merge_sha: "2".repeat(40) });
    expect(
      l.approvals.create(AGENT, { task: "T-3", jenis: "sensitif", kartu: "x" }).dibuat_peran,
    ).toBe("agent");
    l.approvals.decide(OWNER, "APR-4", { keputusan: "setuju" });
    expect(l.tasks.get("T-2").status).toBe("kontrak");
  });

  test("berkas WAL nyata dari v1: openDb memigrasi sampai versi terbaru", () => {
    const dir = mkdtempSync(join(tmpdir(), "cairn-mc2-"));
    const path = join(dir, "cairn.db");
    const lama = new Database(path);
    lama.pragma("journal_mode = WAL");
    migrate(lama, migrations.slice(0, 1));
    lama.exec(FIXTURE_V1);
    lama.close();
    const d = openDb(path);
    expect(versiSkema(d)).toBe(migrations.at(-1)?.version);
    expect(d.pragma("integrity_check")).toEqual([{ integrity_check: "ok" }]);
    d.close();
  });
});
