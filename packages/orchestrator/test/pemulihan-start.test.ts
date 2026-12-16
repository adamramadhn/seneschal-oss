import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  alarmJournal,
  alarmStatusBaru,
  bukaStatusDaemon,
  GalatStatus,
  type ItemAntrean,
  KODE_STATUS_BARU,
  type KonfigRekonsiliasiStart,
  kunciInstansDaemon,
  NAMA_KUNCI_INSTANS,
  NAMA_PENANDA_ALARM_STATUS,
  rekonsiliasiStart,
  type StatusDaemon,
} from "../src/index.js";
import { dirSementara, hapusDirSementara } from "./sementara.js";

// biome-ignore lint/suspicious/noExplicitAny: palsu
type Apa = any;

const REPO = "adamramadhn/seneschal-oss";
const sibuk = () => new GalatStatus("STATUS_SQL_GAGAL", "dikunci", true);
const palsuStatus = { dibuatBaru: false } as unknown as StatusDaemon;

afterAll(hapusDirSementara);

describe("bukaStatusDaemon (review #80): BUSY diulang dengan backoff, galat lain langsung", () => {
  const jalankan = (galat: unknown[], o: Apa = {}) => {
    const tidur: number[] = [];
    let n = 0;
    const p = bukaStatusDaemon({
      dir: "/x",
      tidur: async (ms) => void tidur.push(ms),
      buka: () => {
        const g = galat[n++];
        if (g) throw g;
        return palsuStatus;
      },
      ...o,
    });
    return { p, tidur, panggil: () => n };
  };

  it("terbuka di percobaan pertama → tanpa jeda", async () => {
    const j = jalankan([]);
    expect(await j.p).toBe(palsuStatus);
    expect(j.tidur).toEqual([]);
  });

  it("sibuk dua kali lalu terbuka → jeda 1 dtk, 2 dtk", async () => {
    const j = jalankan([sibuk(), sibuk()]);
    expect(await j.p).toBe(palsuStatus);
    expect(j.tidur).toEqual([1000, 2000]);
    expect(j.panggil()).toBe(3);
  });

  it("sibuk terus → melempar galat sibuk sesudah maksCoba; jeda dibatasi jedaMaksMs", async () => {
    const j = jalankan(Array.from({ length: 9 }, sibuk), { maksCoba: 5, jedaMaksMs: 2500 });
    await expect(j.p).rejects.toMatchObject({ kode: "STATUS_SQL_GAGAL", sibuk: true });
    expect(j.tidur).toEqual([1000, 2000, 2500, 2500]);
    expect(j.panggil()).toBe(5);
  });

  it.each([
    ["versi tak dikenal", new GalatStatus("STATUS_VERSI_TAK_DIKENAL", "x")],
    ["tak terbuka", new GalatStatus("STATUS_TAK_TERBUKA", "x")],
    ["SQL gagal bukan sibuk", new GalatStatus("STATUS_SQL_GAGAL", "x", false)],
    ["galat asing", new Error("x")],
  ])("%s → dilempar seketika, tanpa ulang", async (_, g) => {
    const j = jalankan([g]);
    await expect(j.p).rejects.toBe(g);
    expect(j.tidur).toEqual([]);
    expect(j.panggil()).toBe(1);
  });

  it.each([
    ["maksCoba 0", { maksCoba: 0 }],
    ["maksCoba NaN", { maksCoba: Number.NaN }],
    ["jedaAwal 0", { jedaAwalMs: 0 }],
    ["jedaMaks < jedaAwal", { jedaAwalMs: 5000, jedaMaksMs: 1000 }],
  ])("opsi tak sah (%s) → STATUS_MASUKAN_TIDAK_VALID, buka tak dipanggil", async (_, o) => {
    const j = jalankan([], o);
    await expect(j.p).rejects.toMatchObject({ kode: "STATUS_MASUKAN_TIDAK_VALID" });
    expect(j.panggil()).toBe(0);
  });

  it("bawaan = StatusDaemon.buka asli: berkas baru → dibuatBaru, dibuka ulang → tidak", async () => {
    const dir = dirSementara("seneschal-pulih-");
    const a = await bukaStatusDaemon({ dir });
    expect(a.dibuatBaru).toBe(true);
    a.tutup();
    const b = await bukaStatusDaemon({ dir });
    expect(b.dibuatBaru).toBe(false);
    b.tutup();
  });
});

describe("alarmStatusBaru (§6.2, M5a2-7): DB status hilang/baru → alarm per repo", () => {
  const dir = () => dirSementara("seneschal-alarm-");
  const penanda = (d: string) => join(d, NAMA_PENANDA_ALARM_STATUS);
  const pencatat = () => {
    const a: Apa[] = [];
    return { a, alarm: { kirim: async (x: Apa) => void a.push(x) } };
  };

  it("tidak baru, tanpa penanda → tanpa alarm", async () => {
    const { a, alarm } = pencatat();
    expect(await alarmStatusBaru({ dibuatBaru: false }, dir(), [REPO], alarm)).toEqual({
      perlu: false,
      gagal: 0,
      penandaGagal: false,
    });
    expect(a).toEqual([]);
  });

  it("baru → satu alarm pasca-merge per repo; semua terkirim → penanda dihapus", async () => {
    const d = dir();
    const { a, alarm } = pencatat();
    expect(await alarmStatusBaru({ dibuatBaru: true }, d, ["a/b", "c/d"], alarm)).toEqual({
      perlu: true,
      gagal: 0,
      penandaGagal: false,
    });
    expect(a).toEqual([
      { repo: "a/b", task: "-", kode: KODE_STATUS_BARU, pascaMerge: true },
      { repo: "c/d", task: "-", kode: KODE_STATUS_BARU, pascaMerge: true },
    ]);
    expect(existsSync(penanda(d))).toBe(false);
  });

  it("review #98 S3: alarm gagal → gagal dihitung, penanda 0600 tetap; start berikutnya kirim ulang", async () => {
    const d = dir();
    const a: Apa[] = [];
    const r = await alarmStatusBaru({ dibuatBaru: true }, d, ["a/b", "c/d"], {
      kirim: async (x) => {
        a.push(x);
        if (x.repo === "a/b") throw new Error("push mati");
      },
    });
    expect(r).toEqual({ perlu: true, gagal: 1, penandaGagal: false });
    expect(a).toHaveLength(2);
    expect(statSync(penanda(d)).mode & 0o777).toBe(0o600);
    // Pembukaan berikutnya: dibuatBaru false, tetapi penanda masih ada → alarm dikirim ulang.
    const { a: a2, alarm } = pencatat();
    expect(await alarmStatusBaru({ dibuatBaru: false }, d, ["a/b"], alarm)).toEqual({
      perlu: true,
      gagal: 0,
      penandaGagal: false,
    });
    expect(a2).toHaveLength(1);
    expect(existsSync(penanda(d))).toBe(false);
    expect((await alarmStatusBaru({ dibuatBaru: false }, d, ["a/b"], alarm)).perlu).toBe(false);
  });

  it("penanda berupa symlink → tidak diikuti/dibuat lewat symlink, tak dianggap tertunda", async () => {
    const d = dir();
    // Sasaran ADA: symlink tak boleh dihitung sebagai penanda (lstat, bukan exists) atau ditulis.
    const sasaran = join(dir(), "luar");
    writeFileSync(sasaran, "asli");
    symlinkSync(sasaran, penanda(d));
    const { a, alarm } = pencatat();
    expect(await alarmStatusBaru({ dibuatBaru: false }, d, [REPO], alarm)).toEqual({
      perlu: false,
      gagal: 0,
      penandaGagal: false,
    });
    // Status baru tetapi penanda tak bisa dibuat (symlink) → alarm tetap dikirim, penandaGagal dilaporkan.
    expect(await alarmStatusBaru({ dibuatBaru: true }, d, [REPO], alarm)).toEqual({
      perlu: true,
      gagal: 0,
      penandaGagal: true,
    });
    expect(a).toHaveLength(1);
    expect(readFileSync(sasaran, "utf8")).toBe("asli");
  });

  it("review #98 r2: crash sesudah skema dibuat, sebelum alarm → start berikutnya tetap mengirim", async () => {
    const d = dir();
    const s1 = await bukaStatusDaemon({ dir: d });
    expect(s1.dibuatBaru).toBe(true);
    expect(existsSync(penanda(d))).toBe(true);
    s1.tutup(); // "crash": alarmStatusBaru tak pernah dipanggil
    const s2 = await bukaStatusDaemon({ dir: d });
    expect(s2.dibuatBaru).toBe(false);
    const { a, alarm } = pencatat();
    expect(await alarmStatusBaru(s2, d, [REPO], alarm)).toEqual({
      perlu: true,
      gagal: 0,
      penandaGagal: false,
    });
    expect(a).toHaveLength(1);
    expect(existsSync(penanda(d))).toBe(false);
    s2.tutup();
    // Status yang sudah ada tak membuat penanda lagi.
    (await bukaStatusDaemon({ dir: d })).tutup();
    expect(existsSync(penanda(d))).toBe(false);
  });

  it("review #98 r2: DB belum ada → penanda dibuat SEBELUM buka (buka gagal pun penanda tetap)", async () => {
    const d = dir();
    const g = new GalatStatus("STATUS_TAK_TERBUKA", "x");
    await expect(
      bukaStatusDaemon({
        dir: d,
        buka: () => {
          expect(existsSync(penanda(d))).toBe(true);
          throw g;
        },
      }),
    ).rejects.toBe(g);
    expect(existsSync(penanda(d))).toBe(true);
  });

  it("berkas DB kosong sisa crash (skema belum dibuat) → dibuatBaru → penanda dibuat sesudah buka", async () => {
    const d = dir();
    writeFileSync(join(d, "daemon.sqlite"), "", { mode: 0o600 });
    const s = await bukaStatusDaemon({ dir: d });
    expect(s.dibuatBaru).toBe(true);
    expect(existsSync(penanda(d))).toBe(true);
    s.tutup();
  });

  it("direktori status tak sah → tak ada penanda yang ditulis", async () => {
    const d = dir();
    chmodSync(d, 0o755);
    const g = new GalatStatus("STATUS_TAK_TERBUKA", "x");
    await expect(
      bukaStatusDaemon({
        dir: d,
        buka: () => {
          throw g;
        },
      }),
    ).rejects.toBe(g);
    expect(existsSync(penanda(d))).toBe(false);
  });

  it("nilai dibuatBaru bukan true (truthy) → tidak dianggap baru", async () => {
    const { a, alarm } = pencatat();
    await alarmStatusBaru({ dibuatBaru: 1 as Apa }, dir(), [REPO], alarm);
    expect(a).toEqual([]);
  });

  it("lewat alarmJournal: kode tetap, task penanda dicatat `?` (C2)", async () => {
    const log: Apa[] = [];
    await alarmStatusBaru(
      { dibuatBaru: true },
      dir(),
      [REPO],
      alarmJournal((k) => log.push(k)),
    );
    expect(log).toEqual([
      { kejadian: "alarm", repo: REPO, task: "?", kode: KODE_STATUS_BARU, pascaMerge: true },
    ]);
  });
});

describe("kunciInstansDaemon (review #98 S1): satu daemon per direktori status", () => {
  const dir = () => dirSementara("seneschal-instans-");

  it("kedua (proses sama) → DAEMON_SUDAH_BERJALAN; sesudah lepas → bisa diambil; tanpa -journal", () => {
    const d = dir();
    const a = kunciInstansDaemon(d);
    expect(statSync(join(d, NAMA_KUNCI_INSTANS)).mode & 0o777).toBe(0o600);
    expect(() => kunciInstansDaemon(d)).toThrow(
      expect.objectContaining({ kode: "DAEMON_SUDAH_BERJALAN" }),
    );
    expect(existsSync(join(d, `${NAMA_KUNCI_INSTANS}-journal`))).toBe(false);
    a.lepas();
    a.lepas();
    kunciInstansDaemon(d).lepas();
  });

  it("lintas proses: anak memegang kunci → induk ditolak; anak mati → kunci lepas", async () => {
    const d = dir();
    // Review #98 S1 r2: anak TIDAK menyimpan objek balikan lalu memaksa GC; kunci tetap dipegang.
    const kode = [
      `const m = await import(${JSON.stringify(join(import.meta.dirname, "../src/pemulihan/instans.ts"))});`,
      `m.kunciInstansDaemon(${JSON.stringify(d)});`,
      "for (let i = 0; i < 3; i++) { globalThis.gc(); await new Promise((r) => setTimeout(r, 50)); }",
      'process.stdout.write("pegang\\n");',
      "setInterval(() => {}, 1000);",
    ].join("\n");
    const anak = spawn(
      process.execPath,
      ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", kode],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    try {
      await new Promise<void>((ok, gagal) => {
        anak.stdout.on("data", (b: Buffer) => b.toString().includes("pegang") && ok());
        anak.on("exit", () => gagal(new Error("anak keluar")));
      });
      expect(() => kunciInstansDaemon(d)).toThrow(
        expect.objectContaining({ kode: "DAEMON_SUDAH_BERJALAN" }),
      );
    } finally {
      anak.kill("SIGKILL");
      await new Promise((ok) => anak.once("exit", ok));
    }
    kunciInstansDaemon(d).lepas();
  }, 20_000);

  it.each([
    ["direktori relatif", () => "rel/dir"],
    [
      "direktori longgar",
      () => {
        const d = dir();
        chmodSync(d, 0o755);
        return d;
      },
    ],
    [
      "berkas kunci longgar",
      () => {
        const d = dir();
        writeFileSync(join(d, NAMA_KUNCI_INSTANS), "", { mode: 0o644 });
        chmodSync(join(d, NAMA_KUNCI_INSTANS), 0o644);
        return d;
      },
    ],
    [
      "berkas kunci symlink",
      () => {
        const d = dir();
        symlinkSync(join(dir(), "x"), join(d, NAMA_KUNCI_INSTANS));
        return d;
      },
    ],
    [
      "berkas kunci hardlink",
      () => {
        const d = dir();
        writeFileSync(join(d, NAMA_KUNCI_INSTANS), "", { mode: 0o600 });
        linkSync(join(d, NAMA_KUNCI_INSTANS), join(d, "lain"));
        return d;
      },
    ],
    [
      "berkas kunci direktori",
      () => {
        const d = dir();
        mkdirSync(join(d, NAMA_KUNCI_INSTANS));
        return d;
      },
    ],
    [
      "berkas kunci bukan SQLite",
      () => {
        const d = dir();
        writeFileSync(join(d, NAMA_KUNCI_INSTANS), "bukan basis data ".repeat(64), { mode: 0o600 });
        return d;
      },
    ],
  ] as [string, () => string][])("%s → KUNCI_INSTANS_TIDAK_VALID", (_, buat) => {
    expect(() => kunciInstansDaemon(buat())).toThrow(
      expect.objectContaining({ kode: "KUNCI_INSTANS_TIDAK_VALID" }),
    );
  });

  it("pemilik berkas lain → KUNCI_INSTANS_TIDAK_VALID", () => {
    const d = dir();
    expect(() => kunciInstansDaemon(d, (process.getuid?.() ?? 0) + 1)).toThrow(
      expect.objectContaining({ kode: "KUNCI_INSTANS_TIDAK_VALID" }),
    );
  });
});

describe("rekonsiliasiStart (§6.2): tunggu lease lama habis, lalu acquire ulang", () => {
  function dunia(o: Apa = {}) {
    const s = {
      sekarang: 0,
      tidur: [] as number[],
      kunciSibukSampai: 0,
      daftarGagal: 0,
      items: [
        { task: "T-12", repo: REPO, status: "ci", pr: 7, urutan: 1, diperbarui: "x" },
      ] as ItemAntrean[],
      ...o,
    };
    const k: KonfigRekonsiliasiStart = {
      repo: REPO,
      holder: "uji",
      akunDaemon: "seneschal-bot",
      cairn: {
        daftar: async () => {
          if (s.daftarGagal-- > 0) throw new Error("cairn mati");
          return s.items.map((i: ItemAntrean) => ({ ...i }));
        },
        // Lease lama (token hilang bersama proses yang crash) habis pada `kunciSibukSampai`.
        ambilKunci: async (repo) => (s.sekarang < s.kunciSibukSampai ? null : { repo, token: "t" }),
        perpanjangKunci: async () => {},
        lepasKunci: async () => {},
        transisi: async () => {},
        enqueue: async () => {},
      },
      github: {
        metadataPR: async () => ({ state: "OPEN", baseRefName: "main", mergeCommit: null }),
        push: async () => {},
        runCI: async () => [],
        merge: async () => {
          throw new Error("rekonsiliasi tak pernah merge");
        },
      },
      mirror: {} as Apa,
      alarm: { kirim: async () => {} },
      harapan: { harapan: async () => null },
      catatan: {} as Apa,
      jam: () => s.sekarang,
      tidur: async (ms) => {
        s.tidur.push(ms);
        s.sekarang += ms;
      },
      ...o.k,
    };
    return { s, k };
  }

  it("tak ada yang direkonsiliasi → tuntas seketika", async () => {
    const { s, k } = dunia({ items: [] });
    expect(await rekonsiliasiStart(k)).toEqual({ hasil: [], tuntas: true });
    expect(s.tidur).toEqual([]);
  });

  it("lease lama 70 dtk → kunci_sibuk diulang tiap 30 dtk, lalu tuntas", async () => {
    const { s, k } = dunia({ kunciSibukSampai: 70_000 });
    expect(await rekonsiliasiStart(k)).toEqual({
      hasil: [{ task: "T-12", aksi: "biarkan" }],
      tuntas: true,
    });
    expect(s.tidur).toEqual([30_000, 30_000, 30_000]);
  });

  it("lease tak pernah lepas → berhenti sesudah ttl + 60 dtk, tuntas false", async () => {
    const { s, k } = dunia({ kunciSibukSampai: Number.POSITIVE_INFINITY });
    expect(await rekonsiliasiStart({ ...k, ttlKunciDetik: 300 })).toEqual({
      hasil: [{ task: "T-12", aksi: "kunci_sibuk" }],
      tuntas: false,
    });
    expect(s.sekarang).toBe(360_000);
    expect(s.tidur.every((m: number) => m === 30_000)).toBe(true);
  });

  it("daftar antrean gagal → diulang; gagal terus → tuntas false tanpa hasil", async () => {
    const a = dunia({ daftarGagal: 1 });
    expect(await rekonsiliasiStart(a.k)).toEqual({
      hasil: [{ task: "T-12", aksi: "biarkan" }],
      tuntas: true,
    });
    expect(a.s.tidur).toEqual([30_000]);
    const b = dunia({ daftarGagal: Number.POSITIVE_INFINITY });
    expect(await rekonsiliasiStart({ ...b.k, ttlKunciDetik: 60, jedaUlangMs: 40_000 })).toEqual({
      hasil: [],
      tuntas: false,
    });
    expect(b.s.sekarang).toBe(120_000);
  });

  it("item kunci_sibuk lalu keluar dari daftar (diselesaikan siklus) → bukan sisa", async () => {
    const { s, k } = dunia({ kunciSibukSampai: Number.POSITIVE_INFINITY });
    k.tidur = async (ms) => {
      s.tidur.push(ms);
      s.sekarang += ms;
      s.items = [];
    };
    expect(await rekonsiliasiStart(k)).toEqual({ hasil: [], tuntas: true });
    expect(s.tidur).toEqual([30_000]);
  });

  it("hasil final dipertahankan; yang belum tuntas diganti hasil putaran terbaru", async () => {
    const { s, k } = dunia({
      kunciSibukSampai: 30_000,
      items: [
        { task: "T-12", repo: REPO, status: "ci", pr: 7, urutan: 1, diperbarui: "x" },
        { task: "T-13", repo: REPO, status: "ready", urutan: 2, diperbarui: "x" },
      ],
    });
    expect(await rekonsiliasiStart(k)).toEqual({
      hasil: [
        { task: "T-12", aksi: "biarkan" },
        { task: "T-13", aksi: "biarkan" },
      ],
      tuntas: true,
    });
    expect(s.tidur).toEqual([30_000]);
  });

  it.each([
    ["ttl NaN", { ttlKunciDetik: Number.NaN }],
    ["ttl 0", { ttlKunciDetik: 0 }],
    ["ttl > 900", { ttlKunciDetik: 901 }],
    ["jeda 0", { jedaUlangMs: 0 }],
    ["jeda pecahan", { jedaUlangMs: 0.5 }],
  ])("opsi tak sah (%s) → ARGUMEN_TIDAK_VALID (tak pernah ulang tanpa akhir)", async (_, o) => {
    const { k } = dunia();
    await expect(rekonsiliasiStart({ ...k, ...o })).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
  });
});
