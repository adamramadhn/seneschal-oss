import { execFile } from "node:child_process";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  type CatatanReview,
  gerbangBawaan,
  MAKS_CATATAN_REVIEW_BYTE,
  MAKS_PERMINTAAN_BARU,
  NAMA_DB_STATUS,
  StatusDaemon,
  sumberReviewer,
} from "../src/index.js";
import { dirSementara, pasangBersih } from "./penjadwal-bantu.js";

// biome-ignore lint/suspicious/noExplicitAny: galat/hasil anak dicek tes
type Apa = any;

pasangBersih();

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);
const kodeDari = async (f: () => unknown) => {
  try {
    await f();
  } catch (e) {
    return (e as { kode?: string }).kode;
  }
};

const TEMUAN = [{ kode: "TES_KURANG", tingkat: "wajib", berkas: "a.ts", pesan: "x" }] as const;
const review = (o: Partial<CatatanReview> = {}): CatatanReview => ({
  task: "T-1",
  sha: A,
  putusan: "aman",
  ringkasan: "ok",
  temuan: [],
  bukti: {
    hashBrief: "h1",
    hashSkema: "h2",
    sesi: "s-rev",
    model: "opus",
    modelSesi: null,
    effort: "high",
    berkasStream: "/log/x",
    hashKriteria: null,
    versiTemplat: null,
  },
  ...o,
});

describe("StatusDaemon: berkas dan skema", () => {
  it("dibuat di direktori status 0700 dengan berkas 0600; dibuka ulang tetap utuh", async () => {
    const d = dirSementara();
    const s = StatusDaemon.buka(d);
    s.catatPr("T-1", "o/r", 5);
    s.setelHarapan("T-1", A);
    s.tutup();
    expect(statSync(join(d, NAMA_DB_STATUS)).mode & 0o777).toBe(0o600);
    const s2 = StatusDaemon.buka(d);
    expect(await s2.harapan("T-1")).toEqual({ pr: 5, sha: A });
    s2.tutup();
  });

  it("direktori longgar ditolak; berkas asing/versi lain → tak dibuka (gagal-tertutup)", async () => {
    const d = dirSementara();
    chmodSync(d, 0o755);
    expect(await kodeDari(() => StatusDaemon.buka(d))).toBe("STATUS_TAK_TERBUKA"); // #75 S5
    chmodSync(d, 0o700);
    writeFileSync(join(d, NAMA_DB_STATUS), "bukan sqlite sama sekali, sampah".repeat(100), {
      mode: 0o600,
    });
    expect(await kodeDari(() => StatusDaemon.buka(d))).toBe("STATUS_TAK_TERBUKA");

    const d2 = dirSementara();
    const asing = new DatabaseSync(join(d2, NAMA_DB_STATUS));
    asing.exec("CREATE TABLE x (a)");
    asing.close();
    chmodSync(join(d2, NAMA_DB_STATUS), 0o600);
    expect(await kodeDari(() => StatusDaemon.buka(d2))).toBe("STATUS_VERSI_TAK_DIKENAL");

    const d3 = dirSementara();
    StatusDaemon.buka(d3).tutup();
    const lain = new DatabaseSync(join(d3, NAMA_DB_STATUS));
    lain.exec("PRAGMA user_version = 99");
    lain.close();
    expect(await kodeDari(() => StatusDaemon.buka(d3))).toBe("STATUS_VERSI_TAK_DIKENAL");
  });

  it("berkas hilang → status kosong: harapan/putusan/sesi tak ada (tak pernah lolos)", async () => {
    const s = StatusDaemon.buka(dirSementara());
    expect(await s.harapan("T-1")).toBeNull();
    expect(await s.review("T-1", A)).toBeNull();
    expect(await s.terakhir("T-1")).toBeNull();
    expect(await s.merge("T-1")).toBeNull();
    expect(s.sesiPenulis("T-1")).toEqual([]);
    const g = gerbangBawaan({ reviewer: sumberReviewer((t, x) => s.review(t, x)) });
    const f = { task: "T-1", sha: A, direview: A } as never;
    expect(await g.reviewer(f)).toMatchObject({ lolos: false });
  });
});

describe("StatusDaemon: PR, harapan, update-merge, merge", () => {
  it("1 task = 1 PR: PR lain → STATUS_KONFLIK; harapan butuh PR", async () => {
    const s = StatusDaemon.memori();
    expect(await kodeDari(() => s.setelHarapan("T-1", A))).toBe("STATUS_KONFLIK");
    s.catatPr("T-1", "o/r", 5);
    s.catatPr("T-1", "o/r", 5); // idempoten
    expect(await kodeDari(() => s.catatPr("T-1", "o/r", 6))).toBe("STATUS_KONFLIK");
    expect(await kodeDari(() => s.catatPr("T-1", "o/lain", 5))).toBe("STATUS_KONFLIK");
    s.setelHarapan("T-1", A);
    s.setelHarapan("T-1", B);
    expect(await s.harapan("T-1")).toEqual({ pr: 5, sha: B });
    s.hapusHarapan("T-1");
    expect(await s.harapan("T-1")).toBeNull();
    expect(s.prTask("T-1")).toEqual({ repo: "o/r", pr: 5 });
  });

  it.each([
    ["task", () => StatusDaemon.memori().catatPr("x", "o/r", 1)],
    ["repo", () => StatusDaemon.memori().catatPr("T-1", "../r", 1)],
    ["pr 0", () => StatusDaemon.memori().catatPr("T-1", "o/r", 0)],
    ["sha", () => StatusDaemon.memori().setelHarapan("T-1", "A".repeat(40))],
  ])("masukan tak sah (%s) → STATUS_MASUKAN_TIDAK_VALID", async (_n, f) => {
    expect(await kodeDari(f)).toBe("STATUS_MASUKAN_TIDAK_VALID");
  });

  it("update-merge terakhir menurut urutan catat; merge terakhir", async () => {
    const s = StatusDaemon.memori();
    await s.catat("T-1", { sha: B, dariHead: A, main: C, bersih: true, dibuatMs: 10 });
    await s.catat("T-1", { sha: C, dariHead: A, main: B, bersih: false, dibuatMs: 5 });
    expect(await s.terakhir("T-1")).toEqual({
      sha: C,
      dariHead: A,
      main: B,
      bersih: false,
      dibuatMs: 5,
    });
    expect(await s.terakhir("T-2")).toBeNull();
    await s.catatMerge("T-1", { pr: 5, main: C, head: A });
    await s.catatMerge("T-1", { pr: 5, main: B, head: A });
    expect(await s.merge("T-1")).toEqual({ pr: 5, main: B, head: A });
    expect(await kodeDari(() => s.catat("T-1", { sha: B } as never))).toBe(
      "STATUS_MASUKAN_TIDAK_VALID",
    );
  });

  it("baris rusak (diubah di luar daemon) → STATUS_RUSAK, bukan dipercaya", async () => {
    const d = dirSementara();
    const s = StatusDaemon.buka(d);
    s.catatPr("T-1", "o/r", 5);
    s.setelHarapan("T-1", A);
    await s.catat("T-1", { sha: B, dariHead: A, main: C, bersih: true, dibuatMs: 10 });
    s.tutup();
    const x = new DatabaseSync(join(d, NAMA_DB_STATUS));
    // CHECK skema menolak tulisan biasa; perusakan "di luar daemon" mematikannya dulu.
    expect(() => x.exec("UPDATE harapan SET sha = 'zz'")).toThrow(/CHECK/);
    x.exec("PRAGMA ignore_check_constraints = ON;");
    x.exec("UPDATE harapan SET sha = 'zz'; UPDATE update_merge SET bersih = 7;");
    x.close();
    const s2 = StatusDaemon.buka(d);
    expect(await kodeDari(() => s2.harapan("T-1"))).toBe("STATUS_RUSAK");
    expect(await kodeDari(() => s2.terakhir("T-1"))).toBe("STATUS_RUSAK");
  });
});

describe("StatusDaemon: putusan reviewer per SHA (Z13)", () => {
  it("terkini per (task, SHA persis); SHA lain/task lain tak tertukar", async () => {
    const s = StatusDaemon.memori();
    s.simpanReview(review({ putusan: "aman" }));
    s.simpanReview(review({ putusan: "perlu_perbaikan", temuan: [...TEMUAN] }));
    s.simpanReview(review({ sha: B, putusan: "aman" }));
    expect((await s.review("T-1", A))?.putusan).toBe("perlu_perbaikan");
    expect((await s.review("T-1", B))?.putusan).toBe("aman");
    expect(await s.review("T-2", B)).toBeNull();
    const src = sumberReviewer((t, x) => s.review(t, x));
    expect(await src.aman("T-1", A)).toBe(false);
    expect(await src.aman("T-1", B)).toBe(true);
  });

  it("catatan tak sah ditolak; JSON yang diubah dan tak sepakat dengan kolom → STATUS_RUSAK", async () => {
    const s = StatusDaemon.memori();
    for (const buruk of [
      review({ putusan: "ok" as never }),
      review({ sha: "x" }),
      review({ bukti: { ...review().bukti, sesi: "" } }),
      { ...review(), bukti: null } as never,
    ]) {
      expect(await kodeDari(() => s.simpanReview(buruk))).toBe("STATUS_MASUKAN_TIDAK_VALID");
    }
    const d = dirSementara();
    const f = StatusDaemon.buka(d);
    f.simpanReview(review({ putusan: "tolak", temuan: [...TEMUAN] }));
    f.tutup();
    const x = new DatabaseSync(join(d, NAMA_DB_STATUS));
    x.exec("UPDATE review SET catatan = replace(catatan, '\"tolak\"', '\"aman\"')");
    x.close();
    const f2 = StatusDaemon.buka(d);
    expect(await kodeDari(() => f2.review("T-1", A))).toBe("STATUS_RUSAK");
    // Gerbang: galat penyimpanan → tidak aman.
    expect(await sumberReviewer((t, y) => f2.review(t, y)).aman("T-1", A)).toBe(false);
  });
});

describe("StatusDaemon: sesi (Z14)", () => {
  it("sesiPenulis = SEMUA sesi pekerja task itu, semua putaran; reviewer/task lain tidak", () => {
    let jam = 0;
    const s = StatusDaemon.memori(() => ++jam);
    s.mulaiSesi({ sesi: "w1", task: "T-1", jenis: "pekerja", slot: "p1", putaran: 0 });
    s.mulaiSesi({ sesi: "r1", task: "T-1", jenis: "reviewer", slot: "rev", putaran: 0 });
    s.mulaiSesi({ sesi: "w2", task: "T-1", jenis: "pekerja", slot: "p2", putaran: 1 });
    s.mulaiSesi({ sesi: "w3", task: "T-2", jenis: "pekerja", slot: "p1", putaran: 0 });
    s.mulaiSesi({ sesi: "pl", task: "P-1", jenis: "perencana", slot: "plan", putaran: 0 });
    expect(s.sesiPenulis("T-1")).toEqual(["w1", "w2"]);
    s.selesaiSesi("w1", "SELESAI");
    s.selesaiSesi("w1", "SELESAI"); // idempoten
    expect(() => s.selesaiSesi("w1", "GAGAL")).toThrow(
      expect.objectContaining({ kode: "STATUS_KONFLIK" }),
    );
    expect(s.sesiBerjalan().map((x) => x.sesi)).toEqual(["r1", "w2", "w3", "pl"]);
    expect(s.sesiPenulis("T-1")).toEqual(["w1", "w2"]); // selesai tetap penulis
  });

  it.each([
    [{ sesi: "../x", task: "T-1", jenis: "pekerja", slot: "p1", putaran: 0 }],
    [{ sesi: "a", task: "P-1", jenis: "pekerja", slot: "p1", putaran: 0 }],
    [{ sesi: "a", task: "T-1", jenis: "perencana", slot: "plan", putaran: 0 }],
    [{ sesi: "a", task: "T-1", jenis: "admin", slot: "p1", putaran: 0 }],
    [{ sesi: "a", task: "T-1", jenis: "pekerja", slot: "p3", putaran: 0 }],
    [{ sesi: "a", task: "T-1", jenis: "pekerja", slot: "p1", putaran: -1 }],
  ])("sesi tak sah %j → ditolak", async (x) => {
    expect(await kodeDari(() => StatusDaemon.memori().mulaiSesi(x as never))).toBe(
      "STATUS_MASUKAN_TIDAK_VALID",
    );
  });

  it("id sesi ganda → galat (sesi tak dimulai dua kali)", () => {
    const s = StatusDaemon.memori();
    s.mulaiSesi({ sesi: "w1", task: "T-1", jenis: "pekerja", slot: "p1", putaran: 0 });
    expect(() =>
      s.mulaiSesi({ sesi: "w1", task: "T-2", jenis: "pekerja", slot: "p2", putaran: 0 }),
    ).toThrow();
  });
});

describe("StatusDaemon: permintaan + ID per epoch (H4, #70 C2)", () => {
  it("permintaan → P-n; epoch baru mengembalikan ID epoch lama untuk dibatalkan", () => {
    const s = StatusDaemon.memori();
    const p = s.buatPermintaan({ repo: "o/r", project: "seneschal", teks: "tambah batas body" });
    expect(p).toBe("P-1");
    expect(s.permintaanBaru()).toEqual(["P-1"]);
    s.catatIdEpoch(p, 0, "induk", "T-10");
    s.catatIdEpoch(p, 0, "anak:0", "T-11");
    s.catatIdEpoch(p, 0, "spec", "APR-3");
    s.catatIdEpoch(p, 0, "induk", "T-10"); // idempoten
    expect(() => s.catatIdEpoch(p, 0, "induk", "T-12")).toThrow(
      expect.objectContaining({ kode: "STATUS_KONFLIK" }),
    );
    s.tandaiPermintaan(p, "gagal", "KONTRAK_ANAK_BEDA");
    expect(s.permintaan(p)).toMatchObject({ status: "gagal", kode: "KONTRAK_ANAK_BEDA", epoch: 0 });
    expect(s.permintaanBaru()).toEqual([]);
    const e = s.epochBaru(p);
    expect(e).toEqual({ epoch: 1, lama: [{ induk: "T-10", "anak:0": "T-11", spec: "APR-3" }] });
    expect(s.permintaan(p)).toMatchObject({ status: "baru", kode: null, epoch: 1 });
    expect(s.idEpoch(p, 1)).toEqual({});
  });

  it.each([
    ["bagian ngawur", "__proto__", "T-1"],
    ["anak indeks nol depan", "anak:01", "T-1"],
    ["spec dengan T-", "spec", "T-1"],
    ["induk dengan APR-", "induk", "APR-1"],
  ])("ID epoch tak sah (%s) → ditolak", async (_n, bagian, id) => {
    const s = StatusDaemon.memori();
    const p = s.buatPermintaan({ repo: "o/r", project: "x", teks: "a" });
    expect(await kodeDari(() => s.catatIdEpoch(p, 0, bagian, id))).toBe(
      "STATUS_MASUKAN_TIDAK_VALID",
    );
  });

  it("permintaan tak sah atau tak ada", async () => {
    const s = StatusDaemon.memori();
    expect(await kodeDari(() => s.buatPermintaan({ repo: "o/r", project: "x", teks: " " }))).toBe(
      "STATUS_MASUKAN_TIDAK_VALID",
    );
    expect(
      await kodeDari(() =>
        s.buatPermintaan({ repo: "o/r", project: "x", teks: "a".repeat(17000) }),
      ),
    ).toBe("STATUS_MASUKAN_TIDAK_VALID");
    expect(s.permintaan("P-9")).toBeNull();
    expect(await kodeDari(() => s.permintaan("T-1"))).toBe("STATUS_MASUKAN_TIDAK_VALID");
    expect(await kodeDari(() => s.tandaiPermintaan("P-9", "gagal"))).toBe("STATUS_KONFLIK");
    expect(await kodeDari(() => s.epochBaru("P-9"))).toBe("STATUS_KONFLIK");
  });
});

describe("StatusDaemon: susulan review #75", () => {
  it("S2: berkas longgar / bukan berkas biasa / hardlink / baca-saja → STATUS_TAK_TERBUKA (direktori baru per kasus)", async () => {
    const siap = () => {
      const d = dirSementara();
      StatusDaemon.buka(d).tutup(); // tutup bersih: -wal/-shm dihapus SQLite
      return { d, f: join(d, NAMA_DB_STATUS) };
    };
    const a = siap();
    chmodSync(a.f, 0o640);
    expect(await kodeDari(() => StatusDaemon.buka(a.d))).toBe("STATUS_TAK_TERBUKA");
    const b = siap();
    chmodSync(b.f, 0o400); // baca-saja: SQLite membuka read-only tanpa galat; uji tulis menangkapnya
    if (process.getuid?.() !== 0)
      expect(await kodeDari(() => StatusDaemon.buka(b.d))).toBe("STATUS_TAK_TERBUKA");
    const c = siap();
    expect(readdirSync(c.d)).toEqual([NAMA_DB_STATUS]); // tak ada sisa -wal/-shm yang ikut menolak
    linkSync(c.f, join(c.d, "lain"));
    expect(await kodeDari(() => StatusDaemon.buka(c.d))).toBe("STATUS_TAK_TERBUKA");
    const d2 = dirSementara();
    mkdirSync(join(d2, NAMA_DB_STATUS));
    expect(await kodeDari(() => StatusDaemon.buka(d2))).toBe("STATUS_TAK_TERBUKA");
    const d3 = dirSementara();
    symlinkSync("/etc/passwd", join(d3, NAMA_DB_STATUS));
    expect(await kodeDari(() => StatusDaemon.buka(d3))).toBe("STATUS_TAK_TERBUKA");
  });

  it("#80 S2: -wal/-shm longgar / symlink / hardlink → STATUS_TAK_TERBUKA dengan nama berkas di pesan", async () => {
    for (const [akhiran, rusak] of [
      ["-wal", (p: string) => writeFileSync(p, "", { mode: 0o644 })],
      ["-shm", (p: string) => symlinkSync("/etc/passwd", p)],
      [
        "-wal",
        (p: string, d: string) => (
          writeFileSync(join(d, "x"), "", { mode: 0o600 }), linkSync(join(d, "x"), p)
        ),
      ],
    ] as const) {
      const d = dirSementara();
      StatusDaemon.buka(d).tutup();
      rusak(join(d, `${NAMA_DB_STATUS}${akhiran}`), d);
      let g: Apa;
      try {
        StatusDaemon.buka(d);
      } catch (e) {
        g = e;
      }
      expect(g).toMatchObject({ kode: "STATUS_TAK_TERBUKA" });
      expect(g.message).toContain(`${NAMA_DB_STATUS}${akhiran}`);
    }
  });

  it("#80 catatan: pemilik berkas ≠ uid proses (uid disuntik) → STATUS_TAK_TERBUKA", async () => {
    const d = dirSementara();
    StatusDaemon.buka(d).tutup();
    expect(
      await kodeDari(() => StatusDaemon.buka(d, Date.now, (process.getuid?.() ?? 0) + 1)),
    ).toBe("STATUS_TAK_TERBUKA");
  });

  it("S3: berkas baru dibuat 0600 sebelum SQLite; -wal/-shm ikut tanpa izin grup/lain; dibuatBaru", () => {
    const d = dirSementara();
    const s = StatusDaemon.buka(d);
    expect(s.dibuatBaru).toBe(true);
    s.catatPr("T-1", "o/r", 1);
    for (const f of readdirSync(d)) expect(statSync(join(d, f)).mode & 0o077).toBe(0);
    s.tutup();
    const s2 = StatusDaemon.buka(d);
    expect(s2.dibuatBaru).toBe(false);
    s2.tutup();
  });

  it("#80 S1: dibuatBaru = skema dibuat di pembukaan ini (berkas kosong sisa crash → tetap true)", () => {
    const d = dirSementara();
    writeFileSync(join(d, NAMA_DB_STATUS), "", { mode: 0o600 }); // crash sesudah O_EXCL, sebelum skema
    const s = StatusDaemon.buka(d);
    expect(s.dibuatBaru).toBe(true);
    s.tutup();
    expect(StatusDaemon.buka(d).dibuatBaru).toBe(false);
  });

  it("#80 W1: banyak PROSES membuka DB baru bersamaan → semua terbuka, tepat satu membuat skema", async () => {
    const anak = join(import.meta.dirname, "status-buka-anak.ts");
    const N = 4;
    for (let putaran = 0; putaran < 5; putaran++) {
      const d = dirSementara();
      const penghalang = Date.now() + 2500;
      const hasil = await Promise.all(
        Array.from(
          { length: N },
          () =>
            new Promise<Apa>((ok, gagal) => {
              execFile(
                process.execPath,
                ["--import", "tsx", anak, d, String(penghalang)],
                { cwd: join(import.meta.dirname, ".."), timeout: 30_000 },
                (e, out) => (e ? gagal(e) : ok(JSON.parse(String(out).trim()))),
              );
            }),
        ),
      );
      expect(
        hasil.filter((h) => !h.ok),
        JSON.stringify(hasil),
      ).toEqual([]);
      expect(hasil.filter((h) => h.baru)).toHaveLength(1);
      const s = StatusDaemon.buka(d);
      expect(s.dibuatBaru).toBe(false);
      s.tutup();
    }
  }, 120_000);

  it("S4: dua pembuka bersamaan pada DB baru → keduanya terbuka, skema sekali", () => {
    const d = dirSementara();
    const a = StatusDaemon.buka(d);
    const b = StatusDaemon.buka(d);
    a.catatPr("T-1", "o/r", 1);
    expect(b.prTask("T-1")).toEqual({ repo: "o/r", pr: 1 });
    a.tutup();
    b.tutup();
  });

  it("S5: galat SQLite tak pernah mentah (duplikat → STATUS_KONFLIK, DB tertutup → STATUS_SQL_GAGAL)", async () => {
    const s = StatusDaemon.memori();
    s.mulaiSesi({ sesi: "w1", task: "T-1", jenis: "pekerja", slot: "p1", putaran: 0 });
    expect(
      await kodeDari(() =>
        s.mulaiSesi({ sesi: "w1", task: "T-2", jenis: "pekerja", slot: "p2", putaran: 0 }),
      ),
    ).toBe("STATUS_KONFLIK");
    s.tutup();
    expect(await kodeDari(() => s.harapan("T-1"))).toBe("STATUS_SQL_GAGAL");
  });

  it("S1: ID hanya untuk epoch BERJALAN; epoch lama/belum ada/permintaan tak ada → STATUS_KONFLIK", async () => {
    const s = StatusDaemon.memori();
    const p = s.buatPermintaan({ repo: "o/r", project: "x", teks: "a" });
    expect(await kodeDari(() => s.catatIdEpoch(p, 1, "induk", "T-1"))).toBe("STATUS_KONFLIK");
    s.catatIdEpoch(p, 0, "induk", "T-1");
    s.epochBaru(p);
    expect(await kodeDari(() => s.catatIdEpoch(p, 0, "anak:0", "T-2"))).toBe("STATUS_KONFLIK");
    s.catatIdEpoch(p, 1, "induk", "T-3");
    expect(await kodeDari(() => s.catatIdEpoch("P-9", 0, "induk", "T-4"))).toBe("STATUS_KONFLIK");
  });

  it("catatan #86: simpanRencana hanya selama permintaan baru; tandaiPermintaan bersyarat epoch", async () => {
    const s = StatusDaemon.memori();
    const p = s.buatPermintaan({ repo: "o/r", project: "x", teks: "a" });
    s.epochBaru(p); // epoch 1
    expect(await kodeDari(() => s.tandaiPermintaan(p, "diterapkan", null, 0))).toBe(
      "STATUS_KONFLIK",
    );
    expect(await kodeDari(() => s.tandaiPermintaan(p, "diterapkan", null, -1))).toBe(
      "STATUS_MASUKAN_TIDAK_VALID",
    );
    s.simpanRencana(p, 1, { a: 1 }, { b: 1 });
    s.tandaiPermintaan(p, "gagal", "X", 1);
    expect(s.permintaan(p)?.status).toBe("gagal");
    const q = s.buatPermintaan({ repo: "o/r", project: "x", teks: "b" });
    s.tandaiPermintaan(q, "gagal", "X");
    expect(await kodeDari(() => s.simpanRencana(q, 0, { a: 1 }, { b: 1 }))).toBe("STATUS_KONFLIK");
    expect(s.rencana(q, 0)).toBeNull();
  });

  it("S6: tandaiPermintaan hanya baru → akhir; baru tak bisa diset langsung", async () => {
    const s = StatusDaemon.memori();
    const p = s.buatPermintaan({ repo: "o/r", project: "x", teks: "a" });
    expect(await kodeDari(() => s.tandaiPermintaan(p, "baru"))).toBe("STATUS_MASUKAN_TIDAK_VALID");
    s.tandaiPermintaan(p, "diterapkan");
    expect(await kodeDari(() => s.tandaiPermintaan(p, "gagal", "X"))).toBe("STATUS_KONFLIK");
    expect(s.permintaan(p)?.status).toBe("diterapkan");
  });

  it("susulan #80: catatIdEpoch sesudah tandaiPermintaan(gagal) → STATUS_KONFLIK (epoch sama)", async () => {
    const s = StatusDaemon.memori();
    const p = s.buatPermintaan({ repo: "o/r", project: "x", teks: "a" });
    s.catatIdEpoch(p, 0, "induk", "T-1");
    s.tandaiPermintaan(p, "gagal", "KONTRAK_ANAK_BEDA");
    expect(await kodeDari(() => s.catatIdEpoch(p, 0, "anak:0", "T-2"))).toBe("STATUS_KONFLIK");
    expect(await kodeDari(() => s.catatIdEpoch(p, 0, "induk", "T-1"))).toBe("STATUS_KONFLIK");
    expect(s.idEpoch(p, 0)).toEqual({ induk: "T-1" });
  });

  it("susulan #80: DB dikunci proses lain melewati batas tunggu → STATUS_SQL_GAGAL dengan sibuk = true", async () => {
    const d = dirSementara();
    StatusDaemon.buka(d).tutup();
    const pemegang = new DatabaseSync(join(d, NAMA_DB_STATUS));
    try {
      pemegang.exec("BEGIN EXCLUSIVE");
      let galat: unknown;
      try {
        StatusDaemon.buka(d);
      } catch (e) {
        galat = e;
      }
      expect(galat).toMatchObject({ kode: "STATUS_SQL_GAGAL", sibuk: true });
    } finally {
      pemegang.exec("ROLLBACK");
      pemegang.close();
    }
    StatusDaemon.buka(d).tutup(); // kunci lepas → terbuka lagi
  }, 20_000);

  it("susulan #99: -wal/-shm tanpa baca-tulis pemilik (0400) → STATUS_TAK_TERBUKA, pesan menyebut berkasnya", async () => {
    if (process.getuid?.() === 0) return; // root melewati izin berkas
    for (const akhiran of ["-wal", "-shm"]) {
      const d = dirSementara();
      StatusDaemon.buka(d).tutup(); // tutup bersih: -wal/-shm dihapus
      const f = join(d, `${NAMA_DB_STATUS}${akhiran}`);
      writeFileSync(f, "", { mode: 0o400 });
      let galat: unknown;
      try {
        StatusDaemon.buka(d);
      } catch (e) {
        galat = e;
      }
      expect(galat).toMatchObject({ kode: "STATUS_TAK_TERBUKA" });
      expect((galat as Error).message).toContain(`${NAMA_DB_STATUS}${akhiran}`);
      chmodSync(f, 0o600);
    }
  });

  it("susulan #80: berkas tanpa baca-tulis pemilik (0400/0200/0000) → STATUS_TAK_TERBUKA, pesan menyebut berkas", async () => {
    if (process.getuid?.() === 0) return; // root melewati izin berkas
    for (const mode of [0o400, 0o200, 0o000]) {
      const d = dirSementara();
      StatusDaemon.buka(d).tutup();
      chmodSync(join(d, NAMA_DB_STATUS), mode);
      let galat: unknown;
      try {
        StatusDaemon.buka(d);
      } catch (e) {
        galat = e;
      }
      expect(galat).toMatchObject({ kode: "STATUS_TAK_TERBUKA" });
      expect((galat as Error).message).toContain(NAMA_DB_STATUS);
      chmodSync(join(d, NAMA_DB_STATUS), 0o600); // pembersih direktori
    }
  });

  it("catatan review: elemen temuan / konsistensi putusan divalidasi validator reviewer", async () => {
    const s = StatusDaemon.memori();
    for (const buruk of [
      review({ temuan: [{ kode: "x", tingkat: "wajib", berkas: "a", pesan: "p" }] as never }),
      review({ temuan: [{ ...TEMUAN[0], tingkat: "darurat" }] as never }),
      review({ temuan: [{ ...TEMUAN[0], ekstra: 1 }] as never }),
      review({ putusan: "aman", temuan: [...TEMUAN] }), // aman dengan temuan wajib
      review({ putusan: "perlu_perbaikan", temuan: [] }), // perlu perbaikan tanpa temuan
      review({ ringkasan: "a\u202eb" }),
    ]) {
      expect(await kodeDari(() => s.simpanReview(buruk))).toBe("STATUS_MASUKAN_TIDAK_VALID");
    }
  });

  // #80 S3: batas byte (MAKS_CATATAN_REVIEW_BYTE) adalah lapis kedua yang KINI tak terjangkau: validator
  // keluaran reviewer (ringkasan ≤ 4000, ≤ 50 temuan × 2000) menolak lebih dulu. Tes ini hanya membuktikan
  // catatan raksasa ditolak, bukan oleh batas byte.
  it("catatan review raksasa ditolak (validator keluaran lebih dulu; batas byte = lapis kedua)", async () => {
    const s = StatusDaemon.memori();
    const besar = review({ ringkasan: "x".repeat(MAKS_CATATAN_REVIEW_BYTE) });
    expect(await kodeDari(() => s.simpanReview(besar))).toBe("STATUS_MASUKAN_TIDAK_VALID");
  });
});

describe("StatusDaemon: kunci permintaan (PWA v3 arahan)", () => {
  const K1 = "kunci_Arahan-0001";
  const K2 = "kunci_Arahan-0002";
  const x = (o: Record<string, unknown> = {}) => ({
    repo: "o/r",
    project: "PRJ-1",
    teks: "tambah fitur",
    kunci: K1,
    ...o,
  });

  it("kunci sama + isi sama → P-n yang sama tanpa baris baru; isi lain → STATUS_KUNCI_BENTROK; tanpa kunci = lama", async () => {
    const s = StatusDaemon.memori();
    expect(s.buatPermintaan(x())).toBe("P-1");
    expect(s.buatPermintaan(x())).toBe("P-1");
    expect(s.permintaanBaru()).toEqual(["P-1"]);
    for (const beda of [{ teks: "tambah fitur lain" }, { repo: "o/lain" }, { project: "PRJ-2" }])
      expect(await kodeDari(() => s.buatPermintaan(x(beda)))).toBe("STATUS_KUNCI_BENTROK");
    expect(s.buatPermintaan(x({ kunci: K2 }))).toBe("P-2");
    // Tanpa kunci: dua permintaan teks sama tetap dua baris (perilaku lama).
    const { kunci: _k, ...tanpa } = x();
    expect([s.buatPermintaan(tanpa), s.buatPermintaan(tanpa)]).toEqual(["P-3", "P-4"]);
    // Kunci tetap milik P-1 walau statusnya sudah akhir.
    s.tandaiPermintaan("P-1", "gagal", "RENCANA_TIDAK_VALID");
    expect(s.buatPermintaan(x())).toBe("P-1");
    expect(s.permintaanBaru()).toEqual(["P-2", "P-3", "P-4"]);
  });

  it("S1: maks MAKS_PERMINTAAN_BARU `baru` per repo (di dalam transaksi); kunci lama tetap P-n lama; repo lain/status akhir tak dihitung", async () => {
    const s = StatusDaemon.memori();
    expect(MAKS_PERMINTAAN_BARU).toBe(10);
    for (let i = 0; i < 10; i++)
      s.buatPermintaan(x({ kunci: `kunci_Penuh-${String(i).padStart(5, "0")}` }));
    expect(await kodeDari(() => s.buatPermintaan(x({ kunci: K2 })))).toBe("STATUS_ANTREAN_PENUH");
    const { kunci: _k, ...tanpa } = x();
    expect(await kodeDari(() => s.buatPermintaan(tanpa))).toBe("STATUS_ANTREAN_PENUH");
    expect(s.permintaanBaru()).toHaveLength(10);
    // Pengulangan kunci yang sudah ada: P-n lama, tak terkena batas; kunci itu dengan isi lain tetap bentrok.
    expect(s.buatPermintaan(x({ kunci: "kunci_Penuh-00003" }))).toBe("P-4");
    expect(
      await kodeDari(() => s.buatPermintaan(x({ kunci: "kunci_Penuh-00003", teks: "lain" }))),
    ).toBe("STATUS_KUNCI_BENTROK");
    // Repo lain punya kuota sendiri; satu permintaan selesai → satu slot lagi.
    expect(s.buatPermintaan(x({ repo: "o/lain", kunci: K2 }))).toBe("P-11");
    s.tandaiPermintaan("P-1", "gagal", "RENCANA_TIDAK_ADA");
    expect(s.buatPermintaan(x({ kunci: "kunci_Penuh-99999" }))).toBe("P-12");
    expect(await kodeDari(() => s.buatPermintaan(x({ kunci: "kunci_Penuh-99998" })))).toBe(
      "STATUS_ANTREAN_PENUH",
    );
  });

  it("kunci tak sah → STATUS_MASUKAN_TIDAK_VALID; CHECK DB menolak kunci tak sah yang ditulis langsung", async () => {
    const s = StatusDaemon.memori();
    for (const kunci of ["pendek", "a".repeat(65), "kunci.arahan.0001", 1234567890123456, null])
      expect(await kodeDari(() => s.buatPermintaan(x({ kunci }) as never))).toBe(
        "STATUS_MASUKAN_TIDAK_VALID",
      );
    const d = dirSementara();
    StatusDaemon.buka(d).tutup();
    const db = new DatabaseSync(join(d, NAMA_DB_STATUS));
    const tulis = (kunci: string) =>
      db
        .prepare(
          "INSERT INTO permintaan (repo, project, teks, status, dibuat_ms, diperbarui_ms, kunci) VALUES ('o/r', 'PRJ-1', 'a', 'baru', 0, 0, ?)",
        )
        .run(kunci);
    expect(() => tulis("pendek")).toThrow();
    expect(() => tulis("kunci arahan 0001")).toThrow();
    tulis(K1);
    expect(() => tulis(K1)).toThrow(/UNIQUE/);
    db.close();
  });

  it("daftarPermintaan: terbaru dulu, ≤ batas, hanya repo itu, tanpa teks, induk hanya bila diterapkan", () => {
    const s = StatusDaemon.memori();
    for (let i = 0; i < 5; i++) s.buatPermintaan(x({ kunci: `kunci_Arahan-000${i}` }));
    s.buatPermintaan(x({ repo: "o/lain", kunci: "kunci_Arahan-lain" }));
    s.catatIdEpoch("P-1", 0, "induk", "T-10");
    s.tandaiPermintaan("P-1", "diterapkan", null, 0);
    s.catatIdEpoch("P-2", 0, "induk", "T-11"); // terputus sebelum diterapkan → induk tak ditampilkan
    s.tandaiPermintaan("P-3", "gagal", "CAIRN_422");
    const d = s.daftarPermintaan("o/r", 4);
    expect(d.map((r) => r.id)).toEqual(["P-5", "P-4", "P-3", "P-2"]);
    expect(d.find((r) => r.id === "P-3")).toMatchObject({ status: "gagal", kode: "CAIRN_422" });
    expect(d.find((r) => r.id === "P-2")).toMatchObject({ status: "baru", induk: null });
    expect(s.daftarPermintaan("o/r", 50).at(-1)).toMatchObject({
      id: "P-1",
      status: "diterapkan",
      induk: "T-10",
      kode: null,
    });
    expect(s.daftarPermintaan("o/lain", 50).map((r) => r.id)).toEqual(["P-6"]);
    for (const r of s.daftarPermintaan("o/r", 50))
      expect(Object.keys(r).sort()).toEqual(["dibuatMs", "id", "induk", "kode", "status"]);
  });

  it("migrasi aditif: DB v1 lama (tanpa kolom kunci) dibuka → kolom + indeks UNIQUE dipasang, data utuh, versi tetap 1", () => {
    const d = dirSementara();
    const s0 = StatusDaemon.buka(d);
    s0.buatPermintaan({ repo: "o/r", project: "PRJ-1", teks: "lama" });
    s0.catatPr("T-1", "o/r", 5);
    s0.tutup();
    // Turunkan ke bentuk v1 sebelum PR ini (kolom + indeks tak ada), seperti DB produksi yang ada.
    const db = new DatabaseSync(join(d, NAMA_DB_STATUS));
    db.exec("DROP INDEX permintaan_kunci; ALTER TABLE permintaan DROP COLUMN kunci;");
    const kolom = () =>
      (db.prepare("PRAGMA table_info(permintaan)").all() as { name: string }[]).map((b) => b.name);
    expect(kolom()).not.toContain("kunci");
    db.close();
    const s = StatusDaemon.buka(d);
    expect(s.dibuatBaru).toBe(false);
    expect(s.permintaan("P-1")).toMatchObject({ teks: "lama", status: "baru" });
    expect(s.prTask("T-1")).toEqual({ repo: "o/r", pr: 5 });
    expect(s.buatPermintaan(x())).toBe("P-2");
    expect(s.buatPermintaan(x())).toBe("P-2");
    s.tutup();
    const db2 = new DatabaseSync(join(d, NAMA_DB_STATUS));
    expect(kolomDari(db2)).toContain("kunci");
    expect(db2.prepare("PRAGMA user_version").get()).toEqual({ user_version: 1 });
    const idx = db2.prepare("PRAGMA index_list(permintaan)").all() as {
      name: string;
      unique: number;
    }[];
    expect(idx).toContainEqual(expect.objectContaining({ name: "permintaan_kunci", unique: 1 }));
    // Kompatibel rollback: INSERT gaya daemon lama (tanpa kolom kunci) tetap jalan.
    db2
      .prepare(
        "INSERT INTO permintaan (repo, project, teks, status, dibuat_ms, diperbarui_ms) VALUES ('o/r', 'PRJ-1', 'b', 'baru', 0, 0)",
      )
      .run();
    db2.close();
    // Pembukaan berikutnya idempoten.
    const s2 = StatusDaemon.buka(d);
    expect(s2.permintaanBaru()).toEqual(["P-1", "P-2", "P-3"]);
    s2.tutup();
  });
});

const kolomDari = (db: DatabaseSync) =>
  (db.prepare("PRAGMA table_info(permintaan)").all() as { name: string }[]).map((b) => b.name);
