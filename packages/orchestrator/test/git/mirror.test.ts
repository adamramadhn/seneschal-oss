import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  bersihkanSisaPack,
  bundleBasis,
  dalamKunciMirror,
  segarkanMirror,
  siapkanMirror,
} from "../../src/index.js";
import { commit, g, lingkungan } from "./helpers.js";

describe("mirror + bundle basis", () => {
  it("siapkan idempoten; segarkan mengikuti asal; bundle basis bisa di-clone", async () => {
    const e = await lingkungan();
    await siapkanMirror(e.k, e.mirror); // kedua kali: tidak apa-apa
    expect(g(e.mirror, "rev-parse", "refs/heads/main")).toBe(e.basis);
    expect(existsSync(join(e.masuk, "basis.bundle"))).toBe(true);
    expect(g(e.kerja, "rev-parse", "main")).toBe(e.basis);

    const baru = commit(e.asal, "B.md", "b\n");
    expect(await segarkanMirror(e.k, e.mirror, e.asal)).toBe(baru);
    const tujuan = join(e.masuk, "basis2.bundle");
    expect(await bundleBasis(e.k, e.mirror, tujuan)).toBe(baru);
    expect(g(e.akar, "bundle", "list-heads", tujuan)).toContain(baru);
  });

  it("argumen jahat ditolak (cabang, tujuan relatif)", async () => {
    const e = await lingkungan();
    await expect(segarkanMirror(e.k, e.mirror, e.asal, "--upload-pack=x")).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
    await expect(bundleBasis(e.k, e.mirror, "relatif.bundle")).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
  });
});

describe("kunci mirror dan SHA basis (perbaikan review)", () => {
  it("SHA basis selalu sama dengan isi bundle walau mirror bergerak bersamaan", async () => {
    const e = await lingkungan();
    for (let i = 0; i < 4; i++) {
      commit(e.asal, "B.md", `v${i}\n`);
      const tujuan = join(e.masuk, `b${i}.bundle`);
      const [sha] = await Promise.all([
        bundleBasis(e.k, e.mirror, tujuan),
        segarkanMirror(e.k, e.mirror, e.asal),
        bundleBasis(e.k, e.mirror, join(e.masuk, `c${i}.bundle`)),
      ]);
      const kepala = g(e.akar, "bundle", "list-heads", tujuan);
      expect(kepala.split("\n").map((l) => l.split(" ")[0])).toEqual([sha, sha]); // ref + HEAD
    }
  });

  it("dalamKunciMirror menserialkan operasi pada mirror yang sama (tanpa tumpang tindih)", async () => {
    const urutan: string[] = [];
    const kerja = (nama: string, ms: number) => () =>
      new Promise<void>((r) => {
        urutan.push(`mulai ${nama}`);
        setTimeout(() => {
          urutan.push(`selesai ${nama}`);
          r();
        }, ms);
      });
    const gagal = dalamKunciMirror("/m", () => Promise.reject(new Error("x"))).catch(() => {});
    await Promise.all([
      gagal,
      dalamKunciMirror("/m", kerja("a", 40)),
      dalamKunciMirror("/m", kerja("b", 1)),
    ]);
    expect(urutan).toEqual(["mulai a", "selesai a", "mulai b", "selesai b"]);
  });

  it("bersihkanSisaPack menghapus tmp_pack_* saja", async () => {
    const e = await lingkungan();
    const dir = join(e.mirror, "objects/pack");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "tmp_pack_abc"), "x");
    writeFileSync(join(dir, "pack-keep.pack"), "x");
    bersihkanSisaPack(e.mirror);
    expect(existsSync(join(dir, "tmp_pack_abc"))).toBe(false);
    expect(existsSync(join(dir, "pack-keep.pack"))).toBe(true);
  });
});
