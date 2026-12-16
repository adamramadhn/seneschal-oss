import { chmodSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  alarmJournal,
  GalatKuota,
  GalatOpPwa,
  GerbangKuota,
  jawabanSah,
  KendaliJeda,
  MAKS_PERMINTAAN_BARU,
  type OpsiPenyediaPwa,
  PenghitungHarian,
  PenghitungProbe,
  PenyediaPwaDaemon,
  type Slot,
  StatusDaemon,
  siapkanDirStatus,
  sumberArahanDaemon,
  sumberTugasDaemon,
} from "../src/index.js";
import { dirSementara, pasangBersih } from "./penjadwal-bantu.js";

pasangBersih();
const U1 = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";
const U2 = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

function dunia(
  unit: unknown = [`seneschal-sesi-p1@${U1}.service`, `seneschal-sesi-rev@${U2}.service`],
  batalkan?: (t: string) => number,
) {
  const d = dirSementara();
  siapkanDirStatus(d);
  const kendali = new KendaliJeda(d);
  const harian = new PenghitungHarian(d, 20, () => new Date("2026-12-07T01:00:00Z"));
  const dihentikan: [Slot, string, boolean][] = [];
  let gagalHenti: Slot | null = null;
  const opsi: OpsiPenyediaPwa = {
    kendali,
    harian,
    unit: {
      daftarUnitAktif: async () => {
        if (unit instanceof Error) throw unit;
        return unit as string[];
      },
    },
    penghenti: {
      hentikan: async (slot, id, paksa) => {
        if (slot === gagalHenti) throw new Error("polkit");
        dihentikan.push([slot, id, paksa]);
        // Unit yang dihentikan hilang dari daftar (seperti systemctl stop yang selesai).
        if (Array.isArray(unit))
          unit = unit.filter((u) => u !== `seneschal-sesi-${slot}@${id}.service`);
      },
    },
    tugas: { tugas: async () => [] },
    ...(batalkan && { batalkan }),
    jam: () => new Date("2026-12-07T01:02:03.456Z"),
  };
  const p = new PenyediaPwaDaemon(opsi);
  const gagal = (s: Slot) => {
    gagalHenti = s;
  };
  return { d, p, opsi, kendali, harian, dihentikan, gagal };
}

describe("PenyediaPwaDaemon (A5)", () => {
  it("status: jeda/harian/slot dari kendali M5a1, lolos validasi kontrak; tak menyegel harian", async () => {
    const w = dunia();
    const s = await w.p.status();
    expect(jawabanSah("status", s)).toBe(true);
    expect(s).toEqual({
      jeda: { terjeda: true, sebab: "BELUM_ADA" },
      harian: { maks: 20, sisa: 0, alasan: "BATAS_HARIAN_RUSAK" },
      slot: [
        { slot: "p1", jenis: "pekerja", sesi: U1 },
        { slot: "p2", jenis: "pekerja", sesi: null },
        { slot: "rev", jenis: "reviewer", sesi: U2 },
        { slot: "plan", jenis: "perencana", sesi: null },
      ],
      anomaliSlot: false,
      waktu: "2026-12-07T01:02:03.456Z",
    });
    await w.p.resetHarian();
    expect((await w.p.lanjut()).harian).toEqual({ maks: 20, sisa: 20, alasan: null });
    expect((await w.p.lanjut()).jeda).toEqual({ terjeda: false, sebab: null });
    expect((await w.p.jeda()).jeda).toEqual({ terjeda: true, sebab: "DIJEDA" });
  });

  it("jeda/lanjut WAJIB melempar bila tulis gagal (tak melaporkan jeda yang tak terjadi)", async () => {
    const w = dunia();
    w.kendali.lanjut();
    chmodSync(w.d, 0o500);
    try {
      if (process.getuid?.() !== 0) {
        await expect(w.p.jeda()).rejects.toBeDefined();
        await expect(w.p.lanjut()).rejects.toBeDefined();
      }
    } finally {
      chmodSync(w.d, 0o700);
    }
    // Tulis "berhasil" tapi baca ulang tak sesuai → tetap melempar.
    const palsu = new PenyediaPwaDaemon({
      kendali: { jeda() {}, lanjut() {}, baca: () => ({ terjeda: false }) } as never,
      harian: w.harian,
      unit: { daftarUnitAktif: async () => [] },
      penghenti: { hentikan: async () => {} },
      tugas: { tugas: async () => [] },
    });
    await expect(palsu.jeda()).rejects.toMatchObject({ kode: "TULIS_STATUS_GAGAL" });
  });

  it("henti paksa: per slot / semua (slot kosong bukan galat); galat stop → dilempar sesudah semua dicoba", async () => {
    const w = dunia();
    await w.p.hentiPaksa("p2"); // kosong
    expect(w.dihentikan).toEqual([]);
    await w.p.hentiPaksa("rev");
    expect(w.dihentikan).toEqual([["rev", U2, true]]);
    const v = dunia();
    v.gagal("p1");
    await expect(v.p.hentiPaksa("semua")).rejects.toThrow("polkit");
    expect(v.dihentikan).toEqual([["rev", U2, true]]); // rev tetap dicoba (paralel)
  });

  it("M5b-5 PR-3: henti paksa per slot MENJEDA dulu, lalu batalkanSesi, lalu stop unit; jeda gagal → tak ada yang dihentikan", async () => {
    const urutan: string[] = [];
    let w: ReturnType<typeof dunia> | undefined;
    w = dunia(undefined, (t) => {
      urutan.push(
        `batalkan:${t}:terjeda=${w?.kendali.baca().terjeda}:dihentikan=${w?.dihentikan.length}`,
      );
      return 1;
    });
    w.kendali.lanjut();
    const s = await w.p.hentiPaksa("p1");
    expect(urutan).toEqual(["batalkan:p1:terjeda=true:dihentikan=0"]);
    expect(w.dihentikan).toEqual([["p1", U1, true]]);
    expect(s.jeda).toEqual({ terjeda: true, sebab: "DIJEDA" });
    // Jeda tak tercatat → melempar sebelum batalkan/stop.
    const dipanggil: string[] = [];
    const palsu = new PenyediaPwaDaemon({
      kendali: { jeda() {}, lanjut() {}, baca: () => ({ terjeda: false }) } as never,
      harian: w.harian,
      unit: { daftarUnitAktif: async () => [`seneschal-sesi-p1@${U1}.service`] },
      penghenti: { hentikan: async () => void dipanggil.push("stop") },
      tugas: { tugas: async () => [] },
      batalkan: () => {
        dipanggil.push("batalkan");
        return 0;
      },
    });
    for (const t of ["p1", "semua"] as const)
      await expect(palsu.hentiPaksa(t)).rejects.toMatchObject({ kode: "TULIS_STATUS_GAGAL" });
    expect(dipanggil).toEqual([]);
  });

  it("unit tak terbaca → status melempar (bukan slot kosong palsu)", async () => {
    const w = dunia(new Error("dbus"));
    await expect(w.p.status()).rejects.toMatchObject({ kode: "UNIT_TAK_TERBACA" });
  });
});

describe("sumberTugasDaemon", () => {
  it("antrean Cairn + sesi berjalan → TugasPwa sah, terbaru dulu, entri rusak dilewati", async () => {
    const H = "a".repeat(40);
    const s = sumberTugasDaemon({
      antrean: async () =>
        [
          {
            task: "T-1",
            repo: "o/r",
            status: "ci",
            urutan: 1,
            diperbarui: "2026-12-07T01:00:00Z",
            head_sha: H,
          },
          {
            task: "T-2",
            repo: "o/r",
            status: "merged",
            urutan: 2,
            diperbarui: "2026-12-07T00:00:00Z",
            pr: 9,
          },
          { task: "x", repo: "o/r", status: "ci", urutan: 3, diperbarui: "2026-12-07T00:00:00Z" },
          { task: "T-3", repo: "o/r", status: "ci", urutan: 3, diperbarui: "bukan-waktu" },
        ] as never,
      sesiBerjalan: () => [
        { sesi: U1, task: "T-4", slot: "p1", mulaiMs: Date.parse("2026-12-07T02:00:00Z") },
        { sesi: U2, task: "P-1", slot: "plan", mulaiMs: Date.parse("2026-12-07T02:00:00Z") },
      ],
      pr: (t) => (t === "T-1" ? 7 : null),
    });
    const t = await s.tugas();
    expect(jawabanSah("tugas", { tugas: t })).toBe(true);
    expect(t).toEqual([
      {
        task: "T-4",
        status: "berjalan",
        slot: "p1",
        pr: null,
        head: null,
        diperbarui: "2026-12-07T02:00:00.000Z",
        repo: null,
        putaran: null,
        kode: null,
      },
      {
        task: "T-1",
        status: "di_antrean_merge",
        slot: null,
        pr: 7,
        head: H,
        diperbarui: "2026-12-07T01:00:00.000Z",
        repo: "o/r",
        putaran: null,
        kode: null,
      },
      {
        task: "T-2",
        status: "selesai",
        slot: null,
        pr: 9,
        head: null,
        diperbarui: "2026-12-07T00:00:00.000Z",
        repo: "o/r",
        putaran: null,
        kode: null,
      },
    ]);
  });

  const alur = (task: string, fase: string, o: Record<string, unknown> = {}) => ({
    task,
    repo: "adamramadhn/seneschal-oss",
    fase,
    putaran: 0,
    head: null,
    pr: null,
    kode: null,
    diperbaruiMs: Date.parse("2026-12-08T01:00:00Z"),
    ...o,
  });

  it("(a) PILOT T-4: task selesai tanpa MC2 (item Cairn tanpa pr/head_sha) tetap membawa PR/head dari alur", async () => {
    const H = "b".repeat(40);
    const s = sumberTugasDaemon({
      antrean: async () =>
        [
          {
            task: "T-4",
            repo: "adamramadhn/seneschal-oss",
            status: "merged",
            urutan: 4,
            diperbarui: "2026-12-08T02:00:00Z",
          },
        ] as never,
      sesiBerjalan: () => [],
      alur: () =>
        [
          alur("T-4", "selesai", {
            pr: 124,
            head: H,
            putaran: 1,
            diperbaruiMs: Date.parse("2026-12-08T02:00:00Z"),
          }),
        ] as never,
    });
    const t = await s.tugas();
    expect(jawabanSah("tugas", { tugas: t })).toBe(true);
    expect(t).toEqual([
      {
        task: "T-4",
        status: "selesai",
        slot: null,
        pr: 124,
        head: H,
        diperbarui: "2026-12-08T02:00:00.000Z",
        repo: "adamramadhn/seneschal-oss",
        putaran: 1,
        kode: null,
      },
    ]);
  });

  it("Cairn melempar: dengan sumber alur → daftar dari alur saja; tanpa alur → galat diteruskan", async () => {
    const gagal = async () => {
      throw new Error("cairn mati");
    };
    const dgnAlur = sumberTugasDaemon({
      antrean: gagal,
      sesiBerjalan: () => [],
      alur: () => [alur("T-1", "ci", { pr: 2, head: "e".repeat(40) })] as never,
    });
    expect((await dgnAlur.tugas()).map((x) => [x.task, x.status, x.pr])).toEqual([
      ["T-1", "menunggu_ci", 2],
    ]);
    await expect(
      sumberTugasDaemon({ antrean: gagal, sesiBerjalan: () => [] }).tugas(),
    ).rejects.toThrow();
  });

  it("fase alur → status (CI, review, pemilik, antrean, berhenti + kode), sesi berjalan menimpa, urutan aktif dulu", async () => {
    const H = "c".repeat(40);
    const jam = (j: number) => Date.parse(`2026-12-08T0${j}:00:00Z`);
    const s = sumberTugasDaemon({
      antrean: async () =>
        [
          // Alur `antre` tersangkut sementara Cairn sudah merged: Cairn menang.
          {
            task: "T-6",
            repo: "adamramadhn/seneschal-oss",
            status: "merged",
            urutan: 9,
            diperbarui: "2026-12-08T09:00:00Z",
          },
          // Review #127: item repo LAIN dengan ID sama tak dipakai untuk alur repo ini.
          {
            task: "T-6",
            repo: "o/lain",
            status: "halted",
            urutan: 99,
            diperbarui: "2026-12-08T10:00:00Z",
          },
          // Item lama (urutan lebih kecil) tak menimpa yang baru.
          {
            task: "T-6",
            repo: "adamramadhn/seneschal-oss",
            status: "halted",
            urutan: 1,
            diperbarui: "2026-12-08T01:00:00Z",
          },
        ] as never,
      sesiBerjalan: () => [{ sesi: U1, task: "T-2", slot: "p2", mulaiMs: jam(8), putaran: 2 }],
      alur: () =>
        [
          alur("T-1", "pekerja", { diperbaruiMs: jam(1) }),
          alur("T-2", "pekerja", {
            putaran: 2,
            kode: "CI:GAGAL",
            pr: 5,
            head: H,
            diperbaruiMs: jam(2),
          }),
          alur("T-3", "ci", { pr: 6, head: H, diperbaruiMs: jam(3) }),
          alur("T-4", "review", { pr: 7, head: H, diperbaruiMs: jam(4) }),
          alur("T-5", "pemilik", { pr: 8, head: H, diperbaruiMs: jam(5) }),
          alur("T-6", "antre", { pr: 9, head: H, diperbaruiMs: jam(6) }),
          alur("T-7", "berhenti", { putaran: 3, kode: "PUTARAN_HABIS", diperbaruiMs: jam(7) }),
          alur("T-8", "berhenti", { kode: "teks bebas", fase: "berhenti", diperbaruiMs: jam(1) }),
          alur("T-9", "fase_aneh"),
          alur("bukan", "ci"),
        ] as never,
      pr: (t) => (t === "T-1" ? 3 : null),
    });
    const t = await s.tugas();
    expect(jawabanSah("tugas", { tugas: t })).toBe(true);
    expect(t.map((x) => [x.task, x.status, x.slot, x.pr, x.putaran, x.kode])).toEqual([
      ["T-2", "berjalan", "p2", 5, 2, "CI:GAGAL"],
      ["T-5", "menunggu_pemilik", null, 8, 0, null],
      ["T-4", "menunggu_review", null, 7, 0, null],
      ["T-3", "menunggu_ci", null, 6, 0, null],
      ["T-1", "antre", null, 3, 0, null],
      ["T-7", "berhenti", null, null, 3, "PUTARAN_HABIS"],
      ["T-6", "selesai", null, 9, 0, null],
      // Kode tak berbentuk kode tetap → null (tak pernah diteruskan).
      ["T-8", "berhenti", null, null, 0, null],
    ]);
  });
});

describe("alarmJournal", () => {
  it("kejadian terstruktur tanpa teks bebas; nilai tak sah diganti penanda; tak pernah melempar", async () => {
    const log: Record<string, unknown>[] = [];
    const a = alarmJournal((k) => void log.push(k));
    await a.kirim({
      repo: "o/r",
      task: "T-1",
      kode: "approval:SENSITIF_DITOLAK",
      pascaMerge: false,
    });
    await a.kirim({
      repo: "o/r\nx",
      task: "T-1; rm",
      kode: "teks bebas berbahaya",
      pascaMerge: true,
    });
    expect(log).toEqual([
      {
        kejadian: "alarm",
        repo: "o/r",
        task: "T-1",
        kode: "approval:SENSITIF_DITOLAK",
        pascaMerge: false,
      },
      { kejadian: "alarm", repo: "?", task: "?", kode: "KODE_TIDAK_VALID", pascaMerge: true },
    ]);
    const meledak = alarmJournal(() => {
      throw new Error("x");
    });
    await expect(
      meledak.kirim({ repo: "o/r", task: "T-1", kode: "A", pascaMerge: false }),
    ).resolves.toBeUndefined();
  });
});

describe("PenyediaPwaDaemon: susulan review #83", () => {
  const U3 = "0b5c1d2e-3f40-4a51-8b62-7c83d94ea5f6";
  const unit = (slot: string, id: string) => `seneschal-sesi-${slot}@${id}.service`;
  /** Unit hidup yang bisa dihentikan; `bandel` = stop "sukses" tetapi unit tetap ada. */
  function dunia2(awal: string[], o: { bandel?: string; jedaMs?: number } = {}) {
    const d = dirSementara();
    siapkanDirStatus(d);
    const hidup = new Set(awal);
    const dihentikan: string[] = [];
    const p = new PenyediaPwaDaemon({
      kendali: new KendaliJeda(d),
      harian: new PenghitungHarian(d, 20),
      unit: { daftarUnitAktif: async () => [...hidup] },
      penghenti: {
        hentikan: async (slot, id) => {
          await new Promise((r) => setTimeout(r, o.jedaMs ?? 0));
          dihentikan.push(unit(slot, id));
          if (unit(slot, id) !== o.bandel) hidup.delete(unit(slot, id));
        },
      },
      tugas: { tugas: async () => [] },
    });
    return { d, p, hidup, dihentikan };
  }

  it("W1: dua unit di satu slot + satu id di dua slot → SEMUA dihentikan (PoC p1@U1, p1@U2, p2@U1)", async () => {
    const w = dunia2([unit("p1", U1), unit("p1", U2), unit("p2", U1), "ssh.service"]);
    await w.p.hentiPaksa("semua");
    expect(w.dihentikan.sort()).toEqual([unit("p1", U1), unit("p1", U2), unit("p2", U1)].sort());
    expect([...w.hidup]).toEqual(["ssh.service"]);
    // Per slot: hanya slot itu, semua unitnya.
    const v = dunia2([unit("p1", U1), unit("p1", U2), unit("rev", U3)]);
    await v.p.hentiPaksa("p1");
    expect(v.dihentikan.sort()).toEqual([unit("p1", U1), unit("p1", U2)].sort());
    expect([...v.hidup]).toEqual([unit("rev", U3)]);
  });

  it("W1: unit masih ada sesudah stop, atau nama sesi tak terurai → SLOT_ANOMALI (bukan ok palsu)", async () => {
    const w = dunia2([unit("p1", U1)], { bandel: unit("p1", U1) });
    await expect(w.p.hentiPaksa("semua")).rejects.toMatchObject({ kode: "SLOT_ANOMALI" });
    const v = dunia2(["seneschal-sesi-p9@x.service"]);
    await expect(v.p.hentiPaksa("semua")).rejects.toMatchObject({ kode: "SLOT_ANOMALI" });
  });

  it("S1: stop paralel — waktu tak dijumlah per unit", async () => {
    const w = dunia2([unit("p1", U1), unit("p2", U2), unit("rev", U3)], { jedaMs: 200 });
    const t0 = Date.now();
    await w.p.hentiPaksa("semua");
    expect(Date.now() - t0).toBeLessThan(450);
  });

  it("lanjut: baca ulang tak sesuai → melempar; resetHarian tulis gagal → melempar", async () => {
    const w = dunia();
    const palsu = new PenyediaPwaDaemon({
      kendali: {
        jeda() {},
        lanjut() {},
        baca: () => ({ terjeda: true, sebab: "DIJEDA" }),
      } as never,
      harian: w.harian,
      unit: { daftarUnitAktif: async () => [] },
      penghenti: { hentikan: async () => {} },
      tugas: { tugas: async () => [] },
    });
    await expect(palsu.lanjut()).rejects.toMatchObject({ kode: "TULIS_STATUS_GAGAL" });
    if (process.getuid?.() !== 0) {
      chmodSync(w.d, 0o500);
      try {
        await expect(w.p.resetHarian()).rejects.toBeDefined();
      } finally {
        chmodSync(w.d, 0o700);
      }
    }
  });
});

describe("sumberTugasDaemon: susulan review #83", () => {
  const item = (task: string, status: unknown, o: Record<string, unknown> = {}) => ({
    task,
    repo: "o/r",
    status,
    urutan: 1,
    diperbarui: "2026-12-07T01:00:00Z",
    ...o,
  });
  it("S2: waiting/ready/halted dipetakan; status tak dikenal/prototipe dibuang per entri (jawaban tetap sah)", async () => {
    const s = sumberTugasDaemon({
      antrean: async () =>
        [
          item("T-1", "waiting"),
          item("T-2", "ready"),
          item("T-3", "halted"),
          item("T-4", "constructor"),
          item("T-5", "toString"),
          item("T-6", "__proto__"),
          item("T-7", "ngawur"),
          null,
        ] as never,
      sesiBerjalan: () => [],
    });
    const t = await s.tugas();
    expect(jawabanSah("tugas", { tugas: t })).toBe(true);
    expect(Object.fromEntries(t.map((x) => [x.task, x.status]))).toEqual({
      "T-1": "antre",
      "T-2": "di_antrean_merge",
      "T-3": "berhenti",
    });
  });

  it("C1: hasil pr() 0/NaN/pecahan/melempar → null; C2: sesi berjalan tak tergeser batas 200", async () => {
    const banyak = Array.from({ length: 250 }, (_, i) =>
      item(`T-${i + 1}`, "ready", {
        diperbarui: new Date(Date.parse("2026-12-07T05:00:00Z") + i).toISOString(),
      }),
    );
    const s = sumberTugasDaemon({
      antrean: async () => banyak as never,
      sesiBerjalan: () => [
        { sesi: U1, task: "T-999", slot: "p1", mulaiMs: Date.parse("2026-12-01T00:00:00Z") },
      ],
      pr: (t) => {
        if (t === "T-1") throw new Error("x");
        return t === "T-2" ? 0 : t === "T-3" ? Number.NaN : 1.5;
      },
    });
    const t = await s.tugas();
    expect(jawabanSah("tugas", { tugas: t })).toBe(true);
    expect(t).toHaveLength(200);
    expect(t[0]).toMatchObject({ task: "T-999", status: "berjalan", pr: null });
    expect(t.every((x) => x.pr === null)).toBe(true);
  });
});

describe("alarmJournal: susulan review #83 S3", () => {
  it("nilai non-string (objek ber-toString, undefined) → penanda tetap", async () => {
    const log: Record<string, unknown>[] = [];
    const a = alarmJournal((k) => void log.push(k));
    const licik = { toString: () => "T-1", lain: "rahasia" };
    await a.kirim({ repo: licik, task: licik, kode: undefined, pascaMerge: "ya" } as never);
    expect(log).toEqual([
      { kejadian: "alarm", repo: "?", task: "?", kode: "KODE_TIDAK_VALID", pascaMerge: false },
    ]);
  });
});

describe("sumberArahanDaemon (v3)", () => {
  const REPO = "adamramadhn/seneschal-oss";
  const K = (i: number) => `kunci_Arahan-${String(i).padStart(4, "0")}`;

  it("repo/project dari konfigurasi daemon; idempoten per kunci; bentrok → GalatOpPwa KUNCI_BENTROK", async () => {
    const status = StatusDaemon.memori(() => Date.parse("2026-12-10T01:00:00.000Z"));
    const a = sumberArahanDaemon({ status, repo: REPO, project: "PRJ-3" });
    expect(a.buat({ teks: "tambah fitur", kunci: K(1) })).toEqual({
      permintaan: "P-1",
      status: "baru",
    });
    expect(status.permintaan("P-1")).toMatchObject({
      repo: REPO,
      project: "PRJ-3",
      teks: "tambah fitur",
    });
    expect(a.buat({ teks: "tambah fitur", kunci: K(1) })).toEqual({
      permintaan: "P-1",
      status: "baru",
    });
    expect(status.permintaanBaru()).toEqual(["P-1"]);
    let galat: unknown;
    try {
      a.buat({ teks: "lain", kunci: K(1) });
    } catch (e) {
      galat = e;
    }
    expect(galat).toBeInstanceOf(GalatOpPwa);
    expect((galat as GalatOpPwa).kode).toBe("KUNCI_BENTROK");
    // Pengulangan sesudah diterapkan mengembalikan status SAAT INI.
    status.catatIdEpoch("P-1", 0, "induk", "T-40");
    status.tandaiPermintaan("P-1", "diterapkan", null, 0);
    expect(a.buat({ teks: "tambah fitur", kunci: K(1) })).toEqual({
      permintaan: "P-1",
      status: "diterapkan",
    });
    expect(a.daftar()).toEqual([
      {
        id: "P-1",
        status: "diterapkan",
        kode: null,
        dibuat: "2026-12-10T01:00:00.000Z",
        task: "T-40",
      },
    ]);
  });

  it("daftar ≤ 50 terbaru, hanya repo daemon, tanpa teks; lolos validasi kontrak lewat PenyediaPwaDaemon", async () => {
    const status = StatusDaemon.memori();
    const a = sumberArahanDaemon({ status, repo: REPO, project: "PRJ-3" });
    // Maks 10 `baru` per repo (S1): yang lama ditandai gagal agar 55 permintaan bisa dibuat.
    for (let i = 1; i <= 55; i++) {
      a.buat({ teks: `arahan ${i}`, kunci: K(i) });
      if (i < 55) status.tandaiPermintaan(`P-${i}`, "gagal", "RENCANA_TIDAK_ADA");
    }
    status.buatPermintaan({ repo: "o/lain", project: "PRJ-9", teks: "x" });
    status.tandaiPermintaan("P-55", "gagal", "PERENCANA_GAGAL_BERULANG:KELUAR_NON_NOL");
    // P-56 (repo lain) dibuat SESUDAH P-55 di atas; nomor P- global, daftar per repo.
    const w = dunia();
    const p = new PenyediaPwaDaemon({ ...w.opsi, arahan: a });
    const d = await p.arahanDaftar();
    expect(d.arahan).toHaveLength(50);
    expect(d.arahan[0]).toMatchObject({
      id: "P-55",
      status: "gagal",
      kode: "PERENCANA_GAGAL_BERULANG:KELUAR_NON_NOL",
      task: null,
    });
    expect(d.arahan.at(-1)?.id).toBe("P-6");
    expect(JSON.stringify(d)).not.toContain("arahan 5");
    expect(jawabanSah("arahan_daftar", d, 3)).toBe(true);
    expect(jawabanSah("arahan", await p.arahan({ teks: "baru", kunci: K(99) }), 3)).toBe(true);
  });

  it("S1: antrean penuh (MAKS_PERMINTAAN_BARU baru) → GalatOpPwa ANTREAN_ARAHAN_PENUH; kunci lama tetap P-n lama", () => {
    const status = StatusDaemon.memori();
    const a = sumberArahanDaemon({ status, repo: REPO, project: "PRJ-3" });
    for (let i = 1; i <= MAKS_PERMINTAAN_BARU; i++) a.buat({ teks: `t${i}`, kunci: K(i) });
    let galat: unknown;
    try {
      a.buat({ teks: "lagi", kunci: K(99) });
    } catch (e) {
      galat = e;
    }
    expect(galat).toBeInstanceOf(GalatOpPwa);
    expect((galat as GalatOpPwa).kode).toBe("ANTREAN_ARAHAN_PENUH");
    expect(a.buat({ teks: "t3", kunci: K(3) })).toEqual({ permintaan: "P-3", status: "baru" });
  });

  it("arahan boleh saat terjeda (tak menyentuh jeda/jatah harian); tanpa sumber → melempar (GAGAL_INTERNAL)", async () => {
    const w = dunia();
    w.kendali.jeda();
    const sisa = w.harian.intip();
    const status = StatusDaemon.memori();
    const p = new PenyediaPwaDaemon({
      ...w.opsi,
      arahan: sumberArahanDaemon({ status, repo: REPO, project: "PRJ-3" }),
    });
    expect(await p.arahan({ teks: "x", kunci: K(1) })).toEqual({
      permintaan: "P-1",
      status: "baru",
    });
    expect(w.kendali.baca().terjeda).toBe(true);
    expect(w.harian.intip()).toEqual(sisa);
    await expect(
      new PenyediaPwaDaemon(w.opsi).arahan({ teks: "x", kunci: K(1) }),
    ).rejects.toThrow();
    await expect(new PenyediaPwaDaemon(w.opsi).arahanDaftar()).rejects.toThrow();
  });
});

describe("PenyediaPwaDaemon v4: kuota + atur_ambang", () => {
  const T0 = Date.UTC(2026, 11, 7, 1, 2, 3, 456);
  function dunia4(o: { plafon?: number; persen?: number } = {}) {
    const w = dunia();
    const status = StatusDaemon.memori(() => T0);
    const gerbang = new GerbangKuota({
      baca: () => {
        if (o.persen === undefined) throw new GalatKuota("akses", "x");
        return {
          utilisasi: o.persen / 100,
          resetsAt: Math.floor(T0 / 1000) + 3 * 86_400,
          status: "allowed",
          dibaca: T0 - 2000,
        };
      },
      jam: () => T0,
      plafon: o.plafon ?? 80,
      status,
      anggaran: new PenghitungProbe(w.d, 24, () => new Date(T0)),
      jumlahBerjalan: async () => 0,
      hentikanSemua: async () => ({ dihentikan: 0, gagal: 0 }),
    });
    const p = new PenyediaPwaDaemon({ ...w.opsi, kuota: gerbang });
    return { ...w, p, gerbang, status };
  }

  it("kuota: ringkasan lolos validasi kontrak v4; jedaManual dari KendaliJeda (independen dari kuota)", async () => {
    const w = dunia4({ persen: 71.34 });
    const k = await w.p.kuota();
    expect(jawabanSah("kuota", k, 4)).toBe(true);
    expect(k).toEqual({
      terbaca: true,
      utilisasiPersen: 71.3,
      resetsAt: new Date((Math.floor(T0 / 1000) + 3 * 86_400) * 1000).toISOString(),
      umurBacaanMs: 2000,
      ambang: 60,
      ambangTersimpan: 60,
      plafon: 80,
      status: "ambang",
      jedaManual: true, // instalasi baru tanpa jeda.json = terjeda
      probeSisaHariIni: 24,
      probeMaksHarian: 24,
    });
    w.kendali.lanjut();
    expect((await w.p.kuota()).jedaManual).toBe(false);
    // `lanjut` hanya menghapus jeda manual: status kuota tetap `ambang`.
    expect((await w.p.kuota()).status).toBe("ambang");
  });

  it("tak terbaca → terbaca:false, status tak_terbaca (nilai null bila belum pernah ada bacaan)", async () => {
    const w = dunia4({});
    const k = await w.p.kuota();
    expect(jawabanSah("kuota", k, 4)).toBe(true);
    expect(k).toMatchObject({
      terbaca: false,
      status: "tak_terbaca",
      utilisasiPersen: null,
      resetsAt: null,
      umurBacaanMs: null,
    });
  });

  it("atur_ambang: tersimpan + audit (lama, baru, uid peer); jawaban = keadaan baru; jeda manual tak disentuh", async () => {
    const w = dunia4({ persen: 10 });
    const jeda = JSON.stringify(w.kendali.baca());
    const k = await w.p.aturAmbang(75, { uid: 4242 });
    expect(jawabanSah("atur_ambang", k, 4)).toBe(true);
    expect(k).toMatchObject({ ambang: 75, ambangTersimpan: 75, plafon: 80, status: "normal" });
    expect(w.status.ambangKuota()).toBe(75);
    expect(w.status.daftarAuditKuota(5)).toEqual([
      expect.objectContaining({ kejadian: "ambang_diubah", lama: 60, baru: 75, peerUid: 4242 }),
    ]);
    expect(JSON.stringify(w.kendali.baca())).toBe(jeda);
  });

  it("di atas plafon root → GalatOpPwa AMBANG_DI_ATAS_PLAFON, tanpa menulis apa pun; batas plafon sah", async () => {
    const w = dunia4({ plafon: 80, persen: 10 });
    for (const x of [81, 100])
      await expect(w.p.aturAmbang(x, { uid: 1 })).rejects.toEqual(
        new GalatOpPwa("AMBANG_DI_ATAS_PLAFON"),
      );
    expect(w.status.ambangKuota()).toBe(60);
    expect(w.status.daftarAuditKuota(5)).toEqual([]);
    await w.p.aturAmbang(80, { uid: 1 });
    expect(w.status.ambangKuota()).toBe(80);
    // nilai tak waras yang lolos parser (bug pemanggil) tetap ditolak penyedia
    for (const x of [0, -1, 1.5, Number.NaN])
      await expect(w.p.aturAmbang(x, { uid: 1 })).rejects.toBeInstanceOf(Error);
  });

  it("B1: restart + 7d.json hilang saat jeda ambang → kuota dan atur_ambang tetap lolos validator kontrak", async () => {
    const w = dunia4({ persen: 71.3 });
    await w.gerbang.gerbangMulai(); // masuk jeda ambang (bacaan tersimpan)
    // restart: gerbang baru atas DB yang sama, berkas bacaan hilang (tmpfs)
    const g2 = new GerbangKuota({
      baca: () => {
        throw new GalatKuota("akses", "hilang");
      },
      jam: () => T0 + 3600_000,
      plafon: 80,
      status: w.status,
      anggaran: new PenghitungProbe(w.d, 24, () => new Date(T0)),
      jumlahBerjalan: async () => 0,
      hentikanSemua: async () => ({ dihentikan: 0, gagal: 0 }),
    });
    const p = new PenyediaPwaDaemon({ ...w.opsi, kuota: g2 });
    const k = await p.kuota();
    expect(jawabanSah("kuota", k, 4)).toBe(true);
    expect(k).toMatchObject({
      terbaca: true,
      status: "ambang",
      utilisasiPersen: 71.3,
      umurBacaanMs: 3600_000 + 2000,
    });
    const a = await p.aturAmbang(75, { uid: 7 });
    expect(jawabanSah("atur_ambang", a, 4)).toBe(true);
    expect(a.ambangTersimpan).toBe(75);
  });

  it("tanpa sumber kuota → melempar (server menjawab GAGAL_INTERNAL), bukan jawaban palsu", async () => {
    const w = dunia();
    await expect(w.p.kuota()).rejects.toBeInstanceOf(Error);
    await expect(w.p.aturAmbang(50, { uid: 1 })).rejects.toBeInstanceOf(Error);
  });
});
