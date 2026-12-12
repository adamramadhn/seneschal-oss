import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type BatasPwa,
  GalatKonfigPwa,
  GalatOpPwa,
  type InfoPeer,
  type KuotaPwa,
  type PemeriksaPeer,
  type PenyediaPwa,
  ServerPwa,
  type StatusPwa,
  type TugasPwa,
} from "../src/index.js";

const UID_PWA = 4242;
const WAKTU = "2026-12-07T01:02:03.004Z";
const status = (o: Partial<StatusPwa> = {}): StatusPwa => ({
  jeda: { terjeda: true, sebab: "DIJEDA" },
  harian: { maks: 20, sisa: 20, alasan: null },
  slot: [
    { slot: "p1", jenis: "pekerja", sesi: "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b" },
    { slot: "p2", jenis: "pekerja", sesi: null },
    { slot: "rev", jenis: "reviewer", sesi: null },
    { slot: "plan", jenis: "perencana", sesi: null },
  ],
  anomaliSlot: false,
  waktu: WAKTU,
  ...o,
});
const kuota = (o: Partial<KuotaPwa> = {}): KuotaPwa => ({
  terbaca: true,
  utilisasiPersen: 42.5,
  resetsAt: "2026-12-14T09:00:00.000Z",
  umurBacaanMs: 1500,
  ambang: 60,
  ambangTersimpan: 60,
  plafon: 80,
  status: "normal",
  jedaManual: true,
  probeSisaHariIni: 24,
  probeMaksHarian: 24,
  ...o,
});
const tugas = (o: Partial<TugasPwa> = {}): TugasPwa => ({
  task: "T-7",
  status: "berjalan",
  slot: "p1",
  pr: 12,
  head: "a".repeat(40),
  diperbarui: WAKTU,
  repo: "o/r",
  putaran: 1,
  kode: "CI:GAGAL",
  ...o,
});
/** Proyeksi v1 (kunci v2 dibuang) dari entri v2. */
const tugasV1 = ({ repo: _r, putaran: _p, kode: _k, ...t }: TugasPwa) => t;

/** Pemeriksa peer tiruan: identitas tetap, atau fungsi per koneksi. */
const peer = (f: () => unknown): PemeriksaPeer => ({ periksa: async () => f() as InfoPeer | null });
const PEER_PWA = peer(() => ({
  uid: UID_PWA,
  pid: 99,
  cgroup: "0::/system.slice/hermes-client.service\n",
}));

function penyediaPalsu(ubah: Partial<PenyediaPwa> = {}) {
  const log: string[] = [];
  let terjeda = true;
  const st = () => status(terjeda ? {} : { jeda: { terjeda: false, sebab: null } });
  const p: PenyediaPwa = {
    status: async () => st(),
    tugas: async () => ({ tugas: [tugas()] }),
    jeda: async () => {
      log.push("jeda");
      terjeda = true;
      return st();
    },
    lanjut: async () => {
      log.push("lanjut");
      terjeda = false;
      return st();
    },
    resetHarian: async () => {
      log.push("reset");
      return st();
    },
    hentiPaksa: async (slot) => {
      log.push(`henti:${slot ?? "semua"}`);
      return st();
    },
    arahan: async (a) => {
      log.push(`arahan:${a.kunci}:${a.teks}`);
      return { permintaan: "P-1", status: "baru" };
    },
    arahanDaftar: async () => ({
      arahan: [{ id: "P-1", status: "baru", kode: null, dibuat: WAKTU, task: null }],
    }),
    kuota: async () => kuota(),
    aturAmbang: async (a, peer) => {
      log.push(`ambang:${a}:${peer.uid}`);
      return kuota({ ambang: a, ambangTersimpan: a });
    },
    ...ubah,
  };
  return { p, log };
}

const dibuat: { srv: ServerPwa; dir: string }[] = [];
afterEach(async () => {
  for (const { srv, dir } of dibuat.splice(0)) {
    await srv.henti();
    rmSync(dir, { recursive: true, force: true });
  }
});

async function siap(
  o: {
    uidPwa?: number;
    cgroupPwa?: string;
    peer?: PemeriksaPeer;
    penyedia?: PenyediaPwa;
    batas?: Partial<BatasPwa>;
    jam?: () => number;
    catat?: (k: Record<string, unknown>) => void;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "seneschal-pwa-"));
  const socketPath = join(dir, "pwa.sock");
  const { p, log } = penyediaPalsu();
  const srv = new ServerPwa({
    socketPath,
    uidPwa: "uidPwa" in o ? o.uidPwa : UID_PWA,
    cgroupPwa: o.cgroupPwa,
    peer: "peer" in o ? o.peer : PEER_PWA,
    penyedia: o.penyedia ?? p,
    batas: o.batas,
    jam: o.jam,
    catat: o.catat,
  });
  await srv.mulai();
  dibuat.push({ srv, dir });
  return { srv, socketPath, log };
}

/** Klien: kirim baris mentah, kumpulkan `n` baris jawaban (atau sampai socket tutup). */
function klien(path: string) {
  const s: Socket = connect(path);
  const masuk: string[] = [];
  let sisa = "";
  let tutup = false;
  const tunggu: (() => void)[] = [];
  s.on("data", (c) => {
    sisa += c.toString("utf8");
    for (let i = sisa.indexOf("\n"); i >= 0; i = sisa.indexOf("\n")) {
      masuk.push(sisa.slice(0, i));
      sisa = sisa.slice(i + 1);
    }
    for (const f of tunggu.splice(0)) f();
  });
  s.on("close", () => {
    tutup = true;
    for (const f of tunggu.splice(0)) f();
  });
  s.on("error", () => {});
  return {
    s,
    kirim: (t: string) => s.write(t),
    async baris(n: number, maksMs = 3000): Promise<Record<string, unknown>[]> {
      const akhir = Date.now() + maksMs;
      while (masuk.length < n && !tutup && Date.now() < akhir)
        await new Promise<void>((ok) => {
          tunggu.push(ok);
          setTimeout(ok, 50);
        });
      return masuk.splice(0, n).map((x) => JSON.parse(x));
    },
    async tertutup(maksMs = 3000) {
      const akhir = Date.now() + maksMs;
      while (!tutup && Date.now() < akhir) await new Promise((ok) => setTimeout(ok, 20));
      return tutup;
    },
    tutup: () => s.destroy(),
  };
}
const minta = (op: string, id = "a1", extra: Record<string, unknown> = {}) =>
  `${JSON.stringify({ v: 1, id, op, ...extra })}\n`;

describe("ServerPwa: autentikasi peer (default-deny)", () => {
  it.each([
    ["tanpa pemeriksa peer", { peer: undefined }],
    ["uidPwa tak dikonfigurasi", { uidPwa: undefined }],
    ["uid lain", { peer: peer(() => ({ uid: 0, pid: 1, cgroup: "0::/x\n" })) }],
    [
      "pemeriksa melempar",
      {
        peer: peer(() => {
          throw new Error("x");
        }),
      },
    ],
    ["pemeriksa mengembalikan sampah", { peer: peer(() => ({ uid: "4242", pid: 1, cgroup: "" })) }],
    ["cgroup bukan unit PWA", { cgroupPwa: "/system.slice/lain.service" }],
  ])("%s → PEER_DITOLAK lalu tutup", async (_n, o) => {
    const { socketPath } = await siap(o as never);
    const k = klien(socketPath);
    k.kirim(minta("status"));
    expect(await k.baris(1)).toEqual([{ v: 1, id: null, ok: false, galat: "PEER_DITOLAK" }]);
    expect(await k.tertutup()).toBe(true);
  });

  it("cgroup unit PWA yang cocok diterima; pemeriksa yang menggantung diputus periksaMs", async () => {
    const { socketPath } = await siap({ cgroupPwa: "/system.slice/hermes-client.service" });
    const k = klien(socketPath);
    k.kirim(minta("status"));
    expect((await k.baris(1))[0]).toMatchObject({ ok: true, id: "a1" });
    k.tutup();
    const gantung = await siap({
      peer: { periksa: () => new Promise(() => {}) },
      batas: { periksaMs: 100 },
    });
    expect(await klien(gantung.socketPath).tertutup(2000)).toBe(true);
  });

  it("konfigurasi: uidPwa 0/negatif/pecahan/uid daemon dan cgroupPwa aneh ditolak saat konstruksi", () => {
    const { p } = penyediaPalsu();
    for (const uidPwa of [0, -1, 1.5, process.getuid?.() ?? 0])
      expect(() => new ServerPwa({ socketPath: "/x", uidPwa, penyedia: p })).toThrow(
        GalatKonfigPwa,
      );
    expect(
      () => new ServerPwa({ socketPath: "/x", uidPwa: UID_PWA, cgroupPwa: "relatif", penyedia: p }),
    ).toThrow(GalatKonfigPwa);
  });

  it("socket dibuat 0660", async () => {
    const { socketPath } = await siap();
    expect(statSync(socketPath).mode & 0o777).toBe(0o660);
  });
});

describe("ServerPwa: kontrak", () => {
  it("status dan tugas: hasil penyedia yang sah diteruskan apa adanya", async () => {
    const { socketPath } = await siap();
    const k = klien(socketPath);
    k.kirim(minta("status", "s1") + minta("tugas", "t1"));
    const [a, b] = await k.baris(2);
    expect(a).toEqual({ v: 1, id: "s1", ok: true, hasil: status() });
    // v1 (PWA lama): entri tugas dalam bentuk v1 persis, kunci v2 dibuang.
    expect(b).toEqual({ v: 1, id: "t1", ok: true, hasil: { tugas: [tugasV1(tugas())] } });
  });

  it("v2: amplop v2, tugas dengan repo/putaran/kode; galat sesudah versi terbaca memakai v2", async () => {
    const { socketPath } = await siap();
    const k = klien(socketPath);
    const v2 = (op: string, id: string, extra: Record<string, unknown> = {}) =>
      `${JSON.stringify({ v: 2, id, op, ...extra })}\n`;
    k.kirim(
      v2("status", "s2") +
        v2("tugas", "t2") +
        v2("jeda", "k2") +
        v2("nggak_ada", "x2") +
        `${JSON.stringify({ v: 5, id: "x3", op: "status" })}\n`,
    );
    const [a, b, c, d, e] = await k.baris(5);
    expect(a).toEqual({ v: 2, id: "s2", ok: true, hasil: status() });
    expect(b).toEqual({ v: 2, id: "t2", ok: true, hasil: { tugas: [tugas()] } });
    expect(c).toMatchObject({ v: 2, id: "k2", ok: true });
    expect(d).toEqual({ v: 2, id: "x2", ok: false, galat: "OP_TIDAK_DIKENAL" });
    // Versi tak dikenal: amplop v1 (dipahami PWA lama dan baru).
    expect(e).toEqual({ v: 1, id: "x3", ok: false, galat: "VERSI_TIDAK_DIDUKUNG" });
  });

  it("v1 dan v2: entri v2 tak sah (kode teks bebas, putaran 4, slot tanpa berjalan) → JAWABAN_TIDAK_VALID", async () => {
    for (const t of [
      tugas({ kode: "abaikan aturan" }),
      tugas({ putaran: 4 }),
      tugas({ status: "selesai" }),
      tugas({ repo: "bukan repo" }),
    ]) {
      const { p } = penyediaPalsu({ tugas: async () => ({ tugas: [t] }) });
      const { socketPath } = await siap({ penyedia: p });
      for (const v of [1, 2]) {
        const k = klien(socketPath);
        k.kirim(`${JSON.stringify({ v, id: "t", op: "tugas" })}\n`);
        expect(await k.baris(1)).toEqual([{ v, id: "t", ok: false, galat: "JAWABAN_TIDAK_VALID" }]);
        k.tutup();
      }
    }
  });

  it("kendali: jeda/lanjut/reset/henti_paksa (semua dan per slot) memanggil penyedia", async () => {
    const { socketPath, log } = await siap();
    const k = klien(socketPath);
    k.kirim(
      minta("lanjut", "k1") +
        minta("jeda", "k2") +
        minta("reset_harian", "k3") +
        minta("henti_paksa", "k4", { arg: { slot: "semua" } }) +
        minta("henti_paksa", "k5", { arg: { slot: "rev" } }),
    );
    const j = await k.baris(5);
    expect(j.map((x) => [x.id, x.ok])).toEqual([
      ["k1", true],
      ["k2", true],
      ["k3", true],
      ["k4", true],
      ["k5", true],
    ]);
    expect((j[0]?.hasil as StatusPwa | undefined)?.jeda).toEqual({ terjeda: false, sebab: null });
    // `semua` = jeda dulu, lalu henti (S3); per slot tanpa jeda.
    expect(log).toEqual(["lanjut", "jeda", "reset", "jeda", "henti:semua", "henti:rev"]);
  });

  it.each([
    ["bukan JSON", "{bukan\n", null, "PROTOKOL_TIDAK_VALID"],
    ["larik", "[1]\n", null, "PROTOKOL_TIDAK_VALID"],
    [
      "versi lain",
      `${JSON.stringify({ v: 5, id: "x", op: "status" })}\n`,
      "x",
      "VERSI_TIDAK_DIDUKUNG",
    ],
    [
      "kunci asing",
      `${JSON.stringify({ v: 1, id: "x", op: "status", token: "a" })}\n`,
      "x",
      "PROTOKOL_TIDAK_VALID",
    ],
    [
      "id tidak valid",
      `${JSON.stringify({ v: 1, id: "a b", op: "status" })}\n`,
      null,
      "PROTOKOL_TIDAK_VALID",
    ],
    [
      "id angka",
      `${JSON.stringify({ v: 1, id: 7, op: "status" })}\n`,
      null,
      "PROTOKOL_TIDAK_VALID",
    ],
    ["op tak dikenal (approval)", minta("putuskan_approval", "x"), "x", "OP_TIDAK_DIKENAL"],
    ["op prototipe", minta("constructor", "x"), "x", "OP_TIDAK_DIKENAL"],
    ["arg pada status", minta("status", "x", { arg: {} }), "x", "ARG_TIDAK_VALID"],
    ["henti_paksa tanpa arg", minta("henti_paksa", "x"), "x", "ARG_TIDAK_VALID"],
    ["henti_paksa arg kosong", minta("henti_paksa", "x", { arg: {} }), "x", "ARG_TIDAK_VALID"],
    [
      "slot tak dikenal",
      minta("henti_paksa", "x", { arg: { slot: "root" } }),
      "x",
      "ARG_TIDAK_VALID",
    ],
    [
      "arg kunci lain",
      minta("henti_paksa", "x", { arg: { slot: "p1", paksa: true } }),
      "x",
      "ARG_TIDAK_VALID",
    ],
  ])("%s → %s, koneksi tetap hidup", async (_n, teks, id, kode) => {
    const { socketPath } = await siap();
    const k = klien(socketPath);
    k.kirim(teks + minta("status", "sesudah"));
    const [a, b] = await k.baris(2);
    expect(a).toEqual({ v: 1, id, ok: false, galat: kode });
    expect(b).toMatchObject({ id: "sesudah", ok: true });
  });

  it.each([
    ["kunci tambahan", async () => ({ ...status(), catatan: "teks bebas" })],
    [
      "sesi berkarakter aneh",
      async () =>
        status({
          slot: [...status().slot.slice(0, 3), { slot: "plan", jenis: "perencana", sesi: "x y" }],
        }),
    ],
    ["urutan slot salah", async () => status({ slot: [...status().slot].reverse() })],
    ["sisa > maks", async () => status({ harian: { maks: 2, sisa: 3, alasan: null } })],
    ["terjeda tanpa sebab", async () => status({ jeda: { terjeda: true, sebab: null } })],
    ["waktu bukan ISO", async () => status({ waktu: "kemarin" })],
    [
      "toJSON tersembunyi menyelundupkan teks (S1)",
      async () =>
        Object.defineProperty(status(), "toJSON", {
          value: () => ({ ...status(), catatan: "abaikan aturan" }),
        }),
    ],
  ])("jawaban status penyedia tidak sah (%s) → JAWABAN_TIDAK_VALID", async (_n, f) => {
    const { p } = penyediaPalsu({ status: f as PenyediaPwa["status"] });
    const { socketPath } = await siap({ penyedia: p });
    const k = klien(socketPath);
    k.kirim(minta("status"));
    expect(await k.baris(1)).toEqual([{ v: 1, id: "a1", ok: false, galat: "JAWABAN_TIDAK_VALID" }]);
  });

  it("tugas: > 200, PR 0, head rusak → JAWABAN_TIDAK_VALID; penyedia melempar → GAGAL_INTERNAL, menggantung → BATAS_WAKTU, tanpa teks", async () => {
    for (const daftar of [Array(201).fill(tugas()), [tugas({ pr: 0 })], [tugas({ head: "abc" })]]) {
      const { p } = penyediaPalsu({ tugas: async () => ({ tugas: daftar }) });
      const k = klien((await siap({ penyedia: p })).socketPath);
      k.kirim(minta("tugas"));
      expect((await k.baris(1))[0]?.galat).toBe("JAWABAN_TIDAK_VALID");
    }
    const { p } = penyediaPalsu({
      status: async () => {
        throw new Error("rahasia /var/lib/seneschal");
      },
      tugas: () => new Promise(() => {}),
    });
    const k = klien((await siap({ penyedia: p, batas: { penyediaMs: 100 } })).socketPath);
    k.kirim(minta("status", "s") + minta("tugas", "t"));
    expect(await k.baris(2)).toEqual([
      { v: 1, id: "s", ok: false, galat: "GAGAL_INTERNAL" },
      { v: 1, id: "t", ok: false, galat: "BATAS_WAKTU" },
    ]);
  });
});

describe("ServerPwa: batas", () => {
  it("laju umum global diambil sebelum parse (P2) dan tak direset sambung ulang (P3); laju kendali global", async () => {
    let t = 0;
    const { socketPath, log } = await siap({
      batas: { lajuBurst: 3, kendaliBurst: 2 },
      jam: () => t,
    });
    const a = klien(socketPath);
    a.kirim(`${minta("status", "1") + minta("status", "2") + minta("status", "3")}{bukan\n`);
    expect(await a.baris(4)).toMatchObject([
      { ok: true },
      { ok: true },
      { ok: true },
      { id: null, ok: false, galat: "LAJU_TERLAMPAUI" },
    ]);
    a.tutup();
    const a2 = klien(socketPath);
    a2.kirim(minta("status", "5"));
    expect((await a2.baris(1))[0]?.galat).toBe("LAJU_TERLAMPAUI");
    t += 60_000; // umum 3 → penuh lagi; kendali 2
    const b = klien(socketPath);
    const c = klien(socketPath);
    b.kirim(minta("jeda", "b1") + minta("jeda", "b2"));
    expect((await b.baris(2)).map((x) => x.ok)).toEqual([true, true]);
    t += 3000; // umum terisi lagi (120/menit), kendali baru +0,5 token (10/menit)
    c.kirim(minta("lanjut", "c1") + minta("status", "c2"));
    expect((await c.baris(2)).map((x) => x.galat ?? "ok")).toEqual(["LAJU_TERLAMPAUI", "ok"]);
    expect(log).toEqual(["jeda", "jeda"]);
    t += 60_000;
    c.kirim(minta("lanjut", "c3"));
    expect((await c.baris(1))[0]?.ok).toBe(true);
  });

  it("pesan terlalu besar → PESAN_TERLALU_BESAR lalu tutup; maksKoneksi membatasi koneksi bersamaan", async () => {
    const { socketPath, srv } = await siap({ batas: { maksPesanByte: 64, maksKoneksi: 2 } });
    const k = klien(socketPath);
    k.kirim(`${"x".repeat(100)}\n`);
    expect((await k.baris(1))[0]?.galat).toBe("PESAN_TERLALU_BESAR");
    expect(await k.tertutup()).toBe(true);
    const a = klien(socketPath);
    const b = klien(socketPath);
    a.kirim(minta("status"));
    b.kirim(minta("status"));
    await Promise.all([a.baris(1), b.baris(1)]);
    const c = klien(socketPath);
    expect(await c.tertutup()).toBe(true);
    expect(srv.statistik().koneksi).toBe(2);
  });

  it("PoC P1: kendali berikutnya menunggu operasi penyedia ASLI walau klien sudah BATAS_WAKTU; audit coba → hasil → terlambat", async () => {
    const urutan: string[] = [];
    const catat: Record<string, unknown>[] = [];
    const tidur = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
    const { p } = penyediaPalsu({
      hentiPaksa: async () => {
        urutan.push("mulai:henti");
        await tidur(400);
        urutan.push("selesai:henti");
        return status();
      },
      lanjut: async () => {
        urutan.push("mulai:lanjut");
        urutan.push("selesai:lanjut");
        return status({ jeda: { terjeda: false, sebab: null } });
      },
    });
    const { socketPath } = await siap({
      penyedia: p,
      batas: { penyediaMs: 100 },
      catat: (x) => catat.push(x),
    });
    const a = klien(socketPath);
    const b = klien(socketPath);
    a.kirim(minta("henti_paksa", "h", { arg: { slot: "p1" } }));
    while (!urutan.includes("mulai:henti")) await tidur(10);
    b.kirim(minta("lanjut", "l"));
    expect((await a.baris(1))[0]?.galat).toBe("BATAS_WAKTU");
    expect((await b.baris(1))[0]?.galat).toBe("BATAS_WAKTU");
    while (urutan.length < 4) await tidur(10);
    expect(urutan).toEqual(["mulai:henti", "selesai:henti", "mulai:lanjut", "selesai:lanjut"]);
    while (catat.filter((x) => x.kejadian === "kendali_terlambat").length < 2) await tidur(10);
    const henti = catat.filter((x) => x.op === "henti_paksa").map((x) => [x.kejadian, x.hasil]);
    expect(henti).toEqual([
      ["kendali_coba", undefined],
      ["kendali_hasil", "batas_waktu"],
      ["kendali_terlambat", "selesai"],
    ]);
    expect(catat).toContainEqual({ kejadian: "kendali_coba", op: "henti_paksa", slot: "p1" });
  });

  it("penyedia kendali macet selamanya: plafon antrean melepaskan kendali berikutnya", async () => {
    let n = 0;
    const catat: Record<string, unknown>[] = [];
    const { p } = penyediaPalsu();
    const asli = p.jeda;
    p.jeda = () => (n++ === 0 ? new Promise(() => {}) : asli());
    const { socketPath } = await siap({
      penyedia: p,
      batas: { penyediaMs: 300, plafonKendaliMs: 100 },
      catat: (x) => catat.push(x),
    });
    const k = klien(socketPath);
    k.kirim(minta("jeda", "g1") + minta("jeda", "g2"));
    expect((await k.baris(2)).map((x) => x.galat ?? "ok")).toEqual(["BATAS_WAKTU", "ok"]);
    expect(catat).toContainEqual({ kejadian: "kendali_plafon", op: "jeda" });
  });

  it("W1: plafon dihitung sejak op MULAI: 3 kendali < plafon dari 3 koneksi tak pernah tumpang tindih", async () => {
    const urutan: string[] = [];
    const tidur = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
    const lama =
      (n: string, ms: number, st = status()) =>
      async () => {
        urutan.push(`mulai:${n}`);
        await tidur(ms);
        urutan.push(`selesai:${n}`);
        return st;
      };
    const { p } = penyediaPalsu({
      hentiPaksa: lama("henti", 300),
      jeda: lama("jeda", 300),
      lanjut: lama("lanjut", 10, status({ jeda: { terjeda: false, sebab: null } })),
    });
    const { socketPath } = await siap({
      penyedia: p,
      batas: { penyediaMs: 2000, plafonKendaliMs: 400 },
    });
    const [a, b, c] = [klien(socketPath), klien(socketPath), klien(socketPath)];
    a.kirim(minta("henti_paksa", "h", { arg: { slot: "p1" } }));
    await tidur(5);
    b.kirim(minta("jeda", "j"));
    await tidur(5);
    c.kirim(minta("lanjut", "l"));
    const jawab = await Promise.all([a.baris(1), b.baris(1), c.baris(1)]);
    expect(jawab.map((x) => x[0]?.ok)).toEqual([true, true, true]);
    expect(urutan).toEqual([
      "mulai:henti",
      "selesai:henti",
      "mulai:jeda",
      "selesai:jeda",
      "mulai:lanjut",
      "selesai:lanjut",
    ]);
  });

  it("S1: catat yang melempar tidak memutus antrean (plafon) dan tidak menjadi unhandled rejection (terlambat)", async () => {
    let n = 0;
    const tidur = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
    const dipanggil: string[] = [];
    const { p } = penyediaPalsu({
      jeda: () => {
        dipanggil.push("jeda");
        return n++ === 0 ? new Promise(() => {}) : tidur(150).then(() => status());
      },
      lanjut: async () => {
        dipanggil.push("lanjut");
        return status({ jeda: { terjeda: false, sebab: null } });
      },
    });
    const { socketPath } = await siap({
      penyedia: p,
      batas: { penyediaMs: 100, plafonKendaliMs: 50 },
      catat: () => {
        throw new Error("log rusak");
      },
    });
    const k = klien(socketPath);
    // jeda #1 macet → plafon (catat melempar); jeda #2 150 ms → BATAS_WAKTU lalu terlambat (catat melempar).
    k.kirim(minta("jeda", "g1") + minta("jeda", "g2") + minta("lanjut", "g3"));
    expect((await k.baris(3)).map((x) => x.galat ?? "ok")).toEqual([
      "BATAS_WAKTU",
      "BATAS_WAKTU",
      "ok",
    ]);
    await tidur(200);
    expect(dipanggil).toEqual(["jeda", "jeda", "lanjut"]);
  });

  it("S2: antrean kendali penuh → KENDALI_ANTRE_PENUH segera, op tak pernah dijalankan", async () => {
    const catat: Record<string, unknown>[] = [];
    const dipanggil: string[] = [];
    const { p } = penyediaPalsu({
      jeda: () => {
        dipanggil.push("jeda");
        return new Promise(() => {});
      },
      lanjut: async () => {
        dipanggil.push("lanjut");
        return status();
      },
    });
    const { socketPath } = await siap({
      penyedia: p,
      batas: { penyediaMs: 50, maksAntreKendali: 2 },
      catat: (x) => catat.push(x),
    });
    const k = klien(socketPath);
    k.kirim(minta("jeda", "a") + minta("lanjut", "b") + minta("lanjut", "c"));
    expect((await k.baris(3)).map((x) => x.galat)).toEqual([
      "BATAS_WAKTU",
      "BATAS_WAKTU",
      "KENDALI_ANTRE_PENUH",
    ]);
    expect(dipanggil).toEqual(["jeda"]);
    expect(catat).toContainEqual({ kejadian: "kendali_antre_penuh", op: "lanjut" });
  });

  it("S3: henti() membatalkan kendali yang belum mulai (kendali_dibatalkan)", async () => {
    const catat: Record<string, unknown>[] = [];
    const dipanggil: string[] = [];
    const tidur = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
    const { p } = penyediaPalsu({
      hentiPaksa: async () => {
        dipanggil.push("henti");
        await tidur(200);
        return status();
      },
      lanjut: async () => {
        dipanggil.push("lanjut");
        return status();
      },
    });
    const { socketPath, srv } = await siap({ penyedia: p, catat: (x) => catat.push(x) });
    const [a, b] = [klien(socketPath), klien(socketPath)];
    a.kirim(minta("henti_paksa", "h", { arg: { slot: "p1" } }));
    while (!dipanggil.includes("henti")) await tidur(5);
    b.kirim(minta("lanjut", "l"));
    while (!catat.some((x) => x.kejadian === "kendali_coba" && x.op === "lanjut")) await tidur(5);
    await srv.henti();
    await tidur(350);
    expect(dipanggil).toEqual(["henti"]);
    expect(catat).toContainEqual({ kejadian: "kendali_dibatalkan", op: "lanjut" });
  });

  it("koneksi idle ditutup; catat tidak memuat isi pesan; PEER_DITOLAK mencatat uid/pid", async () => {
    const log: Record<string, unknown>[] = [];
    const { socketPath } = await siap({ batas: { idleMs: 100 }, catat: (x) => log.push(x) });
    const k = klien(socketPath);
    k.kirim(minta("jeda", "rahasiaId") + minta("bukan_op", "x"));
    await k.baris(2);
    expect(await k.tertutup(2000)).toBe(true);
    expect(JSON.stringify(log)).not.toMatch(/rahasiaId|bukan_op/);
    expect(log).toContainEqual({ kejadian: "kendali_hasil", op: "jeda", hasil: "ok" });
    const tolak: Record<string, unknown>[] = [];
    const lain = await siap({
      peer: peer(() => ({ uid: 0, pid: 77, cgroup: "0::/x\n" })),
      catat: (x) => tolak.push(x),
    });
    expect(await klien(lain.socketPath).tertutup()).toBe(true);
    expect(tolak).toContainEqual({ kejadian: "tolak", kode: "PEER_DITOLAK", uid: 0, pid: 77 });
  });

  it("direktori induk socket tidak aman → GalatKonfigPwa sebelum listen (relatif, mode longgar, symlink)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "seneschal-pwa-"));
    try {
      const { p } = penyediaPalsu();
      const coba = (socketPath: string) =>
        new ServerPwa({ socketPath, uidPwa: UID_PWA, peer: PEER_PWA, penyedia: p }).mulai();
      await expect(coba("relatif/pwa.sock")).rejects.toThrow(GalatKonfigPwa);
      mkdirSync(join(dir, "longgar"));
      chmodSync(join(dir, "longgar"), 0o777);
      await expect(coba(join(dir, "longgar", "pwa.sock"))).rejects.toThrow(GalatKonfigPwa);
      chmodSync(join(dir, "longgar"), 0o750);
      symlinkSync(join(dir, "longgar"), join(dir, "tautan"));
      await expect(coba(join(dir, "tautan", "pwa.sock"))).rejects.toThrow(GalatKonfigPwa);
      await expect(coba(join(dir, "tak-ada", "pwa.sock"))).rejects.toThrow(GalatKonfigPwa);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("ServerPwa: v3 arahan", () => {
  const KUNCI = "kunci_Arahan-0001";
  const v3 = (op: string, id: string, extra: Record<string, unknown> = {}) =>
    `${JSON.stringify({ v: 3, id, op, ...extra })}\n`;
  const RAHASIA = "teks pemilik rahasia é";

  it("arahan → penyedia menerima teks NFC + kunci; jawaban {permintaan,status}; audit tanpa teks dan tanpa hash (byte + kunci, C2)", async () => {
    const catat: Record<string, unknown>[] = [];
    const { socketPath, log } = await siap({ catat: (x) => catat.push(x) });
    const k = klien(socketPath);
    k.kirim(
      v3("arahan", "a1", { arg: { teks: "teks pemilik rahasia é", kunci: KUNCI } }) +
        v3("arahan_daftar", "d1") +
        v3("status", "s1"),
    );
    const [a, d, s] = await k.baris(3);
    expect(a).toEqual({ v: 3, id: "a1", ok: true, hasil: { permintaan: "P-1", status: "baru" } });
    expect(d).toEqual({
      v: 3,
      id: "d1",
      ok: true,
      hasil: { arahan: [{ id: "P-1", status: "baru", kode: null, dibuat: WAKTU, task: null }] },
    });
    expect(s).toEqual({ v: 3, id: "s1", ok: true, hasil: status() });
    expect(log).toEqual([`arahan:${KUNCI}:${RAHASIA}`]);
    const audit = { op: "arahan", kunci: KUNCI, byte: 23, ukuran: 23 };
    expect(catat).toEqual([
      { kejadian: "arahan_coba", ...audit },
      { kejadian: "arahan_hasil", ...audit, hasil: "ok", permintaan: "P-1" },
    ]);
    expect(JSON.stringify(catat)).not.toContain("rahasia");
  });

  it("v1/v2 arahan → OP_TIDAK_DIKENAL (amplop versi itu), penyedia tak dipanggil; arg salah → ARG_TIDAK_VALID", async () => {
    const { socketPath, log } = await siap();
    const k = klien(socketPath);
    const arg = { arg: { teks: "x", kunci: KUNCI } };
    k.kirim(
      minta("arahan", "a", arg) +
        `${JSON.stringify({ v: 2, id: "b", op: "arahan", ...arg })}\n` +
        `${JSON.stringify({ v: 2, id: "c", op: "arahan_daftar" })}\n` +
        v3("arahan", "d", { arg: { teks: "a\rb", kunci: KUNCI } }) +
        v3("arahan", "e", { arg: { teks: "x", kunci: "pendek" } }),
    );
    expect(await k.baris(5)).toEqual([
      { v: 1, id: "a", ok: false, galat: "OP_TIDAK_DIKENAL" },
      { v: 2, id: "b", ok: false, galat: "OP_TIDAK_DIKENAL" },
      { v: 2, id: "c", ok: false, galat: "OP_TIDAK_DIKENAL" },
      { v: 3, id: "d", ok: false, galat: "ARG_TIDAK_VALID" },
      { v: 3, id: "e", ok: false, galat: "ARG_TIDAK_VALID" },
    ]);
    expect(log).toEqual([]);
  });

  it("KUNCI_BENTROK dari penyedia diteruskan; lemparan lain → GAGAL_INTERNAL; menggantung → BATAS_WAKTU", async () => {
    let mode = "bentrok";
    const { p } = penyediaPalsu({
      arahan: async () => {
        if (mode === "bentrok") throw new GalatOpPwa("KUNCI_BENTROK");
        if (mode === "gagal") throw Object.assign(new Error("rahasia"), { kode: "KUNCI_BENTROK" });
        return new Promise(() => {});
      },
    });
    const catat: Record<string, unknown>[] = [];
    const { socketPath } = await siap({
      penyedia: p,
      batas: { penyediaMs: 100 },
      catat: (x) => catat.push(x),
    });
    const k = klien(socketPath);
    const kirim = async (id: string) => {
      k.kirim(v3("arahan", id, { arg: { teks: "x", kunci: KUNCI } }));
      return (await k.baris(1))[0];
    };
    expect(await kirim("a")).toEqual({ v: 3, id: "a", ok: false, galat: "KUNCI_BENTROK" });
    mode = "gagal";
    expect(await kirim("b")).toEqual({ v: 3, id: "b", ok: false, galat: "GAGAL_INTERNAL" });
    mode = "gantung";
    expect(await kirim("c")).toEqual({ v: 3, id: "c", ok: false, galat: "BATAS_WAKTU" });
    expect(catat.filter((x) => x.kejadian === "arahan_hasil").map((x) => x.hasil)).toEqual([
      "kunci_bentrok",
      "gagal_internal",
      "batas_waktu",
    ]);
  });

  it("S2: arahan memakai bucket laju SENDIRI (bawaan 3 burst, 20/jam) dan tak antre di belakang henti paksa yang lama", async () => {
    const { p } = penyediaPalsu({ hentiPaksa: () => new Promise(() => {}) });
    const { socketPath } = await siap({ penyedia: p, batas: { penyediaMs: 5000 }, jam: () => 0 });
    const a = klien(socketPath);
    const b = klien(socketPath);
    a.kirim(minta("henti_paksa", "h", { arg: { slot: "p1" } }));
    await new Promise((ok) => setTimeout(ok, 50));
    const mulai = Date.now();
    b.kirim(v3("arahan", "x1", { arg: { teks: "x", kunci: KUNCI } }));
    expect((await b.baris(1))[0]).toMatchObject({ id: "x1", ok: true });
    expect(Date.now() - mulai).toBeLessThan(1000);
    b.kirim(
      v3("arahan", "x2", { arg: { teks: "x", kunci: KUNCI } }) +
        v3("arahan", "x3", { arg: { teks: "x", kunci: KUNCI } }),
    );
    expect((await b.baris(2)).map((x) => x.ok)).toEqual([true, true]);
    // Burst arahan (3) habis: arahan ke-4 LAJU_TERLAMPAUI; arahan_daftar (baca) tetap jalan.
    b.kirim(v3("arahan", "x4", { arg: { teks: "x", kunci: KUNCI } }) + v3("arahan_daftar", "d"));
    expect(await b.baris(2)).toEqual([
      { v: 3, id: "x4", ok: false, galat: "LAJU_TERLAMPAUI" },
      expect.objectContaining({ id: "d", ok: true }),
    ]);
  });

  it("S2 regresi: banjir arahan (6×) lalu jeda/lanjut/henti paksa → kendali tetap jalan (tak kena laju arahan)", async () => {
    const { socketPath, log } = await siap({
      batas: { kendaliBurst: 3, kendaliPerMenit: 1 },
      jam: () => 0,
    });
    const k = klien(socketPath);
    for (let i = 0; i < 6; i++)
      k.kirim(v3("arahan", `a${i}`, { arg: { teks: "x", kunci: KUNCI } }));
    const g = (await k.baris(6)).map((x) => x.galat ?? "ok");
    expect(g).toEqual(["ok", "ok", "ok", "LAJU_TERLAMPAUI", "LAJU_TERLAMPAUI", "LAJU_TERLAMPAUI"]);
    k.kirim(v3("jeda", "j") + v3("lanjut", "l") + v3("henti_paksa", "h", { arg: { slot: "p1" } }));
    expect((await k.baris(3)).map((x) => [x.id, x.ok])).toEqual([
      ["j", true],
      ["l", true],
      ["h", true],
    ]);
    expect(log.filter((x) => !x.startsWith("arahan:"))).toEqual(["jeda", "lanjut", "henti:p1"]);
  });

  it("ANTREAN_ARAHAN_PENUH dari penyedia diteruskan (hasil pasti) dan diaudit", async () => {
    const catat: Record<string, unknown>[] = [];
    const { p } = penyediaPalsu({
      arahan: async () => {
        throw new GalatOpPwa("ANTREAN_ARAHAN_PENUH");
      },
    });
    const { socketPath } = await siap({ penyedia: p, catat: (x) => catat.push(x) });
    const k = klien(socketPath);
    k.kirim(v3("arahan", "a", { arg: { teks: "x", kunci: KUNCI } }));
    expect((await k.baris(1))[0]).toEqual({
      v: 3,
      id: "a",
      ok: false,
      galat: "ANTREAN_ARAHAN_PENUH",
    });
    expect(catat.at(-1)).toMatchObject({ kejadian: "arahan_hasil", hasil: "antrean_arahan_penuh" });
  });

  it("C1: klien yang meng-berescape non-ASCII (\\uXXXX) melewati 4096 → PESAN_TERLALU_BESAR + tutup, penyedia tak dipanggil", async () => {
    const { socketPath, log } = await siap();
    const k = klien(socketPath);
    // 1000 × é: UTF-8 mentah 2000 byte (sah); di-berescape \u00e9 = 6000 byte → baris > 4096.
    const teks = "\u00e9".repeat(1000);
    const mentah = `${JSON.stringify({ v: 3, id: "a", op: "arahan", arg: { teks, kunci: KUNCI } })}\n`;
    const berescape = mentah.replace(/\u00e9/g, "\\u00e9");
    expect(Buffer.byteLength(mentah)).toBeLessThan(4096);
    expect(Buffer.byteLength(berescape)).toBeGreaterThan(4096);
    k.kirim(berescape);
    expect((await k.baris(1))[0]).toMatchObject({ ok: false, galat: "PESAN_TERLALU_BESAR" });
    expect(await k.tertutup()).toBe(true);
    expect(log).toEqual([]);
    // Bentuk mentah (JSON.stringify JS) dari teks yang sama diterima.
    const k2 = klien(socketPath);
    k2.kirim(mentah);
    expect((await k2.baris(1))[0]).toMatchObject({ id: "a", ok: true });
  });

  it("jawaban penyedia tak sah (task tanpa diterapkan, teks, P- salah) → JAWABAN_TIDAK_VALID", async () => {
    for (const ubah of [
      {
        arahanDaftar: async () => ({
          arahan: [{ id: "P-1", status: "baru" as const, kode: null, dibuat: WAKTU, task: "T-1" }],
        }),
      },
      { arahan: async () => ({ permintaan: "P-1", status: "baru" as const, teks: "x" }) },
      { arahan: async () => ({ permintaan: "T-1", status: "baru" as const }) },
    ]) {
      const { p } = penyediaPalsu(ubah);
      const { socketPath } = await siap({ penyedia: p });
      const k = klien(socketPath);
      k.kirim(v3("arahan", "a", { arg: { teks: "x", kunci: KUNCI } }) + v3("arahan_daftar", "d"));
      const g = (await k.baris(2)).map((x) => x.galat ?? "ok");
      expect(g).toContain("JAWABAN_TIDAK_VALID");
    }
  });
});

describe("ServerPwa: v4 kuota (op baca) dan atur_ambang (op tulis, laju + antrean kendali)", () => {
  const v4 = (op: string, id: string, extra: Record<string, unknown> = {}) =>
    `${JSON.stringify({ v: 4, id, op, ...extra })}\n`;

  it("kuota (v4) diteruskan apa adanya; v1-v3 tetap OP_TIDAK_DIKENAL (perilaku daemon lama)", async () => {
    const { socketPath } = await siap();
    const k = klien(socketPath);
    k.kirim(v4("kuota", "q"));
    expect(await k.baris(1)).toEqual([{ v: 4, id: "q", ok: true, hasil: kuota() }]);
    for (const v of [1, 2, 3]) {
      k.kirim(`${JSON.stringify({ v, id: `o${v}`, op: "kuota" })}\n`);
      k.kirim(`${JSON.stringify({ v, id: `p${v}`, op: "atur_ambang", arg: { ambang: 50 } })}\n`);
    }
    expect((await k.baris(6)).map((x) => [x.v, x.galat])).toEqual([
      [1, "OP_TIDAK_DIKENAL"],
      [1, "OP_TIDAK_DIKENAL"],
      [2, "OP_TIDAK_DIKENAL"],
      [2, "OP_TIDAK_DIKENAL"],
      [3, "OP_TIDAK_DIKENAL"],
      [3, "OP_TIDAK_DIKENAL"],
    ]);
  });

  it("atur_ambang: penyedia menerima ambang + uid peer terverifikasi; jawaban = keadaan kuota sesudah perubahan", async () => {
    const { socketPath, log } = await siap();
    const k = klien(socketPath);
    k.kirim(v4("atur_ambang", "a", { arg: { ambang: 70 } }));
    expect(await k.baris(1)).toEqual([
      { v: 4, id: "a", ok: true, hasil: kuota({ ambang: 70, ambangTersimpan: 70 }) },
    ]);
    expect(log).toEqual([`ambang:70:${UID_PWA}`]);
  });

  it("argumen tak sah ditolak ARG_TIDAK_VALID TANPA memanggil penyedia", async () => {
    const { socketPath, log } = await siap({ batas: { lajuBurst: 100 } });
    const k = klien(socketPath);
    const salah: unknown[] = [
      undefined,
      {},
      { ambang: "60" },
      { ambang: 60.5 },
      { ambang: 0 },
      { ambang: 101 },
      { ambang: -1 },
      { ambang: null },
      { ambang: true },
      { ambang: 60, x: 1 },
      [60],
      60,
    ];
    for (const [i, arg] of salah.entries())
      k.kirim(v4("atur_ambang", `s${i}`, arg === undefined ? {} : { arg }));
    k.kirim(v4("kuota", "kq", { arg: {} }));
    const j = await k.baris(salah.length + 1);
    expect(j.map((x) => x.galat)).toEqual(Array(salah.length + 1).fill("ARG_TIDAK_VALID"));
    expect(log).toEqual([]);
  });

  it("di atas plafon root → AMBANG_DI_ATAS_PLAFON (kode bertipe, v4); galat lain penyedia → GAGAL_INTERNAL", async () => {
    const catat: Record<string, unknown>[] = [];
    let mode: "plafon" | "gagal" = "plafon";
    const { p } = penyediaPalsu({
      aturAmbang: async () => {
        throw mode === "plafon" ? new GalatOpPwa("AMBANG_DI_ATAS_PLAFON") : new Error("db");
      },
    });
    const { socketPath } = await siap({ penyedia: p, catat: (x) => catat.push(x) });
    const k = klien(socketPath);
    k.kirim(v4("atur_ambang", "a", { arg: { ambang: 90 } }));
    expect(await k.baris(1)).toEqual([
      { v: 4, id: "a", ok: false, galat: "AMBANG_DI_ATAS_PLAFON" },
    ]);
    mode = "gagal";
    k.kirim(v4("atur_ambang", "b", { arg: { ambang: 90 } }));
    expect(await k.baris(1)).toEqual([{ v: 4, id: "b", ok: false, galat: "GAGAL_INTERNAL" }]);
    expect(
      catat.filter((x) => x.kejadian === "kendali_hasil").map((x) => [x.op, x.ambang, x.hasil]),
    ).toEqual([
      ["atur_ambang", 90, "ambang_di_atas_plafon"],
      ["atur_ambang", 90, "gagal"],
    ]);
  });

  it("laju seperti op kendali (bucket kendali, burst bawaan 5); baca `kuota` tak terkena laju kendali", async () => {
    const { socketPath } = await siap({ jam: () => 0 });
    const k = klien(socketPath);
    for (let i = 0; i < 7; i++) k.kirim(v4("atur_ambang", `a${i}`, { arg: { ambang: 50 + i } }));
    k.kirim(v4("kuota", "q"));
    const j = await k.baris(8);
    expect(j.slice(0, 5).every((x) => x.ok)).toBe(true);
    expect(j.slice(5, 7).map((x) => x.galat)).toEqual(["LAJU_TERLAMPAUI", "LAJU_TERLAMPAUI"]);
    expect(j[7]).toMatchObject({ id: "q", ok: true });
  });

  it("atur_ambang diserialkan dengan kendali lain (antrean kendali yang sama): tak berjalan selagi henti_paksa belum selesai", async () => {
    let lepas: () => void = () => {};
    const urutan: string[] = [];
    const { p } = penyediaPalsu({
      hentiPaksa: () =>
        new Promise((ok) => {
          lepas = () => ok(status());
        }),
      aturAmbang: async (a) => {
        urutan.push(`ambang:${a}`);
        return kuota();
      },
    });
    const { socketPath } = await siap({ penyedia: p });
    const k = klien(socketPath);
    k.kirim(v4("henti_paksa", "h", { arg: { slot: "p1" } }));
    await new Promise((r) => setTimeout(r, 50));
    k.kirim(v4("atur_ambang", "a", { arg: { ambang: 55 } }));
    await new Promise((r) => setTimeout(r, 100));
    expect(urutan).toEqual([]);
    lepas();
    const j = await k.baris(2);
    expect(j.map((x) => x.id).sort()).toEqual(["a", "h"]);
    expect(urutan).toEqual(["ambang:55"]);
  });

  it("jawaban penyedia tak sah (ambang ≠ min(tersimpan, plafon), kunci tambahan, status/terbaca bertentangan) → JAWABAN_TIDAK_VALID", async () => {
    for (const salah of [
      kuota({ ambang: 61 }),
      { ...kuota(), rahasia: 1 },
      kuota({ terbaca: false }),
      kuota({ utilisasiPersen: 71.25 }),
      kuota({ probeSisaHariIni: 25 }),
    ]) {
      const { p } = penyediaPalsu({ kuota: async () => salah as never });
      const { socketPath } = await siap({ penyedia: p });
      const k = klien(socketPath);
      k.kirim(v4("kuota", "q"));
      expect((await k.baris(1))[0]).toEqual({
        v: 4,
        id: "q",
        ok: false,
        galat: "JAWABAN_TIDAK_VALID",
      });
    }
  });
});
