import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type KodeGalatGit, terimaBundle } from "../../src/index.js";
import { commit, g, lingkungan } from "./helpers.js";

type Env = Awaited<ReturnType<typeof lingkungan>>;
type Batas = NonNullable<Parameters<typeof terimaBundle>[1]["batas"]>;

const terima = (e: Env, o: { batas?: Batas; task?: string; nama?: string } = {}) =>
  terimaBundle(e.k, {
    task: o.task ?? e.task,
    basis: e.basis,
    dirKeluar: e.keluar,
    namaBundle: o.nama ?? "hasil.bundle",
    mirror: e.mirror,
    dirKarantina: e.karantina,
    batas: o.batas,
  });

async function kode(p: Promise<unknown>): Promise<KodeGalatGit | "OK"> {
  try {
    await p;
    return "OK";
  } catch (e) {
    return (e as { kode: KodeGalatGit }).kode;
  }
}

describe("alur sukses (bundle basis → clone → commit → bundle keluar → verifikasi → mirror)", () => {
  it("lolos; ref karantina ada di mirror; main mirror tidak berubah; karantina dibersihkan", async () => {
    const e = await lingkungan();
    const c1 = commit(e.kerja, "a.txt", "satu\n");
    const c2 = commit(e.kerja, "b.txt", "dua\n");
    e.bundelKeluar();
    const h = await terima(e);
    expect(h).toMatchObject({ ref: "refs/karantina/T-7", tip: c2, jumlahCommit: 2 });
    expect(g(e.mirror, "rev-parse", "refs/karantina/T-7")).toBe(c2);
    expect(g(e.mirror, "merge-base", e.basis, c1)).toBe(e.basis);
    expect(g(e.mirror, "rev-parse", "refs/heads/main")).toBe(e.basis);
    expect(readdirSync(e.karantina)).toEqual([]);
  });
});

describe("penolakan: kode galat tetap", () => {
  it("bundle symlink / FIFO / direktori → BUNDLE_BUKAN_BERKAS (tanpa macet)", async () => {
    const e = await lingkungan();
    commit(e.kerja, "a.txt", "x\n");
    e.bundelKeluar("asli.bundle");
    symlinkSync(join(e.keluar, "asli.bundle"), join(e.keluar, "tautan.bundle"));
    execFileSync("mkfifo", [join(e.keluar, "fifo.bundle")]);
    mkdirSync(join(e.keluar, "dir.bundle"));
    for (const nama of ["tautan.bundle", "fifo.bundle", "dir.bundle"]) {
      expect(await kode(terima(e, { nama }))).toBe("BUNDLE_BUKAN_BERKAS");
    }
    expect(await kode(terima(e, { nama: "asli.bundle" }))).toBe("OK"); // kontrol
  });

  it("bundle raksasa (sparse) → BUNDLE_TERLALU_BESAR", async () => {
    const e = await lingkungan();
    const p = join(e.keluar, "hasil.bundle");
    writeFileSync(p, "");
    truncateSync(p, 4 * 1024 ** 3);
    expect(await kode(terima(e))).toBe("BUNDLE_TERLALU_BESAR");
  });

  it("bundle rusak (bukan bundle / terpotong) → BUNDLE_RUSAK", async () => {
    const e = await lingkungan();
    writeFileSync(join(e.keluar, "hasil.bundle"), "bukan bundle sama sekali\n");
    expect(await kode(terima(e))).toBe("BUNDLE_RUSAK");
    commit(e.kerja, "a.txt", Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 7919) % 251)));
    e.bundelKeluar("utuh.bundle");
    const utuh = readFileSync(join(e.keluar, "utuh.bundle"));
    writeFileSync(join(e.keluar, "putus.bundle"), utuh.subarray(0, utuh.length - 60));
    expect(await kode(terima(e, { nama: "putus.bundle" }))).toBe("BUNDLE_RUSAK");
  });

  it("dua ref, ref salah nama, ref task lain, tanpa ref sah → REF_SALAH", async () => {
    const e = await lingkungan();
    commit(e.kerja, "a.txt", "x\n");
    g(e.kerja, "branch", "seneschal/T-8");
    g(e.kerja, "branch", "lain");
    const r = (...ref: string[]) =>
      e.bundelKeluar(
        `${ref.join("_").replaceAll("/", "-")}.bundle`,
        ...ref.map((x) => `${e.basis}..${x}`),
      );
    r("seneschal/T-7", "seneschal/T-8");
    r("seneschal/T-8");
    r("lain");
    expect(await kode(terima(e, { nama: "seneschal-T-7_seneschal-T-8.bundle" }))).toBe("REF_SALAH");
    expect(await kode(terima(e, { nama: "seneschal-T-8.bundle" }))).toBe("REF_SALAH");
    expect(await kode(terima(e, { nama: "lain.bundle" }))).toBe("REF_SALAH");
    // bundle dengan HEAD ikut (`--all`-style) juga bukan "tepat satu ref"
    g(
      e.kerja,
      "bundle",
      "create",
      "-q",
      join(e.keluar, "kepala.bundle"),
      "HEAD",
      "seneschal/T-7",
      "--not",
      e.basis,
    );
    expect(await kode(terima(e, { nama: "kepala.bundle" }))).toBe("REF_SALAH");
  });

  it("task tak valid / basis tak valid → ARGUMEN_TIDAK_VALID", async () => {
    const e = await lingkungan();
    expect(await kode(terima(e, { task: "T-7/../x" }))).toBe("ARGUMEN_TIDAK_VALID");
    expect(await kode(terimaBundle(e.k, { ...basisPalsu(e) }))).toBe("ARGUMEN_TIDAK_VALID");
  });

  it("basis bukan leluhur (riwayat yatim) → BASIS_BUKAN_LELUHUR", async () => {
    const e = await lingkungan();
    g(e.kerja, "checkout", "-q", "--orphan", "yatim");
    commit(e.kerja, "x.txt", "yatim\n");
    g(e.kerja, "branch", "-M", "seneschal/T-7");
    e.bundelKeluar("hasil.bundle", "seneschal/T-7");
    expect(await kode(terima(e))).toBe("BASIS_BUKAN_LELUHUR");
  });

  it("tanpa commit baru → TANPA_COMMIT", async () => {
    const e = await lingkungan(); // branch task masih di basis; bundle penuh (tanpa prasyarat)
    e.bundelKeluar("kosong.bundle", "seneschal/T-7");
    expect(await kode(terima(e, { nama: "kosong.bundle" }))).toBe("TANPA_COMMIT");
  });

  it("terlalu banyak commit → COMMIT_TERLALU_BANYAK", async () => {
    const e = await lingkungan();
    commit(e.kerja, "a.txt", "1\n");
    e.bundelKeluar("satu.bundle");
    expect(await kode(terima(e, { nama: "satu.bundle", batas: { jumlahCommit: 5 } }))).toBe("OK");
    for (let i = 0; i < 6; i++) commit(e.kerja, "a.txt", `v${i}\n`);
    e.bundelKeluar("banyak.bundle");
    expect(await kode(terima(e, { nama: "banyak.bundle", batas: { jumlahCommit: 5 } }))).toBe(
      "COMMIT_TERLALU_BANYAK",
    );
  });

  it("terlalu banyak objek → OBJEK_TERLALU_BANYAK", async () => {
    const e = await lingkungan();
    for (let i = 0; i < 30; i++) writeFileSync(join(e.kerja, `f${i}.txt`), `isi ${i}\n`);
    commit(e.kerja, "f.txt", "x\n");
    e.bundelKeluar();
    expect(await kode(terima(e, { batas: { jumlahObjek: 20 } }))).toBe("OBJEK_TERLALU_BANYAK");
    expect(await kode(terima(e, { batas: { jumlahObjek: 100 } }))).toBe("OK");
  });

  it("objek besar → OBJEK_TERLALU_BESAR", async () => {
    const e = await lingkungan();
    commit(
      e.kerja,
      "besar.bin",
      Buffer.from(Array.from({ length: 3 << 20 }, (_, i) => (i * 2654435761) >>> 24)),
    );
    e.bundelKeluar();
    expect(await kode(terima(e, { batas: { objekByte: 1 << 20 } }))).toBe("OBJEK_TERLALU_BESAR");
    expect(await kode(terima(e, { batas: { objekByte: 8 << 20 } }))).toBe("OK");
  });

  it("bom kompresi (blob nol 32 MiB, bundle kecil) → OBJEK_TERLALU_BESAR; mirror tak tersentuh", async () => {
    const e = await lingkungan();
    commit(e.kerja, "nol.bin", Buffer.alloc(32 << 20));
    e.bundelKeluar();
    expect(statSync(join(e.keluar, "hasil.bundle")).size).toBeLessThan(1 << 20); // 32 MiB → < 1 MiB
    expect(await kode(terima(e))).toBe("OBJEK_TERLALU_BESAR");
    expect(g(e.mirror, "for-each-ref", "refs/karantina")).toBe("");
    expect(g(e.mirror, "count-objects", "-v")).toMatch(/size-pack: [0-9]+/);
    expect(
      Number(/size-pack: ([0-9]+)/.exec(g(e.mirror, "count-objects", "-v"))?.[1]),
    ).toBeLessThan(64);
  });

  it("objek cacat strict (mode berpadding nol) → FSCK_GAGAL", async () => {
    const e = await lingkungan();
    const id = execFileSync("git", ["-C", e.kerja, "hash-object", "-w", "--stdin"], {
      input: "x\n",
    })
      .toString()
      .trim();
    const tree = execFileSync(
      "git",
      ["-C", e.kerja, "hash-object", "-t", "tree", "--literally", "-w", "--stdin"],
      {
        input: Buffer.concat([Buffer.from("0100644 b\0"), Buffer.from(id, "hex")]),
      },
    )
      .toString()
      .trim();
    const c = g(e.kerja, "commit-tree", tree, "-p", e.basis, "-m", "cacat");
    g(e.kerja, "update-ref", "refs/heads/seneschal/T-7", c);
    e.bundelKeluar();
    expect(await kode(terima(e))).toBe("FSCK_GAGAL");
    expect(g(e.mirror, "for-each-ref", "refs/karantina")).toBe("");
  });

  it("batas waktu git → GIT_BATAS_WAKTU (karantina tetap dibersihkan)", async () => {
    const e = await lingkungan();
    commit(e.kerja, "a.txt", "x\n");
    e.bundelKeluar();
    const lambat = { ...e.k, batasWaktuMs: 1 };
    const h = terimaBundle(lambat, {
      task: e.task,
      basis: e.basis,
      dirKeluar: e.keluar,
      namaBundle: "hasil.bundle",
      mirror: e.mirror,
      dirKarantina: e.karantina,
    });
    expect(await kode(h)).toBe("GIT_BATAS_WAKTU");
    expect(existsSync(e.karantina) && readdirSync(e.karantina)).toEqual([]);
  });
});

const basisPalsu = (e: Env) => ({
  task: e.task,
  basis: "bukan-sha",
  dirKeluar: e.keluar,
  namaBundle: "hasil.bundle",
  mirror: e.mirror,
  dirKarantina: e.karantina,
});

describe("batas total, workflow, batas memori (perbaikan review)", () => {
  it("total tak terkompresi melebihi batas → TOTAL_TERLALU_BESAR walau tiap objek kecil dan bundle mungil", async () => {
    const e = await lingkungan();
    for (let i = 0; i < 4; i++) {
      const isi = Buffer.alloc(600 << 10);
      isi[0] = i + 1; // beda satu byte → objek berbeda, bundle tetap kecil
      writeFileSync(join(e.kerja, `n${i}.bin`), isi);
    }
    commit(e.kerja, "x.txt", "x\n");
    e.bundelKeluar();
    expect(statSync(join(e.keluar, "hasil.bundle")).size).toBeLessThan(100 << 10);
    const batas = { objekByte: 1 << 20, totalByte: 2 << 20 };
    expect(await kode(terima(e, { batas }))).toBe("TOTAL_TERLALU_BESAR");
    expect(g(e.mirror, "for-each-ref", "refs/karantina")).toBe(""); // tidak dipromosikan
    expect(await kode(terima(e, { batas: { ...batas, totalByte: 4 << 20 } }))).toBe("OK");
  });

  it("perubahan di .github/workflows (tambah, ubah, hapus, di commit tengah) → WORKFLOW_DILARANG", async () => {
    const e = await lingkungan();
    mkdirSync(join(e.kerja, ".github/lain"), { recursive: true });
    commit(e.kerja, ".github/lain/x.yml", "bukan workflow\n");
    e.bundelKeluar("aman.bundle");
    expect(await kode(terima(e, { nama: "aman.bundle" }))).toBe("OK"); // kontrol: .github lain boleh
    mkdirSync(join(e.kerja, ".github/workflows"), { recursive: true });
    commit(e.kerja, ".github/workflows/ci.yml", "on: push\n");
    e.bundelKeluar("tambah.bundle");
    expect(await kode(terima(e, { nama: "tambah.bundle" }))).toBe("WORKFLOW_DILARANG");
    g(e.kerja, "rm", "-q", ".github/workflows/ci.yml"); // dihapus lagi di commit akhir: net kosong
    g(e.kerja, "commit", "-qm", "hapus");
    e.bundelKeluar("tengah.bundle");
    expect(await kode(terima(e, { nama: "tengah.bundle" }))).toBe("WORKFLOW_DILARANG");
  });

  it("tanpa prlimit ditolak (fail-closed) kecuali opt-out eksplisit", async () => {
    const e = await lingkungan();
    commit(e.kerja, "a.txt", "x\n");
    e.bundelKeluar();
    const tanpa = { ...e.k, prlimit: null };
    expect(await kode(terimaBundle(tanpa, { ...req(e) }))).toBe("BATAS_MEMORI_TIDAK_ADA");
    const optOut = { ...tanpa, tanpaBatasMemoriHanyaTes: true };
    expect(await kode(terimaBundle(optOut, { ...req(e) }))).toBe("OK");
  });

  it.skipIf(process.geteuid?.() === 0)(
    "galat mentah (mkdtemp EACCES) di batas publik menjadi GIT_GAGAL tanpa pesan mentah",
    async () => {
      const e = await lingkungan();
      commit(e.kerja, "a.txt", "x\n");
      e.bundelKeluar();
      chmodSync(e.karantina, 0o500); // lolos cek milikDaemon, tetapi mkdtemp gagal (galat Node mentah)
      const h = terimaBundle(e.k, req(e));
      await expect(h).rejects.toMatchObject({ kode: "GIT_GAGAL", detail: "EACCES" });
      await h.catch((x) => expect(String(x.message)).toBe("GIT_GAGAL"));
      chmodSync(e.karantina, 0o700);
    },
  );
});

const req = (e: Env) => ({
  task: e.task,
  basis: e.basis,
  dirKeluar: e.keluar,
  namaBundle: "hasil.bundle",
  mirror: e.mirror,
  dirKarantina: e.karantina,
});
