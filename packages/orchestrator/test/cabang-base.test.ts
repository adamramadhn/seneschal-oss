import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CABANG_BASE } from "../src/git/cabang.js";
import { CABANG_BASE as dariMirror } from "../src/git/mirror.js";

const SRC = join(import.meta.dirname, "..", "src");
/** Berkas yang menilai/menulis cabang base (mirror, klien PR, antrean, metadata, CI, merge). */
const PEMAKAI = [
  "antrean/mirror.ts",
  "antrean/metadata.ts",
  "antrean/ci.ts",
  "antrean/proses.ts",
  "antrean/rekonsiliasi.ts",
  "antrean/cairn.ts",
  "github/klien.ts",
  "git/mirror.ts",
];

describe("susulan #99: CABANG_BASE satu sumber", () => {
  it("git/mirror meneruskan konstanta yang sama; bernilai main (base lain belum didukung)", () => {
    expect(dariMirror).toBe(CABANG_BASE);
    expect(CABANG_BASE).toBe("main");
  });

  it('tak ada literal "main" sebagai cabang di pemakai base (antrean/github/git)', () => {
    for (const f of PEMAKAI) {
      const isi = readFileSync(join(SRC, f), "utf8");
      expect([f, isi.includes('"main"')]).toEqual([f, false]);
      expect([f, isi.includes("CABANG_BASE")]).toEqual([f, true]);
    }
    // Pemindaian luas: literal "main" di antrean/ dan github/ hanya nama field (berlaku.ts `main:` SHA).
    for (const dir of ["antrean", "github"])
      for (const f of readdirSync(join(SRC, dir)).filter((x) => x.endsWith(".ts"))) {
        const isi = readFileSync(join(SRC, dir, f), "utf8").replace(/v\.sha\(o, "main"\)/g, "");
        expect([`${dir}/${f}`, isi.includes('"main"')]).toEqual([`${dir}/${f}`, false]);
      }
  });
});
