import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  akhiriPohonSetelahSesi,
  type HasilAkhiriPohon,
  MAKS_AKHIR_PER_SAPUAN,
  NAMA_BUNDLE_KELUAR,
  type Slot,
  StatusDaemon,
  sapuPohonSesi,
  UMUR_SELESAI_MIN_MS,
  UMUR_TAK_PASTI_MS,
} from "../src/index.js";

const dibuat: string[] = [];
afterEach(() => {
  for (const d of dibuat.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SEKARANG = 1_800_000_000_000;
const JAM = 3_600_000;

function lingkungan() {
  const spool = mkdtempSync(join(tmpdir(), "seneschal-pohon-"));
  dibuat.push(spool);
  mkdirSync(join(spool, "sesi"));
  let t = SEKARANG - 100 * JAM;
  const status = StatusDaemon.memori(() => t);
  const panggilan: { slot: Slot; sesi: string }[] = [];
  const log: Record<string, unknown>[] = [];
  let hasil: HasilAkhiriPohon | (() => never) = "diakhiri";
  const k = {
    spool,
    status,
    akhiri: async (slot: Slot, sesi: string) => {
      panggilan.push({ slot, sesi });
      if (typeof hasil === "function") return hasil();
      if (hasil === "diakhiri") rmSync(join(spool, "sesi", sesi), { recursive: true, force: true });
      return hasil;
    },
    catat: (x: Record<string, unknown>) => void log.push(x),
    jam: () => SEKARANG,
  };
  /** Pohon sesi + (opsional) catatan status: `selesai` = umur sejak selesai (ms), `null` = belum selesai. */
  const pohon = (
    o: {
      slot?: Slot;
      selesai?: number | null;
      tercatat?: boolean;
      bundle?: boolean;
      akar?: boolean;
      umurDir?: number;
    } = {},
  ) => {
    const sesi = randomUUID();
    const slot = o.slot ?? "p1";
    mkdirSync(join(spool, "sesi", sesi, "masuk"), { recursive: true });
    if (o.akar || o.bundle)
      mkdirSync(join(spool, "akar", slot, sesi, "keluar"), { recursive: true });
    if (o.bundle) writeFileSync(join(spool, "akar", slot, sesi, "keluar", NAMA_BUNDLE_KELUAR), "x");
    if (o.tercatat !== false) {
      t = SEKARANG - 200 * JAM;
      status.mulaiSesi({ sesi, task: "T-1", jenis: "pekerja", slot, putaran: 0 });
      if (o.selesai !== null && o.selesai !== undefined) {
        t = SEKARANG - o.selesai;
        status.selesaiSesi(sesi, "SELESAI");
      }
    }
    if (o.umurDir !== undefined) {
      const w = new Date(SEKARANG - o.umurDir);
      utimesSync(join(spool, "sesi", sesi), w, w);
    }
    return sesi;
  };
  return {
    k,
    pohon,
    panggilan,
    log,
    spool,
    status,
    setHasil: (h: typeof hasil) => {
      hasil = h;
    },
  };
}

const sapu = (l: ReturnType<typeof lingkungan>, o: { hidup?: string[]; unit?: string[] } = {}) =>
  sapuPohonSesi({
    ...l.k,
    hidup: () => new Set(o.hidup ?? []),
    unitAktif: async () => o.unit ?? [],
  });

describe("akhiriPohonSetelahSesi (jalur 1: sesudah alur sesi selesai)", () => {
  it("sesi tercatat selesai, keluaran sudah diambil → pohon diakhiri + dicatat", async () => {
    const l = lingkungan();
    const sesi = l.pohon({ selesai: 1000, akar: true });
    await akhiriPohonSetelahSesi(l.k, "p1", sesi);
    expect(l.panggilan).toEqual([{ slot: "p1", sesi }]);
    expect(l.log).toEqual([
      {
        kejadian: "pohon_sesi_diakhiri",
        sumber: "setelah_sesi",
        slot: "p1",
        sesi,
        hasil: "diakhiri",
      },
    ]);
  });

  it("sesi BELUM selesai menurut status → tak disentuh", async () => {
    const l = lingkungan();
    const sesi = l.pohon({ selesai: null });
    await akhiriPohonSetelahSesi(l.k, "p1", sesi);
    expect(l.panggilan).toEqual([]);
    expect(existsSync(join(l.spool, "sesi", sesi))).toBe(true);
  });

  it("sesi tak tercatat / slot beda dari catatan → tak disentuh", async () => {
    const l = lingkungan();
    const a = l.pohon({ tercatat: false });
    const b = l.pohon({ selesai: 1000, slot: "p2" });
    await akhiriPohonSetelahSesi(l.k, "p1", a);
    await akhiriPohonSetelahSesi(l.k, "p1", b);
    expect(l.panggilan).toEqual([]);
  });

  it("bundle keluaran belum diambil → TIDAK diakhiri (dibiarkan untuk sapuan)", async () => {
    const l = lingkungan();
    const sesi = l.pohon({ selesai: 1000, bundle: true });
    await akhiriPohonSetelahSesi(l.k, "p1", sesi);
    expect(l.panggilan).toEqual([]);
    expect(existsSync(join(l.spool, "sesi", sesi))).toBe(true);
  });

  it("akhiri melempar atau gagal → tak melempar, dicatat gagal", async () => {
    const l = lingkungan();
    const sesi = l.pohon({ selesai: 1000 });
    l.setHasil(() => {
      throw new Error("start gagal");
    });
    await expect(akhiriPohonSetelahSesi(l.k, "p1", sesi)).resolves.toBeUndefined();
    l.setHasil("gagal");
    await akhiriPohonSetelahSesi(l.k, "p1", sesi);
    expect(l.log.map((x) => x.hasil)).toEqual(["gagal", "gagal"]);
  });

  it("slot_sibuk (slot dipakai lain) → dicatat, pohon tertinggal untuk sapuan", async () => {
    const l = lingkungan();
    const sesi = l.pohon({ selesai: 1000 });
    l.setHasil("slot_sibuk");
    await akhiriPohonSetelahSesi(l.k, "p1", sesi);
    expect(l.log[0]).toMatchObject({ hasil: "slot_sibuk" });
    expect(existsSync(join(l.spool, "sesi", sesi))).toBe(true);
  });
});

describe("sapuPohonSesi (jalur 2: daemon start / berkala)", () => {
  it("sesi selesai cukup lama → diakhiri lewat slot catatan; ringkasan + audit tanpa rahasia", async () => {
    const l = lingkungan();
    const sesi = l.pohon({ selesai: UMUR_SELESAI_MIN_MS + 1, slot: "p2" });
    const h = await sapu(l);
    expect(h).toEqual({ diperiksa: 1, diakhiri: 1, ditunda: 0, gagal: 0 });
    expect(l.panggilan).toEqual([{ slot: "p2", sesi }]);
    expect(l.log).toContainEqual({
      kejadian: "pohon_sesi_diakhiri",
      sumber: "sapuan",
      sebab: "selesai",
      slot: "p2",
      sesi,
      hasil: "diakhiri",
    });
    expect(l.log).toContainEqual({
      kejadian: "pohon_sesi_sapuan",
      diperiksa: 1,
      diakhiri: 1,
      ditunda: 0,
      gagal: 0,
    });
  });

  it("pohon sesi HIDUP tak disentuh: belum selesai di status, ada di sesi berjalan, atau unit termuat", async () => {
    const l = lingkungan();
    const belum = l.pohon({ selesai: null });
    const berjalan = l.pohon({ selesai: 10 * JAM });
    const unit = l.pohon({ selesai: 10 * JAM, akar: true });
    const h = await sapu(l, {
      hidup: [berjalan],
      unit: [`seneschal-sesi-p1@${unit}.service`],
    });
    expect(l.panggilan).toEqual([]);
    expect(h.diakhiri).toBe(0);
    for (const s of [belum, berjalan, unit])
      expect(existsSync(join(l.spool, "sesi", s))).toBe(true);
  });

  it("baru selesai (< UMUR_SELESAI_MIN_MS) → ditunggu, alur lain mungkin masih membaca keluarannya", async () => {
    const l = lingkungan();
    l.pohon({ selesai: UMUR_SELESAI_MIN_MS - 1000 });
    await sapu(l);
    expect(l.panggilan).toEqual([]);
  });

  it("bundle keluaran belum diambil → tak diakhiri sebelum UMUR_TAK_PASTI_MS; sesudahnya disapu", async () => {
    const l = lingkungan();
    const muda = l.pohon({ selesai: 2 * JAM, bundle: true });
    const tua = l.pohon({ selesai: UMUR_TAK_PASTI_MS + JAM, bundle: true });
    await sapu(l);
    expect(l.panggilan.map((p) => p.sesi)).toEqual([tua]);
    expect(existsSync(join(l.spool, "sesi", muda))).toBe(true);
  });

  it("sesi tak dikenal status: muda tak disentuh; tua + ada akar → diakhiri lewat slot akar; tua tanpa akar → dihapus langsung", async () => {
    const l = lingkungan();
    const muda = l.pohon({ tercatat: false, umurDir: 2 * JAM, akar: true });
    const tuaAkar = l.pohon({
      tercatat: false,
      umurDir: UMUR_TAK_PASTI_MS + JAM,
      akar: true,
      slot: "rev",
    });
    const tuaTanpaAkar = l.pohon({ tercatat: false, umurDir: UMUR_TAK_PASTI_MS + 2 * JAM });
    await sapu(l);
    expect(l.panggilan).toEqual([{ slot: "rev", sesi: tuaAkar }]);
    expect(existsSync(join(l.spool, "sesi", muda))).toBe(true);
    expect(existsSync(join(l.spool, "sesi", tuaTanpaAkar))).toBe(false);
    expect(l.log.filter((x) => x.sebab === "yatim")).toHaveLength(2);
  });

  it("dibatasi MAKS_AKHIR_PER_SAPUAN per sapuan; sisanya ditunda ke sapuan berikut", async () => {
    const l = lingkungan();
    const n = MAKS_AKHIR_PER_SAPUAN + 3;
    for (let i = 0; i < n; i++) l.pohon({ selesai: JAM });
    const a = await sapu(l);
    expect(a.diakhiri).toBe(MAKS_AKHIR_PER_SAPUAN);
    expect(a.ditunda).toBe(3);
    const b = await sapu(l);
    expect(b.diakhiri).toBe(3);
    expect(l.panggilan).toHaveLength(n);
  });

  it("daftar unit tak terbaca → sapuan dilewati (gagal-tertutup), tak ada yang disentuh", async () => {
    const l = lingkungan();
    const sesi = l.pohon({ selesai: 10 * JAM });
    const h = await sapuPohonSesi({
      ...l.k,
      hidup: () => new Set(),
      unitAktif: async () => {
        throw new Error("systemctl gagal");
      },
    });
    expect(h.diakhiri).toBe(0);
    expect(l.panggilan).toEqual([]);
    expect(l.log).toContainEqual({ kejadian: "pohon_sesi_sapuan_galat", sebab: "daftar_gagal" });
    expect(existsSync(join(l.spool, "sesi", sesi))).toBe(true);
  });

  it("akhiri gagal / melempar untuk satu pohon → dihitung gagal, pohon lain tetap diproses, tak melempar", async () => {
    const l = lingkungan();
    l.pohon({ selesai: 10 * JAM });
    l.pohon({ selesai: 10 * JAM });
    l.setHasil(() => {
      throw new Error("start gagal");
    });
    const h = await sapu(l);
    expect(h).toMatchObject({ diperiksa: 2, diakhiri: 0, gagal: 2 });
    l.setHasil("gagal");
    expect(await sapu(l)).toMatchObject({ gagal: 2 });
  });

  it("slot_sibuk → ditunda (pohon tetap), bukan gagal", async () => {
    const l = lingkungan();
    const sesi = l.pohon({ selesai: 10 * JAM });
    l.setHasil("slot_sibuk");
    const h = await sapu(l);
    expect(h).toMatchObject({ diakhiri: 0, ditunda: 1, gagal: 0 });
    expect(existsSync(join(l.spool, "sesi", sesi))).toBe(true);
  });

  it("entri bukan UUID (mis. .hapus-*) dan berkas biasa diabaikan; sesi/ kosong → tanpa catatan", async () => {
    const l = lingkungan();
    mkdirSync(join(l.spool, "sesi", `.hapus-${randomUUID()}-abcdef0123456789`));
    writeFileSync(join(l.spool, "sesi", randomUUID()), "x");
    const h = await sapu(l);
    expect(h).toEqual({ diperiksa: 0, diakhiri: 0, ditunda: 0, gagal: 0 });
    expect(l.log).toEqual([]);
  });
});
