import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AMBANG_KUOTA_AWAL,
  KEJADIAN_AUDIT_KUOTA,
  NAMA_DB_STATUS,
  StatusDaemon,
  siapkanDirStatus,
  VERSI_SKEMA_STATUS,
} from "../src/index.js";
import { dirSementara, pasangBersih } from "./penjadwal-bantu.js";

pasangBersih();

const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
const kode = (k: string) => expect.objectContaining({ kode: k });

describe("StatusDaemon: ambang kuota tersimpan + audit_kuota (tambahan aditif, tanpa naik user_version)", () => {
  it("awal 60; atur → tersimpan dan diaudit (lama, baru, uid peer); nilai sama = tanpa audit", () => {
    let t = 1000;
    const s = StatusDaemon.memori(() => t++);
    expect(AMBANG_KUOTA_AWAL).toBe(60);
    expect(s.ambangKuota()).toBe(60);
    expect(s.aturAmbangKuota({ baru: 75, plafon: 80, peerUid: 4242 })).toEqual({
      lama: 60,
      baru: 75,
    });
    expect(s.ambangKuota()).toBe(75);
    expect(s.aturAmbangKuota({ baru: 75, plafon: 80, peerUid: 4242 })).toEqual({
      lama: 75,
      baru: 75,
    });
    expect(s.aturAmbangKuota({ baru: 10, plafon: 80, peerUid: null })).toEqual({
      lama: 75,
      baru: 10,
    });
    expect(s.daftarAuditKuota(10)).toEqual([
      {
        id: 2,
        waktuMs: expect.any(Number),
        kejadian: "ambang_diubah",
        lama: 75,
        baru: 10,
        utilisasi: null,
        jumlah: null,
        peerUid: null,
        sebab: null,
      },
      expect.objectContaining({
        id: 1,
        kejadian: "ambang_diubah",
        lama: 60,
        baru: 75,
        peerUid: 4242,
      }),
    ]);
  });

  it("validasi: 0, negatif, > plafon, > 100, pecahan, NaN, uid negatif → STATUS_MASUKAN_TIDAK_VALID, tanpa perubahan/audit", () => {
    const s = StatusDaemon.memori();
    for (const baru of [0, -1, 81, 101, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => s.aturAmbangKuota({ baru, plafon: 80, peerUid: 1 }), String(baru)).toThrow(
        kode("STATUS_MASUKAN_TIDAK_VALID"),
      );
    expect(() => s.aturAmbangKuota({ baru: 50, plafon: 101, peerUid: 1 })).toThrow(
      kode("STATUS_MASUKAN_TIDAK_VALID"),
    );
    expect(() => s.aturAmbangKuota({ baru: 50, plafon: 80, peerUid: -1 })).toThrow(
      kode("STATUS_MASUKAN_TIDAK_VALID"),
    );
    expect(s.ambangKuota()).toBe(60);
    expect(s.daftarAuditKuota(10)).toEqual([]);
    // batas sah
    expect(s.aturAmbangKuota({ baru: 1, plafon: 100, peerUid: 0 }).baru).toBe(1);
    expect(s.aturAmbangKuota({ baru: 100, plafon: 100, peerUid: 0 }).baru).toBe(100);
  });

  it("audit hanya-tambah: UPDATE dan DELETE ditolak pemicu (juga lewat koneksi lain)", () => {
    const d = dirSementara();
    siapkanDirStatus(d);
    const s = StatusDaemon.buka(d);
    s.catatAuditKuota({ kejadian: "masuk_ambang", utilisasi: 65.5, baru: 60 });
    s.catatAuditKuota({ kejadian: "henti_plafon", utilisasi: 81, baru: 80, jumlah: 2 });
    const db = new (sqlite().DatabaseSync)(join(d, NAMA_DB_STATUS));
    expect(() => db.exec("UPDATE audit_kuota SET jumlah = 0")).toThrow(/hanya-tambah/);
    expect(() => db.exec("DELETE FROM audit_kuota")).toThrow(/hanya-tambah/);
    db.close();
    expect(s.daftarAuditKuota(10).map((a) => a.kejadian)).toEqual(["henti_plafon", "masuk_ambang"]);
    s.tutup();
  });

  it("catatAuditKuota: hanya kejadian dikenal; angka terhingga; sebab = kode tetap tanpa spasi/rahasia", () => {
    const s = StatusDaemon.memori();
    for (const k of KEJADIAN_AUDIT_KUOTA) s.catatAuditKuota({ kejadian: k });
    expect(s.daftarAuditKuota(100)).toHaveLength(KEJADIAN_AUDIT_KUOTA.length);
    for (const salah of [
      { kejadian: "lain" },
      { kejadian: "masuk_ambang", utilisasi: Number.NaN },
      { kejadian: "masuk_ambang", jumlah: -1 },
      { kejadian: "masuk_ambang", jumlah: 1.5 },
      { kejadian: "masuk_ambang", peerUid: -3 },
      { kejadian: "masuk_ambang", sebab: "ada spasi" },
      { kejadian: "masuk_ambang", sebab: "x".repeat(65) },
      { kejadian: "masuk_ambang", sebab: "" },
    ])
      expect(() => s.catatAuditKuota(salah as never), JSON.stringify(salah)).toThrow(
        kode("STATUS_MASUKAN_TIDAK_VALID"),
      );
  });

  it("migrasi aditif: DB lama tanpa tabel kuota dibuka → tabel dibuat, user_version tetap, data lama utuh; idempoten", () => {
    const d = dirSementara();
    siapkanDirStatus(d);
    const a = StatusDaemon.buka(d);
    a.mulaiAlur("T-1", "o/r");
    a.tutup();
    const path = join(d, NAMA_DB_STATUS);
    const db = new (sqlite().DatabaseSync)(path);
    db.exec(
      "DROP TRIGGER audit_kuota_tak_diubah; DROP TRIGGER audit_kuota_tak_dihapus; DROP TABLE audit_kuota; DROP TABLE kuota_konfig;",
    );
    const tabel = () =>
      (
        db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
      ).map((r) => r.name);
    expect(tabel()).not.toContain("audit_kuota");
    db.close();
    for (let i = 0; i < 2; i++) {
      const b = StatusDaemon.buka(d);
      expect(b.ambangKuota()).toBe(i === 0 ? 60 : 70);
      expect(b.alur("T-1")).not.toBeNull();
      b.aturAmbangKuota({ baru: 70, plafon: 80, peerUid: 1 });
      b.tutup();
    }
    const cek = new (sqlite().DatabaseSync)(path);
    expect(
      (cek.prepare("PRAGMA user_version").get() as { user_version: number }).user_version,
    ).toBe(VERSI_SKEMA_STATUS);
    expect(VERSI_SKEMA_STATUS).toBe(1);
    expect(cek.prepare("SELECT nilai FROM kuota_konfig").all()).toEqual([{ nilai: 70 }]);
    cek.close();
  });

  it("ambang di luar 1..100 atau kunci tak dikenal ditolak CHECK basis data (lapis kedua di bawah validasi TS)", () => {
    const d = dirSementara();
    siapkanDirStatus(d);
    const s = StatusDaemon.buka(d);
    const db = new (sqlite().DatabaseSync)(join(d, NAMA_DB_STATUS));
    expect(() => db.exec("INSERT INTO kuota_konfig VALUES ('ambang', 0, 1)")).toThrow();
    expect(() => db.exec("INSERT INTO kuota_konfig VALUES ('ambang', 101, 1)")).toThrow();
    expect(() => db.exec("INSERT INTO kuota_konfig VALUES ('lain', 50, 1)")).toThrow();
    db.close();
    expect(s.ambangKuota()).toBe(60);
    s.tutup();
  });
});
