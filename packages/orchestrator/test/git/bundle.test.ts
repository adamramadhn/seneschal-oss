import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ambilBundle, bukaDir, salinBatas } from "../../src/index.js";
import { dirBaru } from "./helpers.js";

function siapkan() {
  const akar = dirBaru();
  const keluar = join(akar, "keluar");
  const tujuanDir = join(akar, "kar");
  mkdirSync(keluar);
  mkdirSync(tujuanDir, { mode: 0o700 });
  return { keluar, tujuan: join(tujuanDir, "salinan"), akar };
}
const kode = (f: () => void) => {
  try {
    f();
  } catch (e) {
    return (e as { kode?: string }).kode;
  }
};

describe("ambilBundle (N2)", () => {
  it("berkas biasa disalin utuh ke karantina (0600)", () => {
    const s = siapkan();
    writeFileSync(join(s.keluar, "h.bundle"), "isi bundle");
    ambilBundle(s.keluar, "h.bundle", s.tujuan, 1024);
    expect(readFileSync(s.tujuan, "utf8")).toBe("isi bundle");
  });

  it("symlink (walau menunjuk berkas sah) ditolak", () => {
    const s = siapkan();
    writeFileSync(join(s.akar, "nyata"), "x");
    symlinkSync(join(s.akar, "nyata"), join(s.keluar, "h.bundle"));
    expect(kode(() => ambilBundle(s.keluar, "h.bundle", s.tujuan, 1024))).toBe(
      "BUNDLE_BUKAN_BERKAS",
    );
    expect(existsSync(s.tujuan)).toBe(false);
  });

  it("FIFO ditolak dan TIDAK memblok (O_NONBLOCK)", () => {
    const s = siapkan();
    execFileSync("mkfifo", [join(s.keluar, "h.bundle")]);
    expect(kode(() => ambilBundle(s.keluar, "h.bundle", s.tujuan, 1024))).toBe(
      "BUNDLE_BUKAN_BERKAS",
    );
  });

  it("direktori, berkas tak ada, dan nama berbahaya ditolak", () => {
    const s = siapkan();
    mkdirSync(join(s.keluar, "d.bundle"));
    expect(kode(() => ambilBundle(s.keluar, "d.bundle", s.tujuan, 1024))).toBe(
      "BUNDLE_BUKAN_BERKAS",
    );
    expect(kode(() => ambilBundle(s.keluar, "tidak-ada", s.tujuan, 1024))).toBe(
      "BUNDLE_BUKAN_BERKAS",
    );
    expect(kode(() => ambilBundle(s.keluar, "../nyata", s.tujuan, 1024))).toBe(
      "ARGUMEN_TIDAK_VALID",
    );
  });

  it("berkas raksasa (sparse 8 GiB) ditolak dari fstat tanpa membaca", () => {
    const s = siapkan();
    const p = join(s.keluar, "h.bundle");
    writeFileSync(p, "");
    truncateSync(p, 8 * 1024 ** 3);
    expect(kode(() => ambilBundle(s.keluar, "h.bundle", s.tujuan, 64 << 20))).toBe(
      "BUNDLE_TERLALU_BESAR",
    );
    expect(existsSync(s.tujuan)).toBe(false);
  });

  it("direktori keluar symlink ditolak; salinan tidak menimpa berkas yang ada", () => {
    const s = siapkan();
    symlinkSync(s.keluar, join(s.akar, "tautan"));
    expect(kode(() => ambilBundle(join(s.akar, "tautan"), "h.bundle", s.tujuan, 1024))).toBe(
      "DIR_TIDAK_VALID",
    );
    writeFileSync(join(s.keluar, "h.bundle"), "x");
    writeFileSync(s.tujuan, "ada");
    expect(kode(() => ambilBundle(s.keluar, "h.bundle", s.tujuan, 1024))).toBe("GIT_GAGAL");
    expect(readFileSync(s.tujuan, "utf8")).toBe("ada");
  });
});

describe("bukaDir milikDaemon (untuk direktori log/karantina)", () => {
  it("menolak direktori yang dapat ditulis grup/lainnya", () => {
    const d = dirBaru();
    chmodSync(d, 0o700);
    expect(typeof bukaDir(d, { milikDaemon: true })).toBe("number");
    chmodSync(d, 0o770);
    expect(kode(() => bukaDir(d, { milikDaemon: true }))).toBe("DIR_TIDAK_VALID");
    expect(typeof bukaDir(d)).toBe("number"); // spool keluar milik sesi: tanpa cek pemilik
  });
});

describe("perbaikan review", () => {
  it("salinBatas: berkas yang tumbuh melewati batas saat dibaca → BUNDLE_TERLALU_BESAR", () => {
    const s = siapkan();
    const sumber = join(s.keluar, "besar");
    writeFileSync(sumber, Buffer.alloc(300 * 1024)); // lebih besar dari batas; fstat awal dilewati
    const src = openSync(sumber, "r");
    const dst = openSync(s.tujuan, "w");
    expect(kode(() => salinBatas(src, dst, 100 * 1024))).toBe("BUNDLE_TERLALU_BESAR");
    expect(kode(() => salinBatas(openSync(sumber, "r"), dst, 300 * 1024))).toBeUndefined(); // tepat di batas
  });

  it("hardlink (nlink > 1) ditolak", () => {
    const s = siapkan();
    writeFileSync(join(s.akar, "lain"), "x");
    linkSync(join(s.akar, "lain"), join(s.keluar, "h.bundle"));
    expect(kode(() => ambilBundle(s.keluar, "h.bundle", s.tujuan, 1024))).toBe(
      "BUNDLE_BUKAN_BERKAS",
    );
  });

  it("FIFO: proses terpisah dengan batas waktu, supaya macet = gagal (bukan hang)", () => {
    const s = siapkan();
    execFileSync("mkfifo", [join(s.keluar, "h.bundle")]);
    const kodeSumber = `
      import { ambilBundle } from ${JSON.stringify(new URL("../../src/git/bundle.ts", import.meta.url).href)};
      try { ambilBundle(${JSON.stringify(s.keluar)}, "h.bundle", ${JSON.stringify(s.tujuan)}, 1024); console.log("OK"); }
      catch (e) { console.log(e.kode); }`;
    const r = spawnSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", kodeSumber],
      {
        timeout: 15_000,
        encoding: "utf8",
      },
    );
    expect(r.error).toBeUndefined(); // ETIMEDOUT bila ambilBundle memblok pada FIFO
    expect(r.stdout.trim()).toBe("BUNDLE_BUKAN_BERKAS");
  });
});
