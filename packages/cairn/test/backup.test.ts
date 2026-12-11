import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, test } from "vitest";
import { backupLedger } from "../src/db/backup.js";
import { migrations } from "../src/db/migrations.js";
import { Ledger } from "../src/service/ledger.js";
import { AGENT } from "./helpers.js";

function siap() {
  const dir = mkdtempSync(join(tmpdir(), "cairn-backup-"));
  const sumber = join(dir, "cairn.db");
  const l = Ledger.buka(sumber);
  const p = l.projects.create(AGENT, { nama: "Backup", tujuan: "uji", repo: "a/b" });
  l.tasks.create(AGENT, { project: p.id, judul: "T" });
  return { dir, sumber, l, project: p.id };
}

describe("cairn-backup", () => {
  test("menyalin saat ledger masih terbuka dan menulis, lalu salinan lolos integrity_check", async () => {
    const { dir, sumber, l, project } = siap();
    l.tasks.create(AGENT, { project, judul: "T2" }); // sebelum backup, masih di WAL
    const tujuan = join(dir, "salinan.db");
    const h = await backupLedger(sumber, tujuan);
    expect(h).toMatchObject({ tujuan, versiSkema: migrations.at(-1)?.version });
    const salinan = new Database(tujuan, { readonly: true });
    expect(salinan.pragma("integrity_check")).toEqual([{ integrity_check: "ok" }]);
    expect(salinan.prepare("SELECT COUNT(*) n FROM task").get()).toEqual({ n: 2 });
    expect(salinan.prepare("SELECT COUNT(*) n FROM event").get()).toEqual({ n: 3 });
    salinan.close();
    // Sumber tetap utuh dan masih bisa ditulis.
    l.tasks.create(AGENT, { project, judul: "T3" });
    l.tutup();
  });

  test("menolak menimpa tujuan yang sudah ada", async () => {
    const { dir, sumber, l } = siap();
    const tujuan = join(dir, "ada.db");
    writeFileSync(tujuan, "bukan sqlite");
    await expect(backupLedger(sumber, tujuan)).rejects.toThrow(/tidak ditimpa/);
    l.tutup();
  });

  test("sumber yang tidak ada ditolak", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cairn-backup-"));
    await expect(backupLedger(join(dir, "tidak-ada.db"), join(dir, "x.db"))).rejects.toThrow(
      /tidak ditemukan/,
    );
  });

  test("sumber yang bukan SQLite gagal dan tidak dianggap sukses", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cairn-backup-"));
    const rusak = join(dir, "rusak.db");
    writeFileSync(rusak, "ini bukan database sqlite sama sekali, hanya teks biasa. ".repeat(100));
    await expect(backupLedger(rusak, join(dir, "x.db"))).rejects.toThrow();
  });
});
