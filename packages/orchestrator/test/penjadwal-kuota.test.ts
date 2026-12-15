import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BATAS_MAKS_PROBE,
  bacaBerkasKuota,
  GalatKuota,
  hariWib,
  MAKS_BYTE_KUOTA,
  PenghitungHarian,
  PenghitungProbe,
  persenKuota,
  SESI_PER_HARI_BAWAAN,
} from "../src/index.js";
import { muat } from "./deploy-helpers.js";
import { dirSementara, pasangBersih } from "./penjadwal-bantu.js";

pasangBersih();

const UID = process.getuid?.() as number;
const GID = process.getgid?.() as number;
const T = 1_790_000_000_000;
const RESETS = Math.floor((T - 5000) / 1000) + 3 * 86_400;
const SAH = {
  versi: 1,
  utilisasi: 0.71,
  resetsAt: RESETS,
  status: "allowed",
  dibaca: T - 5000,
};

function berkas(isi: unknown = SAH, mode = 0o640, nama = "7d.json") {
  const d = dirSementara();
  const p = join(d, nama);
  writeFileSync(p, typeof isi === "string" ? isi : JSON.stringify(isi));
  chmodSync(p, mode);
  return { d, p };
}
const baca = (
  p: string,
  o: Partial<{ uidEgress: number; gidDaemon: number; sekarangMs: number }> = {},
) => bacaBerkasKuota(p, { uidEgress: UID, gidDaemon: GID, sekarangMs: T, ...o });
const jenisGalat = (f: () => unknown): string | undefined => {
  try {
    f();
  } catch (e) {
    return e instanceof GalatKuota ? e.jenis : `lain:${String(e)}`;
  }
};

describe("pembaca bacaan kuota (berkas egress): penolakan", () => {
  it("berkas sah: bacaan dikembalikan; fraksi dikonversi ke persen satu desimal", () => {
    const { p } = berkas();
    expect(baca(p)).toEqual({
      utilisasi: 0.71,
      resetsAt: RESETS,
      status: "allowed",
      dibaca: T - 5000,
    });
    expect(persenKuota(0.71)).toBe(71);
    expect(persenKuota(0.713)).toBe(71.3);
    expect(persenKuota(0.7149)).toBe(71.5);
    expect(persenKuota(0)).toBe(0);
    expect(persenKuota(1.5)).toBe(150);
    expect(baca(berkas({ ...SAH, status: null }).p).status).toBeNull();
  });
  it("pemilik bukan uid egress → akses (ditolak)", () => {
    expect(jenisGalat(() => baca(berkas().p, { uidEgress: UID + 1 }))).toBe("akses");
  });
  it("grup bukan grup daemon → akses", () => {
    expect(jenisGalat(() => baca(berkas().p, { gidDaemon: GID + 1 }))).toBe("akses");
  });
  it.each([0o600, 0o644, 0o660, 0o440, 0o2640, 0o4640, 0o1640])("mode %o ≠ 0640 → akses", (m) => {
    expect(jenisGalat(() => baca(berkas(SAH, m).p))).toBe("akses");
  });
  it("symlink (O_NOFOLLOW) → akses, juga bila targetnya sah", () => {
    const { d, p } = berkas();
    const s = join(d, "tautan.json");
    symlinkSync(p, s);
    expect(jenisGalat(() => baca(s))).toBe("akses");
  });
  it("bukan berkas biasa (direktori) / tak ada → akses", () => {
    const d = dirSementara();
    mkdirSync(join(d, "7d.json"));
    expect(jenisGalat(() => baca(join(d, "7d.json")))).toBe("akses");
    expect(jenisGalat(() => baca(join(d, "tidak-ada.json")))).toBe("akses");
  });
  it("FIFO atau direktori pada jalur → akses, TANPA menggantung (O_NONBLOCK) dan tanpa galat mentah", () => {
    const d = dirSementara();
    const fifo = join(d, "fifo.json");
    execFileSync("mkfifo", [fifo]);
    chmodSync(fifo, 0o640);
    expect(jenisGalat(() => baca(fifo))).toBe("akses");
    const dir = join(d, "dir.json");
    mkdirSync(dir);
    chmodSync(dir, 0o640);
    expect(jenisGalat(() => baca(dir))).toBe("akses");
  });
  it("ukuran > 4 KiB → akses (tanpa dibaca)", () => {
    const { p } = berkas(`${JSON.stringify(SAH)}${" ".repeat(MAKS_BYTE_KUOTA)}`);
    expect(jenisGalat(() => baca(p))).toBe("akses");
    // tepat di batas masih diterima bila isinya sah
    const pas = JSON.stringify(SAH);
    expect(baca(berkas(pas + " ".repeat(MAKS_BYTE_KUOTA - pas.length)).p).utilisasi).toBe(0.71);
  });
  it("JSON rusak / bukan objek / kunci tak sesuai / versi lain → bentuk", () => {
    for (const isi of [
      "{rusak",
      "",
      "[]",
      "null",
      "42",
      JSON.stringify({ ...SAH, versi: 2 }),
      JSON.stringify({ ...SAH, tambahan: 1 }),
      JSON.stringify({ versi: 1, utilisasi: 0.5, resetsAt: RESETS, dibaca: T }),
    ])
      expect(
        jenisGalat(() => baca(berkas(isi).p)),
        isi,
      ).toBe("bentuk");
  });
  it("angka di luar rentang → bentuk: utilisasi (negatif, > 1.5, string, NaN-ish), resetsAt, dibaca", () => {
    for (const x of [
      { utilisasi: -0.01 },
      { utilisasi: 1.51 },
      { utilisasi: "0.5" },
      { utilisasi: null },
      { resetsAt: 1_500_000_000 },
      { resetsAt: 4_200_000_000 },
      { resetsAt: RESETS + 0.5 },
      { resetsAt: String(RESETS) },
      { resetsAt: Math.floor((T - 5000) / 1000) - 86_401 },
      { resetsAt: Math.floor((T - 5000) / 1000) + 8 * 86_400 + 1 },
      { dibaca: 0 },
      { dibaca: -5 },
      { dibaca: 1.5 },
      { dibaca: "x" },
      { status: "ALLOWED" },
      { status: "a".repeat(40) },
      { status: 5 },
    ])
      expect(
        jenisGalat(() => baca(berkas({ ...SAH, ...x }).p)),
        JSON.stringify(x),
      ).toBe("bentuk");
  });
  it("dibaca lebih dari 60 dtk di masa depan → bentuk; tepat 60 dtk masih boleh (selisih jam)", () => {
    expect(
      jenisGalat(() => baca(berkas({ ...SAH, dibaca: T + 60_001, resetsAt: RESETS + 61 }).p)),
    ).toBe("bentuk");
    expect(baca(berkas({ ...SAH, dibaca: T + 60_000, resetsAt: RESETS + 60 }).p).dibaca).toBe(
      T + 60_000,
    );
  });
  it("round-trip lintas sisi: tulis dengan egress `tulisBacaanKuota`, baca dengan daemon `bacaBerkasKuota`", async () => {
    const E = await muat<{
      tulisBacaanKuota(p: string, b: unknown): void;
      bacaKuota7d(h: Record<string, string>, ms: number): unknown;
    }>("egress.mjs");
    const dibaca = T - 1234;
    const hdr = {
      "anthropic-ratelimit-unified-7d-utilization": "0.30000000000000004",
      "anthropic-ratelimit-unified-7d-reset": String(Math.floor(dibaca / 1000) + 5 * 86_400),
      "anthropic-ratelimit-unified-7d-status": "allowed_warning",
    };
    const b = E.bacaKuota7d(hdr, dibaca);
    expect(b).not.toBeNull();
    const d = dirSementara();
    const p = join(d, "7d.json");
    E.tulisBacaanKuota(p, b);
    // pemilik/grup = proses ini; mode 0640 ditegakkan penulis (tanpa chmod manual di sini)
    expect(baca(p)).toEqual({
      utilisasi: 0.30000000000000004,
      resetsAt: Math.floor(dibaca / 1000) + 5 * 86_400,
      status: "allowed_warning",
      dibaca,
    });
    // bacaan egress yang ditolak egress (reset di luar rentang) tak pernah sampai ke berkas
    expect(
      E.bacaKuota7d({ ...hdr, "anthropic-ratelimit-unified-7d-reset": "1600000000" }, dibaca),
    ).toBeNull();
  });
  it("mtime berkas tak dipakai: hanya `dibaca` di dalam berkas yang dipercaya", () => {
    const { p } = berkas({ ...SAH, dibaca: T - 400_000, resetsAt: RESETS });
    utimesSync(p, new Date(T), new Date(T));
    expect(baca(p).dibaca).toBe(T - 400_000);
  });
});

describe("PenghitungProbe: anggaran probe harian (terpisah dari SESI_PER_HARI)", () => {
  const jam = (iso: string) => () => new Date(iso);
  it("bawaan 24/hari: 24 probe boleh, ke-25 ditolak; sisa turun", () => {
    const d = dirSementara();
    const c = new PenghitungProbe(d, 24, jam("2026-12-12T03:00:00Z"));
    expect(c.sisa()).toBe(24);
    for (let i = 0; i < 24; i++) expect(c.catatProbe(), `probe ${i + 1}`).toBe(true);
    expect(c.sisa()).toBe(0);
    expect(c.catatProbe()).toBe(false);
  });
  it("tidak menyentuh SESI_PER_HARI: penghitung harian tak berubah sesudah banyak probe", () => {
    const d = dirSementara();
    const h = new PenghitungHarian(d, SESI_PER_HARI_BAWAAN, jam("2026-12-12T03:00:00Z"));
    h.reset();
    const c = new PenghitungProbe(d, 24, jam("2026-12-12T03:00:00Z"));
    for (let i = 0; i < 24; i++) c.catatProbe();
    expect(h.intip()).toEqual({ boleh: true, sisa: SESI_PER_HARI_BAWAAN });
  });
  it("hari WIB berganti → anggaran penuh lagi (batas hari sama dengan harian.json)", () => {
    const d = dirSementara();
    const hari1 = "2026-12-12T16:59:00Z"; // 23:59 WIB
    const hari2 = "2026-12-12T17:01:00Z"; // 00:01 WIB hari berikutnya
    expect(hariWib(new Date(hari1))).not.toBe(hariWib(new Date(hari2)));
    const c1 = new PenghitungProbe(d, 2, jam(hari1));
    c1.catatProbe();
    c1.catatProbe();
    expect(c1.catatProbe()).toBe(false);
    const c2 = new PenghitungProbe(d, 2, jam(hari2));
    expect(c2.sisa()).toBe(2);
    expect(c2.catatProbe()).toBe(true);
  });
  it("persisten lintas instans (tahan restart daemon)", () => {
    const d = dirSementara();
    const j = jam("2026-12-12T03:00:00Z");
    new PenghitungProbe(d, 3, j).catatProbe();
    new PenghitungProbe(d, 3, j).catatProbe();
    expect(new PenghitungProbe(d, 3, j).sisa()).toBe(1);
  });
  it("maks 0 → tak pernah boleh; di luar 0..1000 / non-bulat → KONFIG_TIDAK_VALID", () => {
    const d = dirSementara();
    expect(new PenghitungProbe(d, 0).catatProbe()).toBe(false);
    for (const m of [-1, BATAS_MAKS_PROBE + 1, 1.5, Number.NaN])
      expect(() => new PenghitungProbe(d, m)).toThrow(
        expect.objectContaining({ kode: "KONFIG_TIDAK_VALID" }),
      );
    expect(new PenghitungProbe(d, BATAS_MAKS_PROBE).sisa()).toBe(1000);
  });
  it("berkas rusak → habis hari ini (gagal-tertutup), disegel sampai hari berikutnya", () => {
    const d = dirSementara();
    writeFileSync(join(d, "probe-harian.json"), "{rusak");
    chmodSync(join(d, "probe-harian.json"), 0o600);
    const c = new PenghitungProbe(d, 24, jam("2026-12-12T03:00:00Z"));
    expect(c.sisa()).toBe(0);
    expect(c.catatProbe()).toBe(false);
    expect(c.sisa()).toBe(0);
    expect(new PenghitungProbe(d, 24, jam("2026-12-13T03:00:00Z")).sisa()).toBe(24);
  });
  it("jam mundur (hari berkas di masa depan) → habis", () => {
    const d = dirSementara();
    new PenghitungProbe(d, 24, jam("2026-12-20T03:00:00Z")).catatProbe();
    expect(new PenghitungProbe(d, 24, jam("2026-12-12T03:00:00Z")).sisa()).toBe(0);
  });
});
