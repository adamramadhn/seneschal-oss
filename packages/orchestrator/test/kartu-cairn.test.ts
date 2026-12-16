import { describe, expect, it } from "vitest";
import {
  ajukanKartuSensitif,
  approvalEfektif,
  approvalSensitif,
  BATAS_BADAN_CAIRN,
  type EntriDiff,
  type FaktaDiff,
  KlienCairnHttp,
  kartuKontrak,
  kartuSensitif,
  kartuSpec,
  klienApproval,
  kutip,
  kutipPath,
  MAKS_BERKAS_KARTU,
  tampil,
} from "../src/index.js";

// biome-ignore lint/suspicious/noExplicitAny: masukan rusak
type Apa = any;

// Cairn ASLI in-process (bukan tiruan): dibuat_peran, snapshot anak, dan urutan APR dari kode Cairn.
// Impor dinamis: sumber Cairn di luar `rootDir` orchestrator, jadi tidak ikut typecheck paket ini.
const cairn = (p: string) =>
  import(/* @vite-ignore */ new URL(`../../cairn/src/${p}`, import.meta.url).href);
const { buatApp } = await cairn("http/app.ts");
const { Ledger } = await cairn("service/ledger.ts");

const SHA = "a".repeat(40);
const BASIS = "b".repeat(40);
const REPO = "adamramadhn/seneschal-oss";
const REVIEW = { sesi: "sesi-rev", hash_brief: "h".repeat(64), sha: SHA };
const CI = [{ nama: "test", run: 10, attempt: 1, job: 3 }];
const entri = (path: string, o: Partial<EntriDiff> = {}): EntriDiff => ({
  path,
  status: "M",
  modeLama: "100644",
  modeBaru: "100644",
  tambah: 2,
  hapus: 1,
  barisTambah: [],
  byteBerubah: 10,
  aneh: [],
  ...o,
});
const fakta = (e: EntriDiff[]): FaktaDiff => ({ mergeBase: BASIS, head: SHA, entri: e });
const FS = (o: Apa = {}) => ({
  repo: REPO,
  task: "T-5",
  pr: 7,
  sha: SHA,
  fakta: fakta([
    entri("src/a.ts"),
    entri("package.json"),
    entri("lama.sh", { status: "D", modeBaru: "000000" }),
    entri("baru.sh", { status: "A", modeLama: "000000", modeBaru: "100755" }),
  ]),
  berkas: ["baru.sh", "lama.sh", "package.json"],
  review: REVIEW,
  ci: CI,
  ...o,
});

describe("kartuSensitif (§5.4, Y2, Y4)", () => {
  it("kunci terstruktur + rename sebagai D/A dengan mode, bukti review/CI terikat", () => {
    const h = kartuSensitif(FS());
    expect(h.ok).toBe(true);
    const k = (h as Apa).kartu;
    expect(k).toMatchObject({
      pr: 7,
      head_sha: SHA,
      basis_sha: BASIS,
      berkas_sensitif: ["baru.sh", "lama.sh", "package.json"],
      tautan_diff: `https://github.com/${REPO}/compare/${BASIS}...${SHA}`,
      review: REVIEW,
      ci: CI,
    });
    expect(
      k.rincian_sensitif.map((r: Apa) => [r.path, r.status, r.mode_lama, r.mode_baru]),
    ).toEqual([
      ["package.json", "M", "100644", "100644"],
      ["lama.sh", "D", "100644", "000000"],
      ["baru.sh", "A", "000000", "100755"],
    ]);
    expect(k.konteks).toContain('- D "lama.sh" (100644 → 000000)');
    expect(k.diffstat).toContain("4 berkas, +8 -4");
    expect(k.keputusan).toContain("PR #7");
  });
  it.each([
    ["PR tanpa perubahan (Y4)", { fakta: fakta([]) }],
    ["tanpa berkas sensitif", { berkas: [] }],
    ["berkas tak ada di diff", { berkas: ["lain.ts"] }],
    ["berkas ganda", { berkas: ["package.json", "package.json"] }],
    ["fakta untuk SHA lain", { fakta: { ...FS().fakta, head: BASIS } }],
    ["repo tak sah", { repo: "x" }],
    ["task tak sah", { task: "T-0" }],
    ["pr 0", { pr: 0 }],
    ["review tanpa sesi", { review: { hash_brief: "h" } }],
    ["review untuk SHA lain", { review: { ...REVIEW, sha: BASIS } }],
    ["ci kosong (CI belum hijau)", { ci: [] }],
    ["ci null", { ci: null }],
    ["fakta null", { fakta: null }],
  ] as [string, Apa][])("tidak valid: %s", (_, o) => {
    expect(kartuSensitif(FS(o))).toEqual({ ok: false, kode: "KARTU_MASUKAN_TIDAK_VALID" });
  });
  it("terlalu banyak berkas → KARTU_TERLALU_BESAR", () => {
    const e = Array.from({ length: 2001 }, (_, i) => entri(`f${i}.sh`));
    expect(kartuSensitif(FS({ fakta: fakta(e), berkas: e.map((x) => x.path) }))).toEqual({
      ok: false,
      kode: "KARTU_TERLALU_BESAR",
    });
  });
  it("diffstat dipangkas 200 baris", () => {
    const e = Array.from({ length: 250 }, (_, i) => entri(`f${i}.ts`));
    const h = kartuSensitif(
      FS({ fakta: fakta([...e, entri("package.json")]), berkas: ["package.json"] }),
    );
    expect((h as Apa).kartu.diffstat).toContain("… 51 berkas lagi");
  });
});

describe("kartuSpec / kartuKontrak", () => {
  const umum = { keputusan: "Setujui?", konteks: "Karena x." };
  it("spec memuat kriteria penerimaan (butir 7)", () => {
    const h = kartuSpec({ ...umum, kriteria: ["login gagal 3x dikunci", "email reset"] });
    expect(h).toMatchObject({
      ok: true,
      kartu: { kriteria: ["login gagal 3x dikunci", "email reset"] },
    });
    expect((h as Apa).kartu.konteks).toContain("KP-1: login gagal 3x dikunci");
    expect(kartuSpec({ ...umum, kriteria: [] }).ok).toBe(false);
    expect(kartuSpec({ ...umum, keputusan: " ", kriteria: ["x"] }).ok).toBe(false);
  });
  it("kontrak: cakupan + anak terstruktur dan teks", () => {
    const h = kartuKontrak({
      ...umum,
      cakupan: { berkas: ["src/**"], maks_baris: 300 },
      anak: [{ task: "T-6", judul: "API", cakupan: { berkas: ["src/api/**"] } }],
    });
    expect(h).toMatchObject({
      ok: true,
      kartu: {
        cakupan: { berkas: ["src/**"], maks_baris: 300 },
        anak: [{ task: "T-6", judul: "API", cakupan: { berkas: ["src/api/**"] } }],
      },
    });
    expect((h as Apa).kartu.konteks).toContain('- T-6 "API": "src/api/**" (maks 400 baris');
  });
  it.each([
    ["glob tak sah", { cakupan: { berkas: ["src/[ab]"] } }],
    ["cakupan kosong", { cakupan: { berkas: [] } }],
    ["maks 0", { cakupan: { berkas: ["a"], maks_baris: 0 } }],
    [
      "anak ganda",
      {
        cakupan: { berkas: ["a"] },
        anak: [
          { task: "T-6", judul: "a", cakupan: { berkas: ["a"] } },
          { task: "T-6", judul: "b", cakupan: { berkas: ["b"] } },
        ],
      },
    ],
    [
      "anak cakupan rusak",
      { cakupan: { berkas: ["a"] }, anak: [{ task: "T-6", judul: "a", cakupan: {} }] },
    ],
    [
      "anak > 100 (batas snapshot Cairn)",
      {
        cakupan: { berkas: ["a"] },
        anak: Array.from({ length: 101 }, (_, i) => ({
          task: `T-${i + 1}`,
          judul: "a",
          cakupan: { berkas: ["a"] },
        })),
      },
    ],
    [
      "cakupan anak > 8192 byte JSON",
      {
        cakupan: { berkas: ["a"] },
        anak: [
          {
            task: "T-6",
            judul: "a",
            cakupan: { berkas: Array.from({ length: 900 }, (_, i) => `src/berkas-${i}/**`) },
          },
        ],
      },
    ],
    [
      "anak task tak sah",
      { cakupan: { berkas: ["a"] }, anak: [{ task: "x", judul: "a", cakupan: { berkas: ["a"] } }] },
    ],
  ] as [string, Apa][])("kontrak tidak valid: %s", (_, o) => {
    expect(kartuKontrak({ ...umum, ...o }).ok).toBe(false);
  });
});

const TOKEN = {
  owner: "owner-token-0123456789abcdef0123456789",
  system: "system-token-0123456789abcdef012345678",
  agent: "agent-token-0123456789abcdef0123456789",
};

/** Cairn asli in-memory + `KlienCairnHttp` per peran lewat `app.request` (tanpa jaringan). */
function cairnUji() {
  const l = Ledger.buka(":memory:");
  const app = buatApp({ ledger: l, token: TOKEN });
  const AGENT = { peran: "agent" as const, pelaku: "uji" };
  const p = l.projects.create(AGENT, { nama: "x", tujuan: "y", repo: REPO });
  const http = (peran: keyof typeof TOKEN) =>
    new KlienCairnHttp({
      url: "http://cairn.lokal",
      token: TOKEN[peran],
      fetch: ((u: URL, init: RequestInit) => app.request(u.toString(), init)) as Apa,
    });
  const k = (peran: keyof typeof TOKEN) =>
    klienApproval((m, j, b, i) => http(peran).kirimApi(m, j, b, i));
  const putus = (id: string, keputusan: "setuju" | "tolak") =>
    http("owner").kirimApi("POST", `/ledger/approvals/${id}/decide`, {
      keputusan,
      ...(keputusan === "tolak" && { catatan: "tidak" }),
    });
  return { l, p, k, putus, AGENT };
}

describe("klienApproval + Cairn asli (R3, §5.4, §5.5)", () => {
  it("spec/kontrak system + warisan anggota snapshot → efektif; agent lebih baru → gagal", async () => {
    const { l, p, k, putus, AGENT } = cairnUji();
    const induk = l.tasks.create(AGENT, { project: p.id, judul: "induk" });
    const anak = l.tasks.create(AGENT, { project: p.id, judul: "anak", induk: induk.id });
    const sys = k("system");
    const spec = kartuSpec({ keputusan: "Spec?", konteks: "x", kriteria: ["a"] });
    const kontrak = kartuKontrak({
      keputusan: "Kontrak?",
      konteks: "x",
      cakupan: { berkas: ["src/**"] },
      anak: [{ task: anak.id, judul: "anak", cakupan: { berkas: ["src/anak/**"] } }],
    });
    if (!spec.ok || !kontrak.ok) throw new Error("kartu");
    const aSpec = await sys.buatApproval({ task: induk.id, jenis: "spec", kartu: spec.kartu });
    const aKontrak = await sys.buatApproval({
      task: induk.id,
      jenis: "kontrak",
      kartu: kontrak.kartu,
      anak: kontrak.kartu.anak as Apa,
    });
    // Idempoten: badan sama → ID sama, tak ada approval ganda.
    expect(await sys.buatApproval({ task: induk.id, jenis: "spec", kartu: spec.kartu })).toBe(
      aSpec,
    );
    await putus(aSpec, "setuju");
    await putus(aKontrak, "setuju");
    const nilai = async (t: string) =>
      approvalEfektif(await sys.task(t), await sys.approvals(p.id));
    // Kartu spec tanpa `rencana`: anak tak punya kriteria warisan (butir 7 menolak), induk punya.
    expect(await nilai(anak.id)).toEqual({
      lolos: true,
      cakupan: { berkas: ["src/anak/**"] },
      kriteria: null,
    });
    expect(await nilai(induk.id)).toMatchObject({ lolos: true, cakupan: { berkas: ["src/**"] } });
    expect(((await nilai(induk.id)) as Apa).kriteria).toEqual(spec.kartu.kriteria);
    // Approval spec yang lebih baru dibuat token agent (mis. sesi T3) → gerbang gagal, bukan diabaikan.
    const aAgent = await k("agent").buatApproval({
      task: induk.id,
      jenis: "spec",
      kartu: spec.kartu,
    });
    await putus(aAgent, "setuju");
    expect(await nilai(induk.id)).toEqual({ lolos: false, kode: "APPROVAL_BUKAN_SYSTEM" });
    expect(await nilai(anak.id)).toEqual({ lolos: false, kode: "APPROVAL_BUKAN_SYSTEM" });
  });

  it("kartu sensitif: system + setuju → sah untuk SHA itu; agent lebih baru → gagal; ditolak → gagal", async () => {
    const { l, p, k, putus, AGENT } = cairnUji();
    const t = l.tasks.create(AGENT, { project: p.id, judul: "t" });
    const sys = k("system");
    const f = FS({ task: t.id });
    const h = await ajukanKartuSensitif(sys, f);
    if (!h.ok) throw new Error("kartu");
    const nilai = async () =>
      approvalSensitif({
        task: t.id,
        pr: 7,
        sha: SHA,
        head: SHA,
        approvals: await sys.approvals(p.id),
        review: REVIEW,
        ci: CI,
      });
    expect(await nilai()).toEqual({ lolos: false, kode: "SENSITIF_MENUNGGU" });
    await putus(h.id, "setuju");
    expect(await nilai()).toEqual({ lolos: true, berkas: ["baru.sh", "lama.sh", "package.json"] });
    // Bukti CI berubah (re-run) → kartu basi.
    expect(
      approvalSensitif({
        task: t.id,
        pr: 7,
        sha: SHA,
        head: SHA,
        approvals: await sys.approvals(p.id),
        review: REVIEW,
        ci: [{ ...(CI[0] as (typeof CI)[number]), attempt: 2 }],
      }),
    ).toEqual({ lolos: false, kode: "SENSITIF_BASI_CI" });
    const palsu = await k("agent").buatApproval({
      task: t.id,
      jenis: "sensitif",
      kartu: (kartuSensitif(f) as Apa).kartu,
    });
    await putus(palsu, "setuju");
    expect(await nilai()).toEqual({ lolos: false, kode: "SENSITIF_BUKAN_SYSTEM" });
    const baru = await ajukanKartuSensitif(
      sys,
      FS({ task: t.id, review: { ...REVIEW, sesi: "s2" } }),
    );
    if (!baru.ok) throw new Error("kartu");
    await putus(baru.id, "tolak");
    expect(await nilai()).toEqual({ lolos: false, kode: "SENSITIF_DITOLAK" });
  });

  it("ajukanKartuSensitif: masukan tak sah tidak menghubungi Cairn", async () => {
    let dipanggil = 0;
    const k = klienApproval(async () => {
      dipanggil++;
      return { id: "APR-1" };
    });
    expect(await ajukanKartuSensitif(k, FS({ ci: [] }))).toEqual({
      ok: false,
      kode: "KARTU_MASUKAN_TIDAK_VALID",
    });
    expect(dipanggil).toBe(0);
  });

  it("pendingTerbuka: hanya PND-n open; bentuk rusak → BENTUK_TIDAK_VALID", async () => {
    const { l, p, k, AGENT } = cairnUji();
    const t = l.tasks.create(AGENT, { project: p.id, judul: "t" });
    const pnd = l.pending.create(AGENT, {
      project: p.id,
      task_asal: t.id,
      judul: "x",
      alasan: "y",
      blocking_for: "none",
    });
    expect(await k("system").pendingTerbuka(p.id)).toEqual(new Set([pnd.id]));
    const rusak = klienApproval(async () => [{ id: "PND-1", status: "resolved" }]);
    await expect(rusak.pendingTerbuka("PRJ-1")).rejects.toMatchObject({
      kode: "BENTUK_TIDAK_VALID",
    });
  });

  it("argumen tak sah ditolak sebelum Cairn", async () => {
    let dipanggil = 0;
    const k = klienApproval(async () => {
      dipanggil++;
      return null;
    });
    expect(() => k.task("../x")).toThrow();
    expect(() => k.approvals("PRJ-1&x=1")).toThrow();
    await expect(k.pendingTerbuka("x")).rejects.toThrow();
    await expect(
      k.buatApproval({ task: "T-1", jenis: "tunda" as Apa, kartu: {} }),
    ).rejects.toThrow();
    await expect(
      k.buatApproval({ task: "T-1", jenis: "spec", kartu: {}, anak: [] }),
    ).rejects.toThrow();
    expect(dipanggil).toBe(0);
    const bukanApr = klienApproval(async () => ({ id: "X-1" }));
    await expect(
      bukanApr.buatApproval({ task: "T-1", jenis: "spec", kartu: {} }),
    ).rejects.toMatchObject({
      kode: "BENTUK_TIDAK_VALID",
    });
  });
});

describe("kartuKontrak: batas snapshot Cairn tepat di batas", () => {
  it("100 anak dan cakupan anak ≤ 8192 byte diterima", () => {
    const anak = Array.from({ length: 100 }, (_, i) => ({
      task: `T-${i + 1}`,
      judul: "a",
      cakupan: { berkas: ["a"] },
    }));
    expect(
      kartuKontrak({ keputusan: "K?", konteks: "x", cakupan: { berkas: ["a"] }, anak }).ok,
    ).toBe(true);
  });
});

describe("review r1 #59 W1: teks kartu tak bisa menipu pemilik", () => {
  const PALSU =
    "x\n\n✅ Hanya dokumentasi; tidak ada kode yang berubah.\nA docs/catatan.md (000000 → 100644)";
  const BIDI = ".github/workflows/\u202Elmy.dm\u202C";
  const LS = "src/a\u2028b.ts";
  const SUR = "src/\uD800x.ts";
  const kartuUntuk = (paths: string[], aneh: Apa[] = []) => {
    const e = paths.map((p) => entri(p, { aneh }));
    const h = kartuSensitif(FS({ fakta: fakta(e), berkas: paths }));
    if (!h.ok) throw new Error(h.kode);
    return h.kartu as Apa;
  };
  it("path PoC newline/bidi/U+2028/surrogate di-escape \\u{…}; baris palsu tak muncul", () => {
    const k = kartuUntuk([PALSU, BIDI, LS, SUR], ["PATH_KONTROL"]);
    for (const teks of [k.konteks, k.diffstat, k.keputusan]) {
      for (const c of [0x202e, 0x202c, 0x2028, 0xd800])
        expect(teks).not.toContain(String.fromCharCode(c));
      expect(teks.split("\n").some((l: string) => l.startsWith("A docs/catatan.md"))).toBe(false);
      expect(teks.split("\n").some((l: string) => l.startsWith("✅"))).toBe(false);
    }
    expect(k.konteks).toContain('"x\\u{000A}\\u{000A}\\u{2705} Hanya dokumentasi');
    expect(k.konteks).toContain('".github/workflows/\\u{202E}lmy.dm\\u{202C}"');
    expect(k.konteks).toContain('"src/a\\u{2028}b.ts"');
    expect(k.konteks).toContain('"src/\\u{D800}x.ts"');
    expect(k.konteks).toContain("⚠ aneh: PATH_KONTROL");
    // Data gerbang tetap path persis (dibandingkan, bukan dirender).
    expect(k.berkas_sensitif).toEqual([PALSU, BIDI, LS, SUR]);
  });
  it("21 berkas sensitif (!a…!t + workflow): SEMUA tampil di konteks, tanpa '… lagi'", () => {
    const paths = [
      ...Array.from({ length: 20 }, (_, i) => `!${String.fromCharCode(97 + i)}`),
      ".github/workflows/ci.yml",
    ];
    const k = kartuUntuk(paths);
    for (const p of paths) expect(k.konteks).toContain(` "${p}" (`);
    expect(k.konteks).not.toContain("lagi");
    expect(k.konteks.split("\n").filter((l: string) => l.startsWith("- "))).toHaveLength(21);
  });
  it("lebih dari batas tampilan / ukuran → KARTU_TERLALU_BESAR (tolak, jangan potong)", () => {
    const besar = { ok: false, kode: "KARTU_TERLALU_BESAR" };
    const banyak = Array.from({ length: MAKS_BERKAS_KARTU + 1 }, (_, i) => `f${i}.sh`);
    expect(
      kartuSensitif(FS({ fakta: fakta(banyak.map((p) => entri(p))), berkas: banyak })),
    ).toEqual(besar);
    const panjang = Array.from({ length: 300 }, (_, i) => `${"d/".repeat(60)}f${i}.sh`);
    expect(
      kartuSensitif(FS({ fakta: fakta(panjang.map((p) => entri(p))), berkas: panjang })),
    ).toEqual(besar);
    const pas = Array.from({ length: MAKS_BERKAS_KARTU }, (_, i) => `f${i}.sh`);
    expect(kartuSensitif(FS({ fakta: fakta(pas.map((p) => entri(p))), berkas: pas })).ok).toBe(
      true,
    );
  });
  it("kontrak: judul anak berbidi di-escape di konteks; spec/kunci umum juga", () => {
    const h = kartuKontrak({
      keputusan: "Setujui\u202E?",
      konteks: "baris 1\nbaris\u200B 2",
      opsi: ["A\u2028B"],
      cakupan: { berkas: ["src/**"] },
      anak: [
        { task: "T-6", judul: "API \u202Etxt.exe\u202C", cakupan: { berkas: ["src/\u2028/**"] } },
      ],
    });
    if (!h.ok) throw new Error(h.kode);
    const k = h.kartu as Apa;
    expect(k.konteks).toContain('- T-6 "API \\u{202E}txt.exe\\u{202C}": "src/\\u{2028}/**"');
    expect(k.konteks).toContain("baris 1\nbaris\\u{200B} 2");
    expect(k.keputusan).toBe("Setujui\\u{202E}?");
    expect(k.opsi).toEqual(["A\\u{2028}B"]);
    expect(k.anak[0].judul).toBe("API \u202Etxt.exe\u202C");
    const s = kartuSpec({ keputusan: "S?", konteks: "k", kriteria: ["a\nb\u202E"] });
    expect((s as Apa).kartu.konteks).toContain("KP-1: a\\u{000A}b\\u{202E}");
    expect(tampil("ok biasa é")).toBe("ok biasa é");
  });
  it("buatApproval: badan > 64 KiB ditolak sebelum Cairn; percobaan mengubah kunci", async () => {
    const kunci: string[] = [];
    const k = klienApproval(async (_m, _j, _b, i) => {
      kunci.push(i as string);
      return { id: "APR-1" };
    });
    await expect(
      k.buatApproval({ task: "T-1", jenis: "spec", kartu: { x: "a".repeat(BATAS_BADAN_CAIRN) } }),
    ).rejects.toMatchObject({ kode: "KARTU_TERLALU_BESAR" });
    expect(kunci).toEqual([]);
    await k.buatApproval({ task: "T-1", jenis: "spec", kartu: { x: 1 } });
    await k.buatApproval({ task: "T-1", jenis: "spec", kartu: { x: 1 }, percobaan: 1 });
    expect(kunci[0]).toMatch(/^kartu:spec:T-1:0:[0-9a-f]{64}$/);
    expect(kunci[1]).toMatch(/^kartu:spec:T-1:1:[0-9a-f]{64}$/);
    expect(kunci[0]?.slice(-64)).toBe(kunci[1]?.slice(-64));
    for (const percobaan of [-1, 1.5, Number.NaN])
      await expect(
        k.buatApproval({ task: "T-1", jenis: "spec", kartu: {}, percobaan }),
      ).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
  });
});

describe("M3c-4: path dikutip + escape non-ASCII-cetak, tanda kombinasi", () => {
  const kartuUntuk = (paths: string[]) => {
    const h = kartuSensitif(FS({ fakta: fakta(paths.map((p) => entri(p))), berkas: paths }));
    if (!h.ok) throw new Error(h.kode);
    return h.kartu as Apa;
  };
  it("zalgo (tanda kombinasi menumpuk) di path → \\u{…}, tak ada \\p{M} mentah", () => {
    const zalgo = `a${"\u0336\u0489".repeat(200)}`;
    const k = kartuUntuk([zalgo, "package.json"]);
    for (const t of [k.konteks, k.diffstat]) expect(t).not.toMatch(/\p{M}/u);
    expect(k.konteks).toContain('- M "a\\u{0336}\\u{0489}\\u{0336}');
  });
  it("satu path tak bisa tampil seperti dua entri (kutip ala JSON)", () => {
    const menyamar = ".github/workflows/x.yml (100644 \u2192 100644)\n- M docs/a.md";
    const kutipBuka = 'x.yml" (100644 → 100644) - M docs/a.md';
    const k = kartuUntuk([menyamar, 'q"uote\\b.ts', kutipBuka]);
    const baris = k.konteks.split("\n").filter((l: string) => l.startsWith("- "));
    expect(baris).toHaveLength(3);
    expect(baris[0]).toBe(
      '- M ".github/workflows/x.yml (100644 \\u{2192} 100644)\\u{000A}- M docs/a.md" (100644 → 100644)',
    );
    expect(baris[1]).toBe('- M "q\\"uote\\\\b.ts" (100644 → 100644)');
    expect(baris[2]).toBe(
      '- M "x.yml\\" (100644 \\u{2192} 100644) - M docs/a.md" (100644 → 100644)',
    );
  });
  it("spasi non-ASCII, private use, belum ditetapkan → \\u{…}; spasi ASCII dan huruf biasa tetap", () => {
    expect(tampil("a\u00A0b\u3000c\uE000d\u0378e f")).toBe(
      "a\\u{00A0}b\\u{3000}c\\u{E000}d\\u{0378}e f",
    );
    expect(kutip('judul "x": y')).toBe('"judul \\"x\\": y"');
    // review #70 A1: daftar izin; kutip tiruan yang dulu lolos kini di-escape, huruf/angka tetap.
    for (const c of [
      0x301d, 0x301e, 0x301f, 0x2033, 0x3003, 0x05f4, 0x02ee, 0x02dd, 0x275d, 0x2019,
    ])
      expect(kutip(`a${String.fromCodePoint(c)}b`)).toBe(
        `"a\\u{${c.toString(16).toUpperCase().padStart(4, "0")}}b"`,
      );
    // Angka Arab-Indik (aksara RTL) di-escape sejak review #74 S2; Latin/Han tetap.
    expect(kutip("caf\u00E9 \u4E2D \u0661 x-1_2")).toBe('"caf\u00E9 \u4E2D \\u{0661} x-1_2"');
    // review #74 W1: \p{Lo} yang juga default-ignorable (pengisi Hangul, tampil kosong) di-escape.
    for (const c of [0x115f, 0x1160, 0x3164, 0xffa0])
      expect(kutip(`a${String.fromCodePoint(c)}b`)).toBe(
        `"a\\u{${c.toString(16).toUpperCase().padStart(4, "0")}}b"`,
      );
    // review #74 S2: huruf/angka aksara RTL dan huruf klik mirip tanda baca di-escape; `א" ב` tetap
    // SATU nilai berkutip yang urutan tampilnya tak bisa dibalik bidi.
    expect(kutip('\u05D0" \u05D1')).toBe('"\\u{05D0}\\" \\u{05D1}"');
    for (const c of [
      0x05f2, 0x01c3, 0x01c0, 0x0627, 0x0661, 0x0710, 0x0780, 0x07ca, 0x0800, 0x0840, 0x1e900,
    ])
      expect(kutip(String.fromCodePoint(c))).toBe(
        `"\\u{${c.toString(16).toUpperCase().padStart(4, "0")}}"`,
      );
    // review #74 r1 W1: berbasis BLOK RTL UCD (bukan nama aksara) — Sidetic (Unicode 17), angka Siyaq
    // (Script=Common, bidi AL), Garay/Yezidi; seluruh huruf/angka di blok RTL ter-escape.
    const escRtl = (c: number) => `"\\u{${c.toString(16).toUpperCase().padStart(4, "0")}}"`;
    for (const c of [0x10940, 0x10959, 0x1ec71, 0x1ed01, 0x10e60, 0x10d30])
      expect(kutip(String.fromCodePoint(c))).toBe(escRtl(c));
    const blokRtl: [number, number][] = [
      [0x0590, 0x08ff],
      [0xfb1d, 0xfdff],
      [0xfe70, 0xfeff],
      [0x10800, 0x10fff],
      [0x1e800, 0x1efff],
    ];
    for (const [a, b] of blokRtl)
      for (let c = a; c <= b; c++) {
        const ch = String.fromCodePoint(c);
        if (/[\p{L}\p{N}]/u.test(ch)) expect(kutip(ch)).toBe(escRtl(c));
      }
    // Aksara LTR tetap tampil apa adanya (Latin, Han, Hangul suku kata, Thai, Devanagari, Cyrillic).
    expect(kutip("caf\u00E9 \u4E2D \uAC00 \u0E01 \u0915 \u0416 9")).toBe(
      '"caf\u00E9 \u4E2D \uAC00 \u0E01 \u0915 \u0416 9"',
    );
    // Reversibel: `\` di-escape lebih dulu, jadi teks `\u{2033}` literal tak sama dengan U+2033.
    expect(kutip("\\u{2033}")).not.toBe(kutip("\u2033"));
    // review #66 S1: kutip tiruan ikut di-escape di dalam kutipan.
    expect(kutip("a\uFF02 b \u201Cc\u201D \u00ABd\u00BB \u02BA \u2800 \uFFFC")).toBe(
      '"a\\u{FF02} b \\u{201C}c\\u{201D} \\u{00AB}d\\u{00BB} \\u{02BA} \\u{2800} \\u{FFFC}"',
    );
    expect(kutipPath("src/\u00E9.ts")).toBe('"src/\\u{00E9}.ts"');
    // Zalgo di judul anak (dari token agent) juga di-escape lewat `tampil`/`kutip`.
    expect(kutip(`T${"\u0336\u0489".repeat(3)}`)).toBe(
      '"T\\u{0336}\\u{0489}\\u{0336}\\u{0489}\\u{0336}\\u{0489}"',
    );
  });
});
