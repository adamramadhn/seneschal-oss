import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BUTIR_GERBANG,
  type CatatanUpdateMerge,
  type FaktaGerbang,
  gerbangBawaan,
  himpunanSama,
  jalankanGerbang,
  KODE_PUTUSAN_BERLAKU,
  konfigGit,
  mirrorGit,
  pemeriksaReviewer,
  pemeriksaSensitif,
  putusanBerlaku,
} from "../src/index.js";
import { commit, dirBaru, g } from "./git/helpers.js";

// biome-ignore lint/suspicious/noExplicitAny: masukan rusak
type Apa = any;

const X = "a".repeat(40);
const MAIN = "b".repeat(40);
const M = "c".repeat(40);
const LAIN = "d".repeat(40);
const BASIS = "e".repeat(40);
const catatan = (o: Apa = {}): CatatanUpdateMerge => ({
  sha: M,
  dariHead: X,
  main: MAIN,
  bersih: true,
  dibuatMs: 1,
  ...o,
});
const fakta = (o: Apa = {}) => ({ parentM: [X, MAIN], ujungMain: MAIN, catatan: catatan(), ...o });

/** Repo kerja + mirror bare; X di `refs/karantina/T-7` di atas basis; `main` maju terpisah. */
function siapkan(o: { konflik?: boolean; mainMaju?: boolean } = {}) {
  const akar = dirBaru();
  const kerja = join(akar, "kerja");
  g(akar, "init", "-q", "-b", "main", kerja);
  const basis = commit(kerja, "a.txt", "1\n");
  g(kerja, "switch", "-q", "-c", "fitur");
  const x = commit(kerja, "b.txt", "fitur\n");
  g(kerja, "switch", "-q", "main");
  const main =
    o.mainMaju === false ? basis : commit(kerja, o.konflik ? "b.txt" : "c.txt", "main\n");
  const mirror = join(akar, "mirror.git");
  g(akar, "init", "-q", "--bare", mirror);
  g(kerja, "push", "-q", mirror, `${x}:refs/karantina/T-7`, "main:refs/heads/main");
  const m = mirrorGit(konfigGit(), mirror, kerja);
  const ref = () => g(mirror, "rev-parse", "refs/karantina/T-7");
  const jumlahObjek = () => g(mirror, "count-objects", "-v");
  return { kerja, mirror, m, x, main, basis, ref, jumlahObjek };
}

describe("updateMerge di mirror bare (N3c)", () => {
  it("bersih: M = commit-tree -p X -p main (^1 = X, ^2 = main), tree gabungan, ref karantina X → M", async () => {
    const s = siapkan();
    const r = await s.m.updateMerge("T-7", s.x, s.main);
    expect(r.hasil).toBe("bersih");
    const sha = (r as { sha: string }).sha;
    expect(await s.m.parent(sha)).toEqual([s.x, s.main]);
    expect(g(s.mirror, "ls-tree", "--name-only", sha).split("\n")).toEqual([
      "a.txt",
      "b.txt",
      "c.txt",
    ]);
    expect(s.ref()).toBe(sha);
    expect(await s.m.leluhur(s.x, sha)).toBe(true); // push fast-forward
    expect(
      putusanBerlaku(s.x, sha, {
        parentM: [s.x, s.main],
        ujungMain: s.main,
        catatan: catatan({ sha, dariHead: s.x, main: s.main }),
      }),
    ).toEqual({ lolos: true });
  });

  it("tree / mergeTree: bersih = tree M; konflik = null", async () => {
    const s = siapkan();
    const sha = ((await s.m.updateMerge("T-7", s.x, s.main)) as { sha: string }).sha;
    expect(await s.m.mergeTree(s.x, s.main)).toBe(await s.m.tree(sha));
    const k = siapkan({ konflik: true });
    expect(await k.m.mergeTree(k.x, k.main)).toBeNull();
    await expect(k.m.tree("abc")).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
  });

  it("kembalikanUpdateMerge: ref M → X hanya bila masih M (CAS)", async () => {
    const s = siapkan();
    const sha = ((await s.m.updateMerge("T-7", s.x, s.main)) as { sha: string }).sha;
    await expect(s.m.kembalikanUpdateMerge("T-7", s.main, s.x)).rejects.toMatchObject({
      kode: "REF_SALAH",
    });
    expect(s.ref()).toBe(sha);
    await s.m.kembalikanUpdateMerge("T-7", sha, s.x);
    expect(s.ref()).toBe(s.x);
    await expect(s.m.kembalikanUpdateMerge("..", sha, s.x)).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
  });

  it("konflik: hasil konflik, ref karantina tetap X", async () => {
    const s = siapkan({ konflik: true });
    expect(await s.m.updateMerge("T-7", s.x, s.main)).toEqual({ hasil: "konflik" });
    expect(s.ref()).toBe(s.x);
  });

  it("main sama dengan basis (leluhur X): tidak_perlu, tanpa commit baru", async () => {
    const s = siapkan({ mainMaju: false });
    expect(await s.m.updateMerge("T-7", s.x, s.main)).toEqual({ hasil: "tidak_perlu" });
    expect(s.ref()).toBe(s.x);
  });

  it("ref karantina bukan X (mis. sudah M) → galat REF_SALAH, tak menimpa", async () => {
    const s = siapkan();
    await expect(s.m.updateMerge("T-7", s.basis, s.main)).rejects.toMatchObject({
      kode: "REF_SALAH",
    });
    expect(s.ref()).toBe(s.x);
    await expect(s.m.updateMerge("T-01", s.x, s.main)).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
    await expect(s.m.updateMerge("T-7", "abc", s.main)).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
  });

  it("rantai: main bergerak lagi, M2 dari M1 → putusanBerlaku(X, M2) tidak sah (R5)", async () => {
    const s = siapkan();
    const m1 = ((await s.m.updateMerge("T-7", s.x, s.main)) as { sha: string }).sha;
    const main2 = commit(s.kerja, "d.txt", "lagi\n");
    g(s.kerja, "push", "-q", s.mirror, "main:refs/heads/main");
    const m2 = ((await s.m.updateMerge("T-7", m1, main2)) as { sha: string }).sha;
    const f = {
      parentM: await s.m.parent(m2),
      ujungMain: main2,
      catatan: catatan({ sha: m2, dariHead: m1, main: main2 }),
    };
    expect(putusanBerlaku(s.x, m2, f)).toEqual({ lolos: false, kode: "UPDATE_PARENT1_SALAH" });
  });
});

describe("putusanBerlaku (§5.3, V3)", () => {
  const gagal = (kode: string) => ({ lolos: false, kode });
  const tabel: [string, string, string, Apa, Apa][] = [
    ["langsung (M == X)", X, X, fakta({ parentM: [BASIS], catatan: null }), { lolos: true }],
    ["update-merge sah", X, M, fakta(), { lolos: true }],
    [
      "rantai: M^1 = M1, bukan X",
      X,
      M,
      fakta({ parentM: [LAIN, MAIN] }),
      gagal("UPDATE_PARENT1_SALAH"),
    ],
    [
      "parent tertukar (^1 = main, ^2 = X)",
      X,
      M,
      fakta({ parentM: [MAIN, X] }),
      gagal("UPDATE_PARENT1_SALAH"),
    ],
    [
      "M^2 ≠ ujung main (main bergerak lagi)",
      X,
      M,
      fakta({ ujungMain: LAIN }),
      gagal("UPDATE_PARENT2_SALAH"),
    ],
    ["1 parent", X, M, fakta({ parentM: [X] }), gagal("UPDATE_BUKAN_MERGE_COMMIT")],
    ["3 parent", X, M, fakta({ parentM: [X, MAIN, LAIN] }), gagal("UPDATE_BUKAN_MERGE_COMMIT")],
    ["M tak tercatat daemon", X, M, fakta({ catatan: null }), gagal("UPDATE_TIDAK_DICATAT")],
    [
      "catatan untuk SHA lain",
      X,
      M,
      fakta({ catatan: catatan({ sha: LAIN }) }),
      gagal("UPDATE_TIDAK_DICATAT"),
    ],
    [
      "catatan dari head lain",
      X,
      M,
      fakta({ catatan: catatan({ dariHead: LAIN }) }),
      gagal("UPDATE_TIDAK_DICATAT"),
    ],
    [
      "catatan main lain",
      X,
      M,
      fakta({ catatan: catatan({ main: LAIN }) }),
      gagal("UPDATE_TIDAK_DICATAT"),
    ],
    [
      "merge tidak bersih",
      X,
      M,
      fakta({ catatan: catatan({ bersih: false }) }),
      gagal("UPDATE_TIDAK_BERSIH"),
    ],
    ["X pendek", X.slice(0, 7), M, fakta(), gagal("MASUKAN_TIDAK_VALID")],
    ["M huruf besar", X, M.toUpperCase(), fakta(), gagal("MASUKAN_TIDAK_VALID")],
    ["parent memuat M sendiri", X, M, fakta({ parentM: [X, M] }), gagal("MASUKAN_TIDAK_VALID")],
    ["M == X tapi fakta rusak", X, X, fakta({ ujungMain: "x" }), gagal("MASUKAN_TIDAK_VALID")],
    [
      "catatan bersih bukan boolean",
      X,
      M,
      fakta({ catatan: catatan({ bersih: "true" }) }),
      gagal("MASUKAN_TIDAK_VALID"),
    ],
    ["fakta null", X, M, null, gagal("MASUKAN_TIDAK_VALID")],
  ];
  const teruji = new Set<string>();
  it.each(tabel)("%s", (_, x, m, f, harapan) => {
    const h = putusanBerlaku(x, m, f);
    if (!h.lolos) teruji.add(h.kode);
    expect(h).toEqual(harapan);
  });
  it("setiap kode punya baris tes", () => {
    for (const k of KODE_PUTUSAN_BERLAKU) expect(teruji, k).toContain(k);
  });

  it("himpunanSama: persis, tanpa normalisasi; rusak → false", () => {
    expect(himpunanSama(["a", "b"], ["b", "a"])).toBe(true);
    expect(himpunanSama([], [])).toBe(true);
    expect(himpunanSama(["a"], ["a", "b"])).toBe(false);
    expect(himpunanSama(["a"], ["A"])).toBe(false);
    expect(himpunanSama(["a", "a"], ["a", "b"])).toBe(false);
    expect(himpunanSama([1], [1])).toBe(false);
    expect(himpunanSama("a", ["a"])).toBe(false);
  });
});

describe("pemeriksa butir 3 (reviewer) dan 5 (sensitif)", () => {
  const f = (o: Partial<FaktaGerbang> = {}) =>
    ({ task: "T-7", sha: M, direview: X, updateMerge: fakta(), ...o }) as FaktaGerbang;

  it("gerbang bawaan tanpa sumber tetap GERBANG_BELUM_ADA", async () => {
    const h = await jalankanGerbang(gerbangBawaan(), f(), 100, ["reviewer", "sensitif"]);
    expect(h.hasil.reviewer).toEqual({ lolos: false, kode: "GERBANG_BELUM_ADA" });
    expect(h.hasil.sensitif).toEqual({ lolos: false, kode: "GERBANG_BELUM_ADA" });
  });

  it("reviewer: AMAN untuk X dan M sah → lolos; tanpa AMAN / rantai / sumber melempar → gagal", async () => {
    const aman = (ok: unknown) => ({
      aman: async (_t: string, sha: string) => (sha === X ? ok : false) as boolean,
    });
    expect(await pemeriksaReviewer(aman(true))(f())).toEqual({ lolos: true });
    expect(
      await pemeriksaReviewer(aman(true))(
        f({ sha: X, updateMerge: fakta({ parentM: [BASIS], catatan: null }) }),
      ),
    ).toEqual({ lolos: true });
    expect(await pemeriksaReviewer(aman("ya"))(f())).toEqual({
      lolos: false,
      kode: "REVIEWER_BELUM_AMAN",
    });
    const rantai = f({ updateMerge: fakta({ parentM: [LAIN, MAIN] }) });
    expect(await pemeriksaReviewer(aman(true))(rantai)).toEqual({
      lolos: false,
      kode: "UPDATE_PARENT1_SALAH",
    });
    const lempar = gerbangBawaan({
      reviewer: {
        aman: () => {
          throw new Error("x");
        },
      },
    });
    expect((await jalankanGerbang(lempar, f(), 100, ["reviewer"])).hasil.reviewer).toEqual({
      lolos: false,
      kode: "PEMERIKSA_GALAT",
    });
  });

  it("sensitif: tanpa berkas sensitif → lolos; kartu hilang / berkas beda / M tak sah → gagal", async () => {
    const s = (berkas: unknown, kartu: unknown) => ({
      berkas: async () => berkas as string[],
      kartu: async (_t: string, sha: string) => (sha === X ? kartu : null) as string[] | null,
    });
    const p = (b: unknown, k: unknown, o: Partial<FaktaGerbang> = {}) =>
      pemeriksaSensitif(s(b, k))(f(o));
    expect(await p([], null)).toEqual({ lolos: true });
    expect(await p(["auth.ts"], null)).toEqual({ lolos: false, kode: "SENSITIF_TANPA_APPROVAL" });
    expect(await p(["auth.ts", "package.json"], ["auth.ts"])).toEqual({
      lolos: false,
      kode: "SENSITIF_BERKAS_BEDA",
    });
    expect(await p(["auth.ts"], ["auth.ts"])).toEqual({ lolos: true });
    expect(await p(["auth.ts"], ["auth.ts"], { updateMerge: fakta({ catatan: null }) })).toEqual({
      lolos: false,
      kode: "UPDATE_TIDAK_DICATAT",
    });
    expect(await p("auth.ts", ["auth.ts"])).toEqual({ lolos: false, kode: "SENSITIF_DATA_RUSAK" });
  });

  it("semua butir bawaan masih ada (tak ada butir terlewat)", () => {
    expect(Object.keys(gerbangBawaan()).sort()).toEqual([...BUTIR_GERBANG].sort());
  });
});
