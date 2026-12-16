import { describe, expect, it } from "vitest";
import {
  BUTIR_GERBANG,
  type ButirGerbang,
  type FaktaGerbang,
  type Gerbang,
  gerbangBawaan,
  jalankanGerbang,
  type Pemeriksa,
} from "../src/index.js";

// biome-ignore lint/suspicious/noExplicitAny: tes masukan rusak
type Apa = any;

const SHA = "a".repeat(40);
const LAIN = "b".repeat(40);
const waktu = { mulaiMs: 1000, sekarangMs: 1010, batasMs: 100 };

const WF = ".github/workflows/ci.yml";
/** Satu entri `runCI` mentah gaya REST Actions: workflow run + job attempt terbarunya. */
const rc = (j: Apa = {}, r: Apa = {}) => ({
  run: {
    id: 10,
    path: WF,
    event: "pull_request",
    run_attempt: 1,
    status: "completed",
    head_sha: SHA,
    repository: { full_name: "adamramadhn/seneschal-oss" },
    head_repository: { full_name: "adamramadhn/seneschal-oss" },
    head_branch: "seneschal/T-12",
    pull_requests: [{ number: 7, base: { ref: "main" }, head: { ref: "seneschal/T-12" } }],
    ...r,
  },
  job: [
    {
      id: 1,
      name: "test",
      status: "completed",
      conclusion: "success",
      head_sha: SHA,
      run_id: 10,
      run_attempt: 1,
      ...j,
    },
  ],
});
const final = (kode: string) => ({ lolos: false, kode, tunggu: false });

describe("gerbangBawaan butir ci: Actions API (M2a3)", () => {
  const g = gerbangBawaan();
  it.each([
    ["sukses", {}, { lolos: true }],
    ["gagal", { runCI: [rc({ conclusion: "failure" })] }, final("CI_GAGAL")],
    ["workflow tak ada di main", { workflow: [] }, final("CI_CHECK_ASING")],
    [
      "repo fakta lain (run dari repo lain = asing)",
      { repo: "adamramadhn/lain" },
      final("CI_CHECK_ASING"),
    ],
    ["sha fakta lain", { sha: LAIN }, final("CI_SHA_SALAH")],
    ["pr fakta lain (run milik PR lain = asing)", { pr: 8 }, final("CI_CHECK_ASING")],
    ["task fakta lain", { task: "T-13" }, final("CI_CHECK_ASING")],
    ["runCI rusak", { runCI: { workflow_runs: [] } }, final("MASUKAN_TIDAK_VALID")],
  ] as [string, Partial<FaktaGerbang>, Apa][])("%s", async (_, o, harapan) => {
    expect(await g.ci(fakta(o))).toEqual(harapan);
  });
});

const fakta = (o: Partial<FaktaGerbang> = {}): FaktaGerbang => ({
  repo: "adamramadhn/seneschal-oss",
  task: "T-12",
  pr: 7,
  sha: SHA,
  metadata: {
    number: 7,
    url: "https://github.com/adamramadhn/seneschal-oss/pull/7",
    state: "OPEN",
    isDraft: false,
    isCrossRepository: false,
    baseRefName: "main",
    headRefName: "seneschal/T-12",
    headRefOid: SHA,
    headRepository: { name: "seneschal-oss" },
    headRepositoryOwner: { login: "adamramadhn" },
  },
  runCI: [rc()],
  wajib: ["test"],
  workflow: [WF],
  waktu,
  ujungMain: LAIN,
  direview: SHA,
  updateMerge: { parentM: [LAIN], ujungMain: LAIN, catatan: null },
  ...o,
});
const lolosSemua = (ganti: Partial<Record<ButirGerbang, Pemeriksa>> = {}): Gerbang =>
  ({
    ...Object.fromEntries(BUTIR_GERBANG.map((b) => [b, () => ({ lolos: true })])),
    ...ganti,
  }) as Gerbang;

describe("Gerbang (§5.1, default-deny)", () => {
  it("gerbang bawaan TIDAK PERNAH lolos walau CI dan metadata lolos", async () => {
    const h = await jalankanGerbang(gerbangBawaan(), fakta(), 1000);
    expect(h.lolos).toBe(false);
    expect(h.tunggu).toBe(false);
    expect(h.hasil.ci).toEqual({ lolos: true });
    expect(h.hasil.metadata).toEqual({ lolos: true });
    for (const b of ["approval", "reviewer", "cakupan", "sensitif", "todo", "penerimaan"] as const)
      expect(h.hasil[b]).toEqual({ lolos: false, kode: "GERBANG_BELUM_ADA" });
  });

  it("butir CI dan metadata bawaan tersambung ke M2a1", async () => {
    const g = gerbangBawaan();
    const h = await jalankanGerbang(
      g,
      fakta({ runCI: [rc({ conclusion: "failure" })], metadata: { state: "OPEN" } }),
      1000,
      ["ci", "metadata"],
    );
    expect(h.hasil.ci).toEqual({ lolos: false, kode: "CI_GAGAL" });
    expect(h.hasil.metadata).toEqual({ lolos: false, kode: "MASUKAN_TIDAK_VALID" });
    expect(Object.isFrozen(g)).toBe(true);
  });

  it("lolos hanya bila semua butir lolos", async () => {
    expect((await jalankanGerbang(lolosSemua(), fakta(), 1000)).lolos).toBe(true);
    const satuGagal = lolosSemua({ todo: () => ({ lolos: false, kode: "TODO_BARU" }) });
    const h = await jalankanGerbang(satuGagal, fakta(), 1000);
    expect(h).toMatchObject({ lolos: false, tunggu: false });
    expect(h.hasil.todo).toEqual({ lolos: false, kode: "TODO_BARU" });
  });

  const kasus: [string, Pemeriksa | undefined, string][] = [
    [
      "melempar",
      () => {
        throw new Error("x");
      },
      "PEMERIKSA_GALAT",
    ],
    ["promise ditolak", () => Promise.reject(new Error("x")), "PEMERIKSA_GALAT"],
    ["tak pernah selesai", () => new Promise(() => {}), "PEMERIKSA_BATAS_WAKTU"],
    ["hilang", undefined, "PEMERIKSA_HILANG"],
    ["lolos string", () => ({ lolos: "true" }) as Apa, "HASIL_TIDAK_VALID"],
    ["lolos 1", () => ({ lolos: 1 }) as Apa, "HASIL_TIDAK_VALID"],
    ["gagal tanpa kode", () => ({ lolos: false }) as Apa, "HASIL_TIDAK_VALID"],
    ["gagal kode kosong", () => ({ lolos: false, kode: "" }) as Apa, "HASIL_TIDAK_VALID"],
    ["null", () => null as Apa, "HASIL_TIDAK_VALID"],
  ];
  it.each(kasus)("pemeriksa %s → gagal", async (_, p, kode) => {
    const g = lolosSemua({ reviewer: p as Pemeriksa });
    const h = await jalankanGerbang(g, fakta(), 30);
    expect(h.lolos).toBe(false);
    expect(h.hasil.reviewer).toEqual({ lolos: false, kode });
  });

  it("pemeriksa lewat getter tak dipanggil (hanya properti data)", async () => {
    const g = lolosSemua();
    Object.defineProperty(g, "sensitif", { get: () => () => ({ lolos: true }) });
    const h = await jalankanGerbang(g, fakta(), 1000);
    expect(h.hasil.sensitif).toEqual({ lolos: false, kode: "PEMERIKSA_HILANG" });
  });

  it("tunggu hanya bila SEMUA yang gagal bertanda tunggu", async () => {
    const t = () => ({ lolos: false, kode: "CI_MENUNGGU", tunggu: true }) as const;
    expect(await jalankanGerbang(lolosSemua({ ci: t }), fakta(), 1000)).toMatchObject({
      lolos: false,
      tunggu: true,
    });
    const campur = lolosSemua({ ci: t, todo: () => ({ lolos: false, kode: "X" }) });
    expect(await jalankanGerbang(campur, fakta(), 1000)).toMatchObject({
      lolos: false,
      tunggu: false,
    });
  });

  it("subset butir; daftar kosong atau butir tak dikenal tidak pernah lolos", async () => {
    const g = lolosSemua({ todo: () => ({ lolos: false, kode: "X" }) });
    expect((await jalankanGerbang(g, fakta(), 1000, ["approval"])).lolos).toBe(true);
    expect((await jalankanGerbang(g, fakta(), 1000, [])).lolos).toBe(false);
    expect((await jalankanGerbang(g, fakta(), 1000, ["lain" as Apa])).lolos).toBe(false);
  });
});
