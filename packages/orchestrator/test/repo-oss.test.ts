import { describe, expect, it } from "vitest";
import {
  berkasSensitif,
  cakupanMungkinSensitif,
  checkWajibBawaan,
  type EntriDiff,
  evaluasiPenerimaan,
  type FaktaDiff,
  POLA_NON_SENSITIF_REPO,
  POLA_SENSITIF_REPO,
  POLA_TES_CI,
  repoDikenal,
  validasiRencana,
} from "../src/index.js";

// Migrasi repo publik: hanya nama `-oss` yang terdaftar; nama lama (privat) dan nama mirip ditolak
// (fail-closed).

// biome-ignore lint/suspicious/noExplicitAny: masukan rusak
type Apa = any;

const REPO_OSS = ["adamramadhn/seneschal-oss", "adamramadhn/hermes-client-oss"] as const;
// Nama repo lama (privat, pra-migrasi) sudah tidak didaftarkan: diperlakukan sebagai repo tak dikenal.
const MIRIP = [
  "adamramadhn/seneschal",
  "adamramadhn/hermes-client",
  "adamramadhn/seneschal-oss2",
  "adamramadhn/Seneschal-OSS",
  "adamramadhn/seneschal-OSS",
  "adamramadhn/hermes-client-oss/",
  "adamramadhn/hermes-client-oss2",
  "adamramadhn/Hermes-Client-OSS",
  "lain/seneschal-oss",
  "lain/hermes-client-oss",
  "Adamramadhn/seneschal-oss",
  " adamramadhn/seneschal-oss",
  "adamramadhn/seneschal-oss ",
  "adamramadhn/seneschal-oss\n",
  "adamramadhn/seneschal-oss.git",
  "adamramadhn/seneschal-os",
  "seneschal-oss",
  "",
  "__proto__",
  "adamramadhn/__proto__",
];

const e = (path: string, barisTambah: string[] = [], o: Partial<EntriDiff> = {}): EntriDiff => ({
  path,
  status: "M",
  modeLama: "100644",
  modeBaru: "100644",
  tambah: barisTambah.length,
  hapus: 0,
  barisTambah,
  byteBerubah: barisTambah.join("").length,
  aneh: [],
  ...o,
});
const fakta = (...entri: EntriDiff[]): FaktaDiff => ({
  mergeBase: "a".repeat(40),
  head: "b".repeat(40),
  entri,
});

describe("peta repo: hanya repo -oss terdaftar", () => {
  it.each(REPO_OSS)("%s terdaftar, beku", (r) => {
    expect(POLA_NON_SENSITIF_REPO[r]).toEqual(["docs/**/*.md"]);
    expect(Object.isFrozen(POLA_NON_SENSITIF_REPO[r])).toBe(true);
    expect(Object.isFrozen(POLA_SENSITIF_REPO[r])).toBe(true);
  });

  it("aturan normatif per repo", () => {
    expect(POLA_SENSITIF_REPO["adamramadhn/seneschal-oss"]).toEqual([
      "docs/fase-3-orkestrator.md",
      "docs/kartu-approval.md",
      "docs/kontrak-v2.md",
      "docs/keputusan-desain.md",
    ]);
    expect(POLA_SENSITIF_REPO["adamramadhn/hermes-client-oss"]).toEqual(["docs/ledger.md"]);
  });

  it("hanya dua repo terdaftar (tak ada entri liar, nama lama tak ada)", () => {
    const semua = [...REPO_OSS].sort();
    expect(Object.keys(POLA_NON_SENSITIF_REPO).sort()).toEqual(semua);
    expect(Object.keys(POLA_SENSITIF_REPO).sort()).toEqual(semua);
  });
});

describe("checkWajibBawaan", () => {
  it("check wajib bawaan; salinan baru tiap panggilan", () => {
    expect(checkWajibBawaan("adamramadhn/seneschal-oss")).toEqual(["test"]);
    expect(checkWajibBawaan("adamramadhn/hermes-client-oss")).toEqual([
      "check (node 22)",
      "check (node 26)",
    ]);
    checkWajibBawaan("adamramadhn/seneschal-oss")?.push("palsu");
    checkWajibBawaan("adamramadhn/hermes-client-oss")?.push("palsu");
    expect(checkWajibBawaan("adamramadhn/seneschal-oss")).toEqual(["test"]);
    expect(checkWajibBawaan("adamramadhn/hermes-client-oss")).toHaveLength(2);
  });

  it.each(MIRIP)("nama mirip %j → undefined", (n) => {
    expect(checkWajibBawaan(n)).toBeUndefined();
  });
});

describe("repoDikenal", () => {
  it.each(REPO_OSS)("%s dikenal", (n) => {
    expect(repoDikenal(n)).toBe(true);
  });
  it.each([...MIRIP, null, undefined, 5, {}, ["adamramadhn/seneschal-oss"]])("%j ditolak", (n) => {
    expect(repoDikenal(n as Apa)).toBe(false);
  });
});

describe("berkasSensitif", () => {
  it("dokumen biasa non-sensitif, normatif sensitif", () => {
    const s = (repo: string, p: string) => berkasSensitif(fakta(e(p)), { repo });
    expect(s("adamramadhn/seneschal-oss", "docs/a.md")).toEqual({ ok: true, berkas: [] });
    expect(s("adamramadhn/seneschal-oss", "docs/kontrak-v2.md")).toEqual({
      ok: true,
      berkas: ["docs/kontrak-v2.md"],
    });
    expect(s("adamramadhn/seneschal-oss", "docs/ledger.md")).toEqual({ ok: true, berkas: [] });
    expect(s("adamramadhn/hermes-client-oss", "docs/ledger.md")).toEqual({
      ok: true,
      berkas: ["docs/ledger.md"],
    });
    expect(s("adamramadhn/hermes-client-oss", "src/a.ts")).toEqual({
      ok: true,
      berkas: ["src/a.ts"],
    });
  });

  it.each(MIRIP)("nama mirip %j → REPO_TIDAK_DIKENAL", (n) => {
    expect(berkasSensitif(fakta(e("docs/a.md")), { repo: n })).toEqual({
      ok: false,
      kode: "REPO_TIDAK_DIKENAL",
    });
  });
});

describe("cakupanMungkinSensitif (perencana)", () => {
  const CAKUPAN = [
    ["docs/a.md"],
    ["docs/kontrak-v2.md"],
    ["docs/ledger.md"],
    ["docs/**/*.md"],
    ["src/a.ts"],
    ["docs/a.md", "src/a.ts"],
    ["docs/a?.md"],
  ];
  it.each(REPO_OSS)("%s: cakupan dinilai", (r) => {
    for (const c of CAKUPAN) expect(cakupanMungkinSensitif(r, c)).not.toBeNull();
  });
  it.each(MIRIP)("nama mirip %j → null", (n) => {
    expect(cakupanMungkinSensitif(n, ["docs/a.md"])).toBeNull();
  });
});

describe("validasiRencana: RENCANA_REPO_TIDAK_DIKENAL", () => {
  const rencana = () => ({
    judul: "Fitur login",
    ringkasan: "Baris 1\nBaris 2",
    kriteria: ["pengguna bisa login"],
    cakupan: { berkas: ["src/**", "docs/login.md"], maks_baris: 400 },
    sensitif: true,
    anak: [
      {
        judul: "Dok",
        kriteria: ["dok ada"],
        cakupan: { berkas: ["docs/login.md"], maks_baris: 50 },
        sensitif: false,
      },
    ],
  });
  it.each(REPO_OSS)("%s sah", (r) => {
    expect(validasiRencana(rencana(), r).sah).toBe(true);
  });
  it.each(MIRIP)("nama mirip %j → RENCANA_REPO_TIDAK_DIKENAL", (n) => {
    expect(validasiRencana(rencana(), n)).toEqual({
      sah: false,
      kode: "RENCANA_REPO_TIDAK_DIKENAL",
    });
  });
});

describe("evaluasiPenerimaan / POLA_TES_CI", () => {
  const TES_SEN = "packages/orchestrator/test/x.test.ts";
  const TES_LUAR = "src/x.test.ts";
  const f = (path: string) => fakta(e(path, ['it("KP-1")'], { status: "A", modeLama: "000000" }));

  it("POLA_TES_CI: hanya seneschal-oss; hermes-client-oss memakai bawaan (tanpa entri)", () => {
    expect(POLA_TES_CI.get("adamramadhn/seneschal-oss")).toEqual(["packages/*/test/**/*.test.ts"]);
    expect(POLA_TES_CI.has("adamramadhn/seneschal")).toBe(false);
    expect(POLA_TES_CI.has("adamramadhn/hermes-client-oss")).toBe(false);
    for (const n of MIRIP) expect(POLA_TES_CI.has(n)).toBe(false);
  });

  it("seneschal-oss: hanya packages/*/test dihitung; tes di luar itu tidak", () => {
    for (const r of ["adamramadhn/seneschal-oss"]) {
      expect(evaluasiPenerimaan(f(TES_SEN), ["a"], r)).toEqual({ lolos: true });
      expect(evaluasiPenerimaan(f(TES_LUAR), ["a"], r)).toMatchObject({
        lolos: false,
        kode: "PENERIMAAN_TES_TIDAK_ADA",
      });
    }
  });

  it("hermes-client-oss: bawaan vitest (tes di mana saja dihitung)", () => {
    for (const r of ["adamramadhn/hermes-client-oss"]) {
      expect(evaluasiPenerimaan(f(TES_LUAR), ["a"], r)).toEqual({ lolos: true });
    }
  });

  it.each(MIRIP.filter((n) => n !== ""))("nama mirip %j → pola bawaan, bukan seneschal", (n) => {
    // Pola bawaan menghitung tes di luar packages/*/test; pola seneschal tidak.
    expect(evaluasiPenerimaan(f(TES_LUAR), ["a"], n)).toEqual({ lolos: true });
  });
});
