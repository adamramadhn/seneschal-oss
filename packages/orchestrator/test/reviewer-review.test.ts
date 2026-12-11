import { createHash } from "node:crypto";
import { chmodSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as indeks from "../src/index.js";
import {
  ALAT_REVIEWER,
  amanUntuk,
  type CatatanReview,
  HASH_SKEMA_REVIEWER,
  JUDUL_PATCH,
  jalankanReview,
  konfigGit,
  type OpsiReview,
  PENANDA_DIFF_TIDAK_LENGKAP,
  PeluncurLokal,
  pemeriksaReviewer,
  SKEMA_KELUARAN_REVIEWER,
  sumberReviewer,
} from "../src/index.js";
import { daftarkanPeluncurSandbox } from "../src/reviewer/sandbox.js";
import { type LibSesi, muat } from "./deploy-helpers.js";
import { commit, g } from "./git/helpers.js";
import { BINER_PALSU, bacaEcho, siapkanDir, UUID_A } from "./helpers.js";

const UUID_PENULIS = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const k = konfigGit({ batasWaktuMs: 30_000 });
/** Brief uji: skenario di baris pertama; diff lengkap = judul Patch diikuti pagar (struktur templat). */
const brief = (awal: string, diffLengkap = true) => {
  const teks = diffLengkap ? `${awal}${JUDUL_PATCH}\n«data-uji»\n` : awal;
  return { teks, hash: createHash("sha256").update(teks).digest("hex"), diffLengkap };
};

/** Lingkungan giliran + repo git sungguhan di `clone` (dua commit; HEAD = commit kedua). */
function siap() {
  const d = siapkanDir();
  g(d.clone, "init", "-q", "-b", "main");
  const pertama = commit(d.clone, "a.ts", "satu\n");
  const sha = commit(d.clone, "a.ts", "dua\n");
  g(d.clone, "checkout", "-q", "--detach", sha);
  const review = (skenario: string, o: Partial<OpsiReview> = {}) =>
    jalankanReview({
      task: "T-7",
      sha,
      brief: brief(`${skenario}\nhead: ${sha}\n`),
      peluncur: new PeluncurLokal(),
      lokalDisengaja: true,
      sesiPenulis: [UUID_PENULIS],
      git: k,
      cwdNetral: d.cwd,
      clone: d.clone,
      dirLog: d.dirLog,
      model: "opus",
      effort: "high",
      sesiId: UUID_A,
      batasWaktuDetik: 20,
      biner: BINER_PALSU,
      ...o,
    });
  return { d, sha, pertama, review };
}

describe("jalankanReview (M3b): putusan terikat SHA milik daemon", () => {
  it("aman: catatan memakai SHA daemon + bukti; argv memakai skema dan alat reviewer, sesi baru", async () => {
    const s = siap();
    const h = await s.review("review-aman");
    expect(h).toEqual({
      sah: true,
      catatan: {
        task: "T-7",
        sha: s.sha,
        putusan: "aman",
        ringkasan: "ok",
        temuan: [],
        bukti: {
          hashBrief: brief(`review-aman\nhead: ${s.sha}\n`).hash,
          hashSkema: HASH_SKEMA_REVIEWER,
          sesi: UUID_A,
          model: "opus",
          modelSesi: "palsu",
          effort: "high",
          berkasStream: expect.stringMatching(/\.stream\.jsonl$/),
          hashKriteria: null,
          versiTemplat: null,
        },
      },
    });
    const { argv } = bacaEcho(s.d);
    expect(argv[argv.indexOf("--json-schema") + 1]).toBe(JSON.stringify(SKEMA_KELUARAN_REVIEWER));
    expect(argv[argv.indexOf("--allowedTools") + 1]).toBe(ALAT_REVIEWER.join(","));
    expect(argv).toContain("--session-id");
    expect(argv).not.toContain("--resume");
  });

  it("#84 S4: hashKriteria/versiTemplat brief disalin ke bukti; nilai tak sah → null", async () => {
    const s = siap();
    const hk = "a".repeat(64);
    const b = { ...brief(`review-aman\nhead: ${s.sha}\n`), hashKriteria: hk, versiTemplat: 4 };
    const h = await s.review("review-aman", { brief: b });
    expect(h.sah && h.catatan.bukti.hashKriteria).toBe(hk);
    expect(h.sah && h.catatan.bukti.versiTemplat).toBe(4);
    // Lingkungan baru (SHA lain): brief dibangun ulang untuk SHA-nya sendiri.
    const s2 = siap();
    const buruk = {
      ...brief(`review-aman\nhead: ${s2.sha}\n`),
      hashKriteria: "A".repeat(64),
      versiTemplat: 0,
    };
    const h2 = await s2.review("review-aman", { brief: buruk });
    expect(h2).toMatchObject({ sah: true });
    expect(h2.sah && h2.catatan.bukti.hashKriteria).toBeNull();
    expect(h2.sah && h2.catatan.bukti.versiTemplat).toBeNull();
  });

  it("perlu_perbaikan sah dengan temuan berkode", async () => {
    const h = await siap().review("review-perlu");
    expect(h.sah && h.catatan.putusan).toBe("perlu_perbaikan");
    expect(h.sah && h.catatan.temuan[0]).toEqual({
      kode: "TES_KURANG",
      tingkat: "wajib",
      berkas: "a.ts",
      baris: 3,
      pesan: "x",
    });
  });

  it.each([
    ["review-sha-beda", "KELUARAN_SHA_BEDA"],
    ["review-kunci-asing", "KELUARAN_BENTUK_SALAH"],
    ["review-tidak-konsisten", "KELUARAN_TIDAK_KONSISTEN"],
    ["review-tanpa-terstruktur", "KELUARAN_TIDAK_ADA"],
    ["review-bukan-objek", "KELUARAN_BENTUK_SALAH"],
    ["review-ganda", "HASIL_GANDA"],
    ["review-ubah-head", "KLON_BERUBAH"],
    ["review-gagal-aman", "HASIL_GAGAL"],
    ["review-galat-sukses", "HASIL_GAGAL"],
    ["non-nol", "KELUAR_NON_NOL"],
    ["max-turns", "HASIL_GAGAL"],
  ])("%s → tidak sah (%s)", async (skenario, kode) => {
    expect(await siap().review(skenario)).toEqual({ sah: false, kode });
  });

  it("clone bukan pada SHA daemon → tidak sah tanpa menjalankan claude", async () => {
    const s = siap();
    g(s.d.clone, "checkout", "-q", "--detach", s.pertama);
    expect(await s.review("review-aman")).toEqual({ sah: false, kode: "KLON_BUKAN_SHA" });
    expect(() => readFileSync(`${s.d.cwd}/echo.json`)).toThrow();
  });

  it("Z18/W2 #111: clone sesi (--add-dir) + HEAD dari berkas pasca root; pasangan wajib; tanpa git pada clone sesi", async () => {
    const s = siap();
    const jalurSesi = `${s.d.akar}/sesi-belum-ada/kerja`;
    const berkas = join(s.d.akar, "klon.head");
    const head = { berkas, uidPemilik: process.getuid?.() ?? 0 };
    // Tanpa cloneSesi: cek HEAD SEBELUM giliran tetap jalan (S4) → jalur sesi tak ada di host = KLON_BUKAN_SHA.
    expect(await s.review("review-aman", { clone: jalurSesi })).toEqual({
      sah: false,
      kode: "KLON_BUKAN_SHA",
    });
    // S4: cloneSesi tanpa headPasca (atau sebaliknya) ditolak sebelum giliran.
    for (const o of [{ cloneSesi: true }, { headPasca: head }])
      await expect(s.review("review-aman", { clone: jalurSesi, ...o })).rejects.toMatchObject({
        kode: "ARGUMEN_TIDAK_VALID",
      });
    // Berkas pasca ditulis "helper" selama giliran (tes: sebelum, isinya sama).
    writeFileSync(berkas, `${s.sha}\n`, { mode: 0o440 });
    const h = await s.review("review-aman", { clone: jalurSesi, cloneSesi: true, headPasca: head });
    expect(h).toMatchObject({ sah: true });
    const { argv } = bacaEcho(s.d);
    expect(argv[argv.indexOf("--add-dir") + 1]).toBe(jalurSesi);
    // Berkas tak ada / SHA lain / bentuk salah / pemilik lain / izin tulis grup → KLON_BERUBAH.
    const buruk: [string, () => void][] = [
      ["tak ada", () => {}],
      ["sha lain", () => writeFileSync(berkas, `${s.pertama}\n`, { mode: 0o440 })],
      ["tanpa newline", () => writeFileSync(berkas, s.sha, { mode: 0o440 })],
      ["ref", () => writeFileSync(berkas, "ref: refs/heads/main\n", { mode: 0o440 })],
      ["symlink", () => symlinkSync(join(s.d.akar, "asli"), berkas)],
    ];
    writeFileSync(join(s.d.akar, "asli"), `${s.sha}\n`, { mode: 0o440 });
    for (const [nama, buat] of buruk) {
      rmSync(berkas, { force: true });
      buat();
      expect([
        nama,
        await s.review("review-aman", { clone: jalurSesi, cloneSesi: true, headPasca: head }),
      ]).toEqual([nama, { sah: false, kode: "KLON_BERUBAH" }]);
    }
    rmSync(berkas, { force: true });
    writeFileSync(berkas, `${s.sha}\n`, { mode: 0o460 });
    chmodSync(berkas, 0o460); // tulis grup
    expect(
      await s.review("review-aman", { clone: jalurSesi, cloneSesi: true, headPasca: head }),
    ).toEqual({ sah: false, kode: "KLON_BERUBAH" });
    chmodSync(berkas, 0o440);
    expect(
      await s.review("review-aman", {
        clone: jalurSesi,
        cloneSesi: true,
        headPasca: { berkas, uidPemilik: head.uidPemilik + 1 },
      }),
    ).toEqual({ sah: false, kode: "KLON_BERUBAH" });
  });

  it("SHA tidak valid, sesi penulis = sesi reviewer → ditolak sebelum apa pun", async () => {
    const s = siap();
    await expect(s.review("review-aman", { sha: "x" })).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
    await expect(s.review("review-aman", { sesiPenulis: [UUID_A] })).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
  });
});

describe("pengerasan M3b-4", () => {
  const lokal = new PeluncurLokal();
  const sandboxPalsu = (hitung: { n: number }) =>
    daftarkanPeluncurSandbox({
      sandbox: "rev" as const,
      jalankan: (spek: Parameters<PeluncurLokal["jalankan"]>[0]) => {
        hitung.n++;
        return lokal.jalankan(spek);
      },
    });

  it("S2 daftar izin: objek berbentuk peluncur / bertanda sandbox tapi tak terdaftar → ditolak tanpa lokalDisengaja", async () => {
    const s = siap();
    for (const p of [
      { jalankan: (x: never) => lokal.jalankan(x) },
      { sandbox: "rev", jalankan: (x: never) => lokal.jalankan(x) },
    ]) {
      await expect(
        s.review("review-aman", { lokalDisengaja: undefined, peluncur: p as never }),
      ).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
    }
    expect(() =>
      daftarkanPeluncurSandbox({ sandbox: "p1", jalankan: () => Promise.reject() } as never),
    ).toThrow();
    const n = { n: 0 };
    const h = await s.review("review-aman", {
      lokalDisengaja: undefined,
      peluncur: sandboxPalsu(n),
    });
    expect([h.sah, n.n]).toEqual([true, 1]);
  });

  it("S1 PoC getter peluncur (sandbox 3× lalu undefined): dibaca sekali, giliran lewat sandbox itu", async () => {
    const s = siap();
    const n = { n: 0 };
    const p = sandboxPalsu(n);
    let baca = 0;
    const opsi = { lokalDisengaja: undefined } as Record<string, unknown>;
    Object.defineProperty(opsi, "peluncur", {
      enumerable: true,
      get: () => (++baca <= 3 ? p : undefined),
    });
    const h = await s.review("review-aman", opsi as never);
    expect([h.sah, baca, n.n]).toEqual([true, 1, 1]);
  });

  it("S1 PoC getter brief (A lalu B): stdin dan hashBrief sama-sama dari A", async () => {
    const s = siap();
    const a = brief(`review-aman\nhead: ${s.sha}\nA\n`);
    const b = brief(`review-perlu\nhead: ${s.sha}\nB\n`);
    let baca = 0;
    const opsi = {} as Record<string, unknown>;
    Object.defineProperty(opsi, "brief", { enumerable: true, get: () => (++baca === 1 ? a : b) });
    const h = await s.review("x", opsi as never);
    expect(bacaEcho(s.d).stdin).toBe(a.teks);
    expect(h.sah && [h.catatan.putusan, h.catatan.bukti.hashBrief]).toEqual(["aman", a.hash]);
    expect(baca).toBe(1);
  });

  it("S-1: pendaftaran menolak PeluncurLokal bertanda, Proxy, getter, warisan; objek dibekukan; fungsi tersimpan dipakai", async () => {
    const s = siap();
    expect(() =>
      daftarkanPeluncurSandbox(Object.assign(new PeluncurLokal(), { sandbox: "rev" as const })),
    ).toThrow();
    const asli = { sandbox: "rev" as const, jalankan: (x: never) => lokal.jalankan(x) };
    expect(() => daftarkanPeluncurSandbox(new Proxy(asli, {}))).toThrow();
    const getter = { sandbox: "rev" as const } as {
      sandbox: "rev";
      jalankan: PeluncurLokal["jalankan"];
    };
    Object.defineProperty(getter, "jalankan", {
      enumerable: true,
      get: () => (x: never) => lokal.jalankan(x),
    });
    expect(() => daftarkanPeluncurSandbox(getter)).toThrow();
    const warisan = Object.create({ jalankan: (x: never) => lokal.jalankan(x) });
    warisan.sandbox = "rev";
    expect(() => daftarkanPeluncurSandbox(warisan)).toThrow();
    const n = { n: 0 };
    const p = sandboxPalsu(n);
    expect(Object.isFrozen(p)).toBe(true);
    expect(() => {
      (p as { jalankan: unknown }).jalankan = () => Promise.reject(new Error("diganti"));
    }).toThrow(TypeError);
    const h = await s.review("review-aman", { lokalDisengaja: undefined, peluncur: p });
    expect([h.sah, n.n]).toEqual([true, 1]);
    expect("daftarkanPeluncurSandbox" in indeks).toBe(false);
  });

  it("diffLengkap dari struktur: penanda tepat sesudah judul Patch → aman tidak sah walau pemanggil menyatakan lengkap", async () => {
    const s = siap();
    const teks = `review-aman\nhead: ${s.sha}\n${JUDUL_PATCH}\n${PENANDA_DIFF_TIDAK_LENGKAP} x]\n`;
    const b = { teks, hash: createHash("sha256").update(teks).digest("hex"), diffLengkap: true };
    expect(await s.review("review-aman", { brief: b })).toEqual({
      sah: false,
      kode: "DIFF_TIDAK_LENGKAP",
    });
  });
});

describe("pengerasan M3b-3", () => {
  it("M4: peluncur sandbox slot `plan` (perencana) ditolak reviewer", async () => {
    const s = siap();
    const lokal = new PeluncurLokal();
    const plan = daftarkanPeluncurSandbox({
      sandbox: "plan" as const,
      jalankan: (spek: Parameters<PeluncurLokal["jalankan"]>[0]) => lokal.jalankan(spek),
    });
    await expect(
      s.review("review-aman", { lokalDisengaja: undefined, peluncur: plan }),
    ).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
    // review #68 B3: peluncur slot lain tak jatuh ke jalur `lokalDisengaja`.
    await expect(
      s.review("review-aman", { lokalDisengaja: true, peluncur: plan }),
    ).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
    expect(() => readFileSync(`${s.d.cwd}/echo.json`)).toThrow();
  });

  it("tanpa peluncur sandbox (atau PeluncurLokal) dan tanpa lokalDisengaja → ditolak sebelum apa pun", async () => {
    const s = siap();
    await expect(
      s.review("review-aman", { lokalDisengaja: undefined, peluncur: undefined as never }),
    ).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
    await expect(s.review("review-aman", { peluncur: undefined as never })).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
    await expect(
      s.review("review-aman", { lokalDisengaja: undefined, peluncur: new PeluncurLokal() }),
    ).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
    expect(() => readFileSync(`${s.d.cwd}/echo.json`)).toThrow();
  });

  it("hash brief dihitung daemon: hash pemanggil yang beda → ditolak", async () => {
    const s = siap();
    const b = { ...brief(`review-aman\nhead: ${s.sha}\n`), hash: "b".repeat(64) };
    await expect(s.review("review-aman", { brief: b })).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
  });

  it("stream terpotong → STREAM_TERPOTONG walau result sukses terbaca", async () => {
    expect(await siap().review("review-aman", { batasStream: { maksJumlahBaris: 1 } })).toEqual({
      sah: false,
      kode: "STREAM_TERPOTONG",
    });
  });

  it("diff tak lengkap: aman tidak sah, perlu_perbaikan tetap sah", async () => {
    const s = siap();
    const b = (sk: string) => brief(`${sk}\nhead: ${s.sha}\n`, false);
    expect(await s.review("review-aman", { brief: b("review-aman") })).toEqual({
      sah: false,
      kode: "DIFF_TIDAK_LENGKAP",
    });
    expect((await s.review("review-perlu", { brief: b("review-perlu") })).sah).toBe(true);
  });
});

describe("amanUntuk / sumberReviewer → gerbang butir 3", () => {
  const SHA = "c".repeat(40);
  const catatan = (o: Partial<CatatanReview> = {}) =>
    ({ task: "T-7", sha: SHA, putusan: "aman", ringkasan: "", temuan: [], ...o }) as CatatanReview;
  it.each([
    ["aman SHA sama", catatan(), true],
    ["perlu_perbaikan", catatan({ putusan: "perlu_perbaikan" }), false],
    ["SHA lain", catatan({ sha: "d".repeat(40) }), false],
    ["task lain", catatan({ task: "T-8" }), false],
    ["null", null, false],
    ["bukan objek", "aman", false],
  ])("%s", (_n, c, harap) => {
    expect(amanUntuk(c, "T-7", SHA)).toBe(harap);
  });

  it("pemeriksaReviewer: head = SHA review lolos; head lain tanpa update-merge sah = basi", async () => {
    const sumber = sumberReviewer(async (task, sha) => (sha === SHA ? catatan({ task }) : null));
    const periksa = pemeriksaReviewer(sumber);
    const fakta = {
      task: "T-7",
      direview: SHA,
      sha: SHA,
      updateMerge: { parentM: [], ujungMain: "e".repeat(40), catatan: null },
    };
    expect(await periksa(fakta as never)).toEqual({ lolos: true });
    expect(await periksa({ ...fakta, sha: "f".repeat(40) } as never)).toMatchObject({
      lolos: false,
    });
    const rusak = sumberReviewer(async () => {
      throw new Error("db");
    });
    expect(await rusak.aman("T-7", SHA)).toBe(false);
  });
});

describe("preset alat reviewer selaras deploy", () => {
  it("ALAT_REVIEWER tanpa Bash sama sekali; sama dengan sesi-lib kecuali entri Bash(git …) yang menunggu Z17", async () => {
    expect(ALAT_REVIEWER.some((a) => a.startsWith("Bash") || a === "Edit" || a === "Write")).toBe(
      false,
    );
    const L = await muat<LibSesi>("sesi-lib.mjs");
    const sesiLib = [...(L.ALAT.reviewer ?? [])].filter((a) => !a.startsWith("Bash(git "));
    expect([...ALAT_REVIEWER]).toEqual(sesiLib);
  });
});
