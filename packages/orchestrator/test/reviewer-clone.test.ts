import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ambilFaktaDiff,
  ambilPatchReview,
  bangunBriefReviewer,
  bundleReview,
  hapusCloneReview,
  headClone,
  jalankanReview,
  PeluncurLokal,
  refReview,
  segarkanMirror,
  siapkanCloneReview,
} from "../src/index.js";
import { commit, g, lingkungan } from "./git/helpers.js";
import { BINER_PALSU, UUID_A } from "./helpers.js";

const sha256 = (t: string) => createHash("sha256").update(t).digest("hex");

/** Mirror dengan `main` + cabang `fitur` (head PR) yang daemon ambil sendiri dari asal. */
async function siap() {
  const e = await lingkungan();
  g(e.asal, "checkout", "-qb", "fitur");
  writeFileSync(join(e.asal, ".gitattributes"), "* filter=jahat diff=jahat\n");
  commit(e.asal, "a.ts", "export const a = 1;\n", "fitur");
  const sha = await segarkanMirror(e.k, e.mirror, e.asal, "fitur");
  const bundle = join(e.masuk, "review.bundle");
  return { ...e, sha, bundle };
}
const kode = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (x) {
    return (x as { kode?: string }).kode;
  }
};
function semuaBacaSaja(dir: string): boolean {
  if (statSync(dir).mode & 0o222) return false;
  return readdirSync(dir, { withFileTypes: true }).every((x) =>
    x.isSymbolicLink()
      ? true
      : x.isDirectory()
        ? semuaBacaSaja(join(dir, x.name))
        : !(statSync(join(dir, x.name)).mode & 0o222),
  );
}

describe("bundleReview (M3b): tepat satu ref pada SHA daemon", () => {
  it("satu head = SHA, ref sementara di mirror dihapus lagi", async () => {
    const s = await siap();
    await bundleReview(s.k, s.mirror, "T-7", s.sha, s.bundle);
    expect(g(s.akar, "bundle", "list-heads", s.bundle)).toBe(`${s.sha} ${refReview("T-7")}`);
    expect(() => g(s.mirror, "rev-parse", "--verify", "--quiet", refReview("T-7"))).toThrow();
  });

  it("SHA tak ada di mirror → REF_SALAH tanpa berkas; argumen jahat / tujuan sudah ada → ARGUMEN_TIDAK_VALID", async () => {
    const s = await siap();
    expect(await kode(bundleReview(s.k, s.mirror, "T-7", "e".repeat(40), s.bundle))).toBe(
      "REF_SALAH",
    );
    expect(() => statSync(s.bundle)).toThrow();
    for (const [task, sha, tujuan] of [
      ["T-0", s.sha, s.bundle],
      ["T-7", "HEAD", s.bundle],
      ["T-7", s.sha, "relatif.bundle"],
    ] as const) {
      expect(await kode(bundleReview(s.k, s.mirror, task, sha, tujuan))).toBe(
        "ARGUMEN_TIDAK_VALID",
      );
    }
    writeFileSync(s.bundle, "x");
    expect(await kode(bundleReview(s.k, s.mirror, "T-7", s.sha, s.bundle))).toBe(
      "ARGUMEN_TIDAK_VALID",
    );
  });
});

describe("siapkanCloneReview (M3b): clone baru, SHA persis, baca-saja", () => {
  it("HEAD lepas = SHA; seluruh pohon (termasuk .git) baca-saja; filter dari .gitattributes tak berjalan", async () => {
    const s = await siap();
    await bundleReview(s.k, s.mirror, "T-7", s.sha, s.bundle);
    const clone = join(s.akar, "review");
    expect(await siapkanCloneReview(s.k, s.bundle, "T-7", s.sha, clone)).toBe(s.sha);
    expect(await headClone(s.k, clone)).toBe(s.sha);
    expect(() => g(clone, "symbolic-ref", "-q", "HEAD")).toThrow(); // HEAD lepas
    expect(semuaBacaSaja(clone)).toBe(true);
    hapusCloneReview(clone);
  }, 30_000);

  it("hapusCloneReview menghapus pohon baca-saja", async () => {
    const s = await siap();
    await bundleReview(s.k, s.mirror, "T-7", s.sha, s.bundle);
    const clone = join(s.akar, "review");
    await siapkanCloneReview(s.k, s.bundle, "T-7", s.sha, clone);
    hapusCloneReview(clone);
    expect(() => statSync(clone)).toThrow();
  });

  it("SHA leluhur (basis) atau tak ada / bundle task lain / tujuan sudah ada atau induk hilang → galat, tanpa sisa", async () => {
    const s = await siap();
    await bundleReview(s.k, s.mirror, "T-7", s.sha, s.bundle);
    const clone = join(s.akar, "review");
    for (const lain of [s.basis, "e".repeat(40)]) {
      expect(await kode(siapkanCloneReview(s.k, s.bundle, "T-7", lain, clone))).toBe("REF_SALAH");
      expect(() => statSync(clone)).toThrow();
    }
    expect(await kode(siapkanCloneReview(s.k, s.bundle, "T-8", s.sha, clone))).toBe("BUNDLE_RUSAK");
    expect(() => statSync(clone)).toThrow();
    mkdirSync(clone);
    expect(await kode(siapkanCloneReview(s.k, s.bundle, "T-7", s.sha, clone))).toBe(
      "ARGUMEN_TIDAK_VALID",
    );
    expect(
      await kode(siapkanCloneReview(s.k, s.bundle, "T-7", s.sha, join(s.akar, "x", "y"))),
    ).toBe("ARGUMEN_TIDAK_VALID");
  });
});

describe("ambilPatchReview (M3b-3)", () => {
  it("patch dari mirror dengan opsi N3b; melebihi batas → null; argumen jahat → ARGUMEN_TIDAK_VALID", async () => {
    const s = await siap();
    const p = await ambilPatchReview(s.k, s.mirror, s.basis, s.sha);
    expect(p).toContain("diff --git a/a.ts b/a.ts");
    expect(await ambilPatchReview(s.k, s.mirror, s.basis, s.sha, 10)).toBeNull();
    expect(await kode(ambilPatchReview(s.k, s.mirror, "--output=/x", s.sha))).toBe(
      "ARGUMEN_TIDAK_VALID",
    );
  });
});

describe("alur sisi daemon: mirror → bundle → clone → brief (fakta M3a) → jalankanReview", () => {
  it("putusan aman terikat SHA daemon; brief memuat fakta diff mirror", async () => {
    const s = await siap();
    await bundleReview(s.k, s.mirror, "T-7", s.sha, s.bundle);
    const clone = join(s.akar, "review");
    await siapkanCloneReview(s.k, s.bundle, "T-7", s.sha, clone);
    const fakta = await ambilFaktaDiff(s.k, s.mirror, s.basis, s.sha);
    const patch = await ambilPatchReview(s.k, s.mirror, fakta.mergeBase, s.sha);
    expect(patch).toContain("+export const a = 1;");
    const brief = bangunBriefReviewer({
      task: "T-7",
      sha: s.sha,
      fakta,
      patch,
      kriteria: ["a ada"],
    });
    expect(brief.teks).toContain('- A "a.ts" +1 -0');
    const kerja = join(s.akar, "netral");
    const log = join(s.akar, "log");
    mkdirSync(kerja);
    mkdirSync(log, { mode: 0o700 });
    const h = await jalankanReview({
      task: "T-7",
      sha: s.sha,
      brief: {
        ...brief,
        teks: `review-aman\n${brief.teks}`,
        hash: sha256(`review-aman\n${brief.teks}`),
      },
      peluncur: new PeluncurLokal(),
      lokalDisengaja: true,
      sesiPenulis: [],
      git: s.k,
      cwdNetral: kerja,
      clone,
      dirLog: log,
      model: "opus",
      effort: "high",
      sesiId: UUID_A,
      batasWaktuDetik: 20,
      biner: BINER_PALSU,
    });
    expect(h.sah && [h.catatan.sha, h.catatan.putusan]).toEqual([s.sha, "aman"]);
    hapusCloneReview(clone);
  }, 30_000);
});
