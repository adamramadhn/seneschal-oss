import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ambilFaktaDiff,
  berkasSensitif,
  type EntriDiff,
  evaluasiCakupan,
  type FaktaDiff,
  KERJA_PER_BARIS,
  konfigGit,
  MAKS_KERJA_TODO,
  MAKS_PANJANG_BARIS,
  MAKS_PND,
  pemindaiTodoMirror,
  pindaiTodo,
  putusanTodo,
} from "../src/index.js";
import { dirBaru, g } from "./git/helpers.js";

// biome-ignore lint/suspicious/noExplicitAny: masukan rusak
type Apa = any;

/** Repo kerja (basis di `main`), branch `fitur`; fakta diff lewat mirror bare. */
function repo() {
  const akar = dirBaru();
  const kerja = join(akar, "kerja");
  g(akar, "init", "-q", "-b", "main", kerja);
  writeFileSync(join(kerja, "a.ts"), "1\n2\n3\n");
  g(kerja, "add", "-A");
  g(kerja, "commit", "-qm", "basis");
  const basis = g(kerja, "rev-parse", "HEAD");
  g(kerja, "switch", "-q", "-c", "fitur");
  let n = 0;
  return {
    akar,
    kerja,
    tulis(p: string, isi: string | Buffer) {
      mkdirSync(join(kerja, p, ".."), { recursive: true });
      writeFileSync(join(kerja, p), isi);
    },
    async fakta(): Promise<FaktaDiff> {
      g(kerja, "add", "-A");
      g(kerja, "commit", "-qm", "c", "--allow-empty");
      const head = g(kerja, "rev-parse", "HEAD");
      const mirror = join(akar, `m${n++}.git`);
      g(akar, "clone", "-q", "--bare", "--no-local", kerja, mirror);
      return ambilFaktaDiff(konfigGit(), mirror, basis, head);
    },
  };
}

const entri = (path: string, o: Partial<EntriDiff> = {}): EntriDiff => ({
  path,
  status: "M",
  modeLama: "100644",
  modeBaru: "100644",
  tambah: 1,
  hapus: 0,
  barisTambah: [],
  byteBerubah: 0,
  aneh: [],
  ...o,
});
const fakta = (e: EntriDiff[]): FaktaDiff => ({
  mergeBase: "a".repeat(40),
  head: "b".repeat(40),
  entri: e,
});

describe("evaluasiCakupan (§5.1 butir 4, §5.5 butir 6)", () => {
  it("repo asli: lockfile bebas; tes dihitung terpisah (plafon 4× maks); kode di folder bernama test tetap dihitung", async () => {
    const r = repo();
    const n = (k: number) => Array.from({ length: k }, (_, i) => `${i}\n`).join("");
    r.tulis("src/a.ts", n(10));
    r.tulis("src/lib/test/logika.ts", n(5));
    r.tulis("test/a.test.ts", n(500));
    r.tulis("test/bantu.ts", n(500));
    r.tulis("pnpm-lock.yaml", n(5000));
    const f = await r.fakta();
    const c = { berkas: ["src/**", "test/**", "pnpm-lock.yaml"], maks_baris: 300 };
    expect(evaluasiCakupan(f, c)).toEqual({ lolos: true, baris: 15, barisTes: 1000 });
    expect(evaluasiCakupan(f, { ...c, maks_baris: 249 })).toMatchObject({
      kode: "UKURAN_LEBIH",
      baris: 15,
      barisTes: 1000,
      maks: 249,
    });
    expect(evaluasiCakupan(f, { ...c, maks_baris: 14 })).toMatchObject({
      kode: "UKURAN_LEBIH",
      baris: 15,
    });
  });

  it("S1: satu baris raksasa dihitung dari karakternya (⌈karakter/120⌉)", async () => {
    const r = repo();
    r.tulis("src/min.js", `${"x".repeat(120 * 50)}\n`);
    const f = await r.fakta();
    expect(evaluasiCakupan(f, { berkas: ["src/**"], maks_baris: 50 })).toEqual({
      lolos: true,
      baris: 50,
      barisTes: 0,
    });
    expect(evaluasiCakupan(f, { berkas: ["src/**"], maks_baris: 49 })).toMatchObject({
      kode: "UKURAN_LEBIH",
      baris: 50,
    });
  });

  it("S1: hanya *.test.*/*.spec.*/__tests__ dan test/ di akar repo/paket yang dihitung sebagai tes", () => {
    const f = fakta([
      entri("a.spec.ts", { tambah: 10 }),
      entri("packages/x/test/b.ts", { tambah: 10 }),
      entri("src/__tests__/c.ts", { tambah: 10 }),
      entri("src/lib/test/logika.ts", { tambah: 7 }),
      entri("src/tests/d.ts", { tambah: 3 }),
      entri("TEST/e.ts", { tambah: 2 }),
    ]);
    expect(evaluasiCakupan(f, { berkas: ["**"] })).toEqual({
      lolos: true,
      baris: 12,
      barisTes: 30,
    });
  });

  it("repo asli: rename keluar cakupan (path lama dan baru dinilai), daftar keluar terurut", async () => {
    const r = repo();
    mkdirSync(join(r.kerja, "src"));
    g(r.kerja, "mv", "a.ts", "src/a.ts");
    r.tulis("z/luar.ts", "x\n");
    const f = await r.fakta();
    expect(evaluasiCakupan(f, { berkas: ["src/**"] })).toEqual({
      lolos: false,
      kode: "CAKUPAN_KELUAR",
      berkas: ["a.ts", "z/luar.ts"],
    });
    expect(evaluasiCakupan(f, { berkas: ["src/**", "a.ts", "z/*"] })).toMatchObject({
      lolos: true,
    });
  });

  it("bawaan maks 400; tepat di batas lolos", () => {
    expect(evaluasiCakupan(fakta([entri("a.ts", { tambah: 400 })]), { berkas: ["**"] })).toEqual({
      lolos: true,
      baris: 400,
      barisTes: 0,
    });
    expect(
      evaluasiCakupan(fakta([entri("a.ts", { tambah: 300, hapus: 101 })]), { berkas: ["**"] }),
    ).toMatchObject({ kode: "UKURAN_LEBIH", baris: 401, maks: 400 });
  });

  it("biner/ber-NUL tak terhitung (daftar eksplisit, bukan Infinity), juga di path tes", () => {
    const f = fakta([
      entri("test/x.png", { aneh: ["BINER"], tambah: 0 }),
      entri("src/u16.ts", { aneh: ["ISI_NUL"] }),
    ]);
    const h = evaluasiCakupan(f, { berkas: ["**"], maks_baris: 100_000 });
    expect(h).toEqual({
      lolos: false,
      kode: "UKURAN_LEBIH",
      baris: 0,
      barisTes: 0,
      maks: 100_000,
      takTerhitung: ["src/u16.ts", "test/x.png"],
    });
    expect(JSON.parse(JSON.stringify(h))).toEqual(h);
  });

  it("W4: cakupan PEKA huruf dan tanpa lipat Unicode (SRC/, \u017Frc/ keluar cakupan)", () => {
    const f = fakta([entri("SRC/evil.ts"), entri("\u017Frc/evil2.ts"), entri("src/ok.ts")]);
    expect(evaluasiCakupan(f, { berkas: ["src/**"] })).toEqual({
      lolos: false,
      kode: "CAKUPAN_KELUAR",
      berkas: ["SRC/evil.ts", "\u017Frc/evil2.ts"],
    });
  });

  it.each([
    ["berkas kosong", { berkas: [] }],
    ["berkas bukan array", { berkas: "src/**" }],
    ["glob tak valid", { berkas: ["src/**", "../x"] }],
    ["maks 0", { berkas: ["**"], maks_baris: 0 }],
    ["maks pecahan", { berkas: ["**"], maks_baris: 1.5 }],
    ["maks raksasa", { berkas: ["**"], maks_baris: 1e9 }],
    ["cakupan null", null],
  ])("cakupan tidak valid: %s", (_, c) => {
    expect(evaluasiCakupan(fakta([entri("a.ts")]), c as Apa)).toEqual({
      lolos: false,
      kode: "CAKUPAN_TIDAK_VALID",
    });
  });

  it("fakta rusak → FAKTA_TIDAK_VALID", () => {
    expect(evaluasiCakupan({ entri: null } as Apa, { berkas: ["**"] })).toEqual({
      lolos: false,
      kode: "FAKTA_TIDAK_VALID",
    });
    expect(
      evaluasiCakupan(fakta([entri("a.ts", { tambah: Number.NaN })]), { berkas: ["**"] }),
    ).toEqual({ lolos: false, kode: "FAKTA_TIDAK_VALID" });
  });
});

describe("pindaiTodo + putusanTodo (§5.1 butir 6)", () => {
  const baris = (...b: string[]) => fakta([entri("a.ts", { barisTambah: b })]);
  it.each([
    ["// TODO(PND-3) rapikan", [], ["PND-3"]],
    ["x(); // TODO(PND-3) dan TODO(PND-12)", [], ["PND-12", "PND-3"]],
    ["// TODO: rapikan", ["a.ts"], []],
    ["// todo rapikan", ["a.ts"], []],
    ["/* Todo */", ["a.ts"], []],
    ["// TODOs nanti", ["a.ts"], []],
    ["// TODO( PND-1 )", ["a.ts"], []],
    ["// todo(pnd-1)", ["a.ts"], []],
    ["// TODO(PND-01)", ["a.ts"], []],
    ["// TODO(PND-3) lalu TODO lagi", ["a.ts"], ["PND-3"]],
    ["const todoList = []; mytodo; TODO_X", ["a.ts"], []],
    ["const todo = items[0]; x = todo.selesai;", [], []],
    ["export function tambahTodo(todo: Todo) {}", [], []],
    ["TODO_LATER();", ["a.ts"], []],
    ["// T\u041ED\u041E(PND-1) homoglif Kiril", ["a.ts"], []],
    ["// \uFF34\uFF2F\uFF24\uFF2F lebar penuh", ["a.ts"], []],
    [" * todo di komentar blok", ["a.ts"], []],
    ["x(); # todo: python", ["a.ts"], []],
    ["tidak ada apa-apa", [], []],
  ])("%j", (b, langgar, pnd) => {
    const h = pindaiTodo(baris(b));
    expect(h.pelanggaran.map((p) => p.path)).toEqual(langgar);
    expect(h.pnd).toEqual(pnd);
  });

  it("repo asli: hanya baris tambahan yang dinilai; berkas dipindah = TODO lamanya ikut dinilai", async () => {
    const r = repo();
    r.tulis("lama.ts", "// TODO: lama\n");
    g(r.kerja, "add", "-A");
    g(r.kerja, "commit", "-qm", "x");
    g(r.kerja, "switch", "-q", "main");
    g(r.kerja, "merge", "-q", "fitur");
    g(r.kerja, "switch", "-q", "-C", "fitur");
    // Basis repo() masih commit pertama, jadi `lama.ts` ikut sebagai baris baru → dinilai.
    r.tulis("baru.ts", "// TODO(PND-7) x\n");
    const f = await r.fakta();
    const h = pindaiTodo(f);
    expect(h).toEqual({
      pelanggaran: [{ path: "lama.ts", baris: "// TODO: lama" }],
      pnd: ["PND-7"],
    });
  });

  it("hanya berkas kode yang dipindai; berkas kode tak terbaca (ber-NUL/UTF-16) = pelanggaran", () => {
    const e = (path: string, o: Partial<EntriDiff> = {}) =>
      entri(path, { barisTambah: ["TODO: x"], ...o });
    const f = fakta([
      e("README.md"),
      e("docs/catatan.txt"),
      e("src/a.ts"),
      e("Dockerfile"),
      e("src/u16.ts", { aneh: ["ISI_NUL"], barisTambah: [] }),
      e("gambar.png", { aneh: ["ISI_NUL"], barisTambah: [] }),
    ]);
    expect(pindaiTodo(f).pelanggaran.map((p) => p.path)).toEqual([
      "src/a.ts",
      "Dockerfile",
      "src/u16.ts",
    ]);
  });

  it("putusan: pelanggaran → TODO_TANPA_PND; PND tak open → TODO_PND_TIDAK_OPEN; semua open → lolos", () => {
    expect(
      putusanTodo({ pelanggaran: [{ path: "a.ts", baris: "x" }], pnd: [] }, new Set()),
    ).toEqual({ lolos: false, kode: "TODO_TANPA_PND", rincian: ["a.ts"] });
    expect(putusanTodo({ pelanggaran: [], pnd: ["PND-1", "PND-2"] }, new Set(["PND-1"]))).toEqual({
      lolos: false,
      kode: "TODO_PND_TIDAK_OPEN",
      rincian: ["PND-2"],
    });
    expect(putusanTodo({ pelanggaran: [], pnd: ["PND-1"] }, new Set(["PND-1"]))).toEqual({
      lolos: true,
    });
    expect(putusanTodo({ pelanggaran: [], pnd: [] }, new Set())).toEqual({ lolos: true });
  });

  it("putusanTodo dengan masukan rusak → kode tetap, tak melempar", () => {
    expect(putusanTodo(null as Apa, new Set())).toEqual({
      lolos: false,
      kode: "TODO_TIDAK_VALID",
      rincian: [],
    });
    expect(putusanTodo({ pelanggaran: [], pnd: [] }, null as Apa)).toEqual({
      lolos: false,
      kode: "TODO_TIDAK_VALID",
      rincian: [],
    });
  });

  it("fakta rusak → satu pelanggaran (gagal-tertutup)", () => {
    expect(pindaiTodo({ entri: null } as Apa).pelanggaran).toHaveLength(1);
    expect(
      pindaiTodo(fakta([entri("a.ts", { barisTambah: [1 as Apa] })])).pelanggaran,
    ).toHaveLength(1);
  });
});

describe("pemindaiTodoMirror (J6, toleran)", () => {
  it("variasi penulisan tetap terdeteksi; PND-1 ≠ PND-12; tak ada → false", async () => {
    const r = repo();
    r.tulis("src/a.ts", "x(); /* todo( pnd - 3 ) */\n");
    r.tulis("src/b.ts", "// TODO(PND-12)\n");
    r.tulis("src/daftar.ts", "// TODO(PND-20, PND-21)\n");
    r.tulis("src/multi.ts", "/* TODO(\n *   PND-30\n * ) */\n");
    r.tulis(
      "bin.dat",
      Buffer.from([0, 1, 0x54, 0x4f, 0x44, 0x4f, 0x28, 0x50, 0x4e, 0x44, 0x2d, 0x39, 0x29]),
    );
    g(r.kerja, "add", "-A");
    g(r.kerja, "commit", "-qm", "x");
    const mirror = join(r.akar, "todo.git");
    g(r.akar, "clone", "-q", "--bare", "--no-local", r.kerja, mirror);
    const p = pemindaiTodoMirror(konfigGit(), mirror, "refs/heads/fitur");
    expect(await p.masihAda("PND-3")).toBe(true);
    expect(await p.masihAda("PND-12")).toBe(true);
    expect(await p.masihAda("PND-1")).toBe(false); // hanya PND-12 yang ada
    expect(await p.masihAda("PND-9")).toBe(true); // berkas biner ikut dipindai (--text)
    expect(await p.masihAda("PND-2")).toBe(false);
    expect(await p.masihAda("PND-20")).toBe(true);
    expect(await p.masihAda("PND-21")).toBe(true);
    expect(await p.masihAda("PND-30")).toBe(true);
    expect(await pemindaiTodoMirror(konfigGit(), mirror).masihAda("PND-12")).toBe(false); // main
    await expect(p.masihAda("PND-1;x")).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
    await expect(
      pemindaiTodoMirror(konfigGit(), mirror, "--all").masihAda("PND-1"),
    ).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
    await expect(
      pemindaiTodoMirror(konfigGit(), mirror, "refs/heads/tak-ada").masihAda("PND-1"),
    ).rejects.toMatchObject({ kode: "REF_SALAH" });
  });
});

describe("review r2 #45", () => {
  const satu = (b: string, path = "a.ts") => pindaiTodo(fakta([entri(path, { barisTambah: [b] })]));
  it.each([
    ["// \u2122TODO(PND-1) TODO hapus nanti", true],
    ["// \u2121TODO hapus", true],
    ["// \u2121T\u041ED\u041E hapus", true],
    ["// TODO(\uFF30\uFF2E\uFF24-1)", true],
    ["// TODO\uFF08PND-1\uFF09", true],
    ["// T\u041EDO(PND-1)", true],
    ["// \uFF34\uFF2F\uFF24\uFF2F(PND-1)", true],
    ["// TODO(PND-1) \uFB01x \uFB00ort", false],
    ["// TODO(PND-1)", false],
  ])("WAJIB 2: %j → pelanggaran %s", (b, langgar) => {
    expect(satu(b).pelanggaran.length > 0).toBe(langgar);
  });

  it("SEBAIKNYA 3: baris tes berbobot 1/4 ke batas yang sama dengan kode", () => {
    const f = fakta([
      entri("src/x.ts", { tambah: 400 }),
      entri("test/prod-lib.ts", { tambah: 1600 }),
    ]);
    expect(evaluasiCakupan(f, { berkas: ["**"] })).toMatchObject({
      lolos: false,
      kode: "UKURAN_LEBIH",
      baris: 400,
      barisTes: 1600,
    });
    const g2 = fakta([
      entri("src/x.ts", { tambah: 300 }),
      entri("test/a.test.ts", { tambah: 400 }),
    ]);
    expect(evaluasiCakupan(g2, { berkas: ["**"] })).toEqual({
      lolos: true,
      baris: 300,
      barisTes: 400,
    });
    const g3 = fakta([
      entri("src/x.ts", { tambah: 300 }),
      entri("test/a.test.ts", { tambah: 401 }),
    ]);
    expect(evaluasiCakupan(g3, { berkas: ["**"] })).toMatchObject({ kode: "UKURAN_LEBIH" });
  });

  it("SEBAIKNYA 4: denylist prosa/media; berkas lain (.rules, .mdx, tanpa ekstensi, JSON, SVG) dipindai", () => {
    const dipindai = [
      "deploy/polkit/10-seneschal.rules",
      "docs/a.mdx",
      "bin/jalankan",
      "x.json",
      "ikon.svg",
      "Justfile",
      "skema.prisma",
    ];
    const dilewati = [
      "README.md",
      "docs/a.txt",
      "LICENSE",
      "LICENSE.md",
      "COPYING",
      "NOTICE.txt",
      "catatan.rst",
      "gambar.png",
      "font.woff2",
    ];
    for (const p of dipindai) expect(satu("TODO: x", p).pelanggaran, p).toHaveLength(1);
    for (const p of dilewati) expect(satu("TODO: x", p).pelanggaran, p).toHaveLength(0);
  });

  it("catatan Y2: semua entri aneh (symlink, submodule, mode) tak terhitung", () => {
    const f = fakta([
      entri("tautan", { aneh: ["SYMLINK"] }),
      entri("vendor/sub", { aneh: ["SUBMODULE"] }),
      entri("a.sh", { aneh: ["MODE_BERUBAH"], tambah: 0 }),
    ]);
    expect(evaluasiCakupan(f, { berkas: ["**"] })).toMatchObject({
      kode: "UKURAN_LEBIH",
      takTerhitung: ["a.sh", "tautan", "vendor/sub"],
    });
  });

  it("J6: tanda hubung Unicode (U+2010–2015, U+2212) dinormalisasi", async () => {
    const r = repo();
    r.tulis("src/a.ts", "// TODO(PND–5)\n// TODO(PND\u22126)\n// TODO(PND\u20107)\n");
    g(r.kerja, "add", "-A");
    g(r.kerja, "commit", "-qm", "x");
    const mirror = join(r.akar, "hubung.git");
    g(r.akar, "clone", "-q", "--bare", "--no-local", r.kerja, mirror);
    const p = pemindaiTodoMirror(konfigGit(), mirror, "refs/heads/fitur");
    for (const id of ["PND-5", "PND-6", "PND-7"]) expect(await p.masihAda(id), id).toBe(true);
    expect(await p.masihAda("PND-8")).toBe(false);
  });
});

describe("review r3 #45", () => {
  const satu = (b: string, path = "a.ts") => pindaiTodo(fakta([entri(path, { barisTambah: [b] })]));
  it.each([
    ["TO\u200BDO", "ZWSP"],
    ["TO\u200DDO", "ZWJ"],
    ["TO\u00ADDO", "soft hyphen"],
    ["TO\u2060DO", "word joiner"],
    ["TO\uFE0FDO", "variation selector"],
    ["TO\u034FDO", "CGJ"],
    ["TO\u{E0041}DO", "tag char"],
    ["T\u0301ODO", "combining acute"],
    ["T\u00D3DO", "O akut prakomposisi"],
  ])("W4: %s (%s) dihitung TODO dan bentuk kanoniknya ditolak", (todo) => {
    expect(satu(`// ${todo}: hapus`).pelanggaran).toHaveLength(1);
    const h = satu(`// ${todo}(PND-1)`);
    expect(h.pelanggaran).toHaveLength(1);
    expect(h.pnd).toEqual([]);
  });

  it.each([
    ["\uA4D4\uA4F3\uA4D3\uA4F3", "Lisu"],
    ["\u13A2\u13BE\u13A0\u13BE", "Cherokee"],
    ["\u2CA6\u2C9E\u2C94\u2C9E", "Koptik"],
    ["T\u0555D\u0555", "Armenia"],
    ["\u0166ODO", "T bergaris"],
    ["TO\u0110O", "D bergaris"],
    ["TO\u00D0O", "eth"],
    ["TO\u018AO", "D berkait"],
    ["T\u022ED\u022E", "O bertitik (NFD → O)"],
    ["\u1D1B\u1D0F\u1D05\u1D0F", "small caps"],
    ["T0D0", "nol untuk O"],
  ])("S1: %s (%s) dihitung TODO (heuristik gagal-tertutup)", (todo) => {
    expect(satu(`// ${todo} nanti`).pelanggaran).toHaveLength(1);
  });

  it.each([
    ["// \u24C9\u24C4\u24B9\u24C4: x", "huruf lingkaran (simbol, jadi TODO hanya setelah NFKC)"],
    [
      "// \u24C9\u24C4\u200B\u24B9\u24C4: x",
      "huruf lingkaran + ZWSP (NFKC lalu buang tak terlihat)",
    ],
    ["// \u2121TO\u200BDO x", "\u2121 + ZWSP (pandangan asli wajib buang tak terlihat)"],
    ["// \u2122TODO(PND-1)", "kanonik hanya di pandangan asli (NFKC → TMTODO)"],
    ["// \u2122T\u0301ODO(PND-1)", "kanonik hanya setelah buang mark di pandangan asli"],
  ])("syarat dua pandangan masing-masing dikunci: %j (%s)", (b) => {
    expect(satu(b).pelanggaran).toHaveLength(1);
  });

  it("S1: kata ASCII biasa dan identifier lain tidak terpengaruh", () => {
    for (const b of ["// toko roti", "const todos2 = 1;", "// tidak", "data", "// ODOT"])
      expect(satu(b).pelanggaran, b).toHaveLength(0);
  });

  it("S2: RE_PROSA hanya nama persis / ekstensi prosa", () => {
    for (const p of [
      "src/notice-banner.tsx",
      "src/licenseKey.ts",
      "scripts/LICENSE-check.mjs",
      "LICENSE-MIT",
      "docs/a.TXT",
    ])
      expect(satu("TODO: x", p).pelanggaran, p).toHaveLength(1);
  });

  it("catatan: daftar TODO(PND-1, PND-2) diterima gerbang (semua PND wajib open)", () => {
    const h = satu("// TODO(PND-1, PND-22) rapikan");
    expect(h).toEqual({ pelanggaran: [], pnd: ["PND-1", "PND-22"] });
    expect(putusanTodo(h, new Set(["PND-1"]))).toEqual({
      lolos: false,
      kode: "TODO_PND_TIDAK_OPEN",
      rincian: ["PND-22"],
    });
    for (const b of ["// TODO(PND-1,PND-2)", "// TODO(PND-1, PND-02)", "// TODO(PND-1, )"])
      expect(satu(b).pelanggaran, b).toHaveLength(1);
  });

  it("S4: angka negatif/pecahan di fakta ditolak (cakupan, sensitif, TODO)", () => {
    for (const o of [{ tambah: -5 }, { hapus: -1 }, { byteBerubah: -1 }, { tambah: 1.5 }]) {
      const f = fakta([entri("src/a.ts", o)]);
      expect(evaluasiCakupan(f, { berkas: ["**"] }), JSON.stringify(o)).toEqual({
        lolos: false,
        kode: "FAKTA_TIDAK_VALID",
      });
      expect(berkasSensitif(f, { repo: "adamramadhn/seneschal-oss" })).toEqual({
        ok: false,
        kode: "FAKTA_TIDAK_VALID",
      });
      expect(pindaiTodo(f).pelanggaran).toHaveLength(1);
    }
  });
});

describe("review r4 #45", () => {
  const satu = (b: string, path = "a.ts") => pindaiTodo(fakta([entri(path, { barisTambah: [b] })]));
  it("S1: isi bukan UTF-8 (git asli) → aneh ISI_BUKAN_UTF8: sensitif, tak terhitung, TODO pelanggaran", async () => {
    const r = repo();
    r.tulis(
      "src/latin1.ts",
      Buffer.concat([Buffer.from("// TO"), Buffer.from([0xad]), Buffer.from("DO\n")]),
    );
    r.tulis("src/ok.ts", "x\n");
    const f = await r.fakta();
    const e = f.entri.find((x) => x.path === "src/latin1.ts") as EntriDiff;
    expect(e.aneh).toEqual(["ISI_BUKAN_UTF8"]);
    expect(f.entri.find((x) => x.path === "src/ok.ts")?.aneh).toEqual([]);
    expect(pindaiTodo(f).pelanggaran.map((p) => p.path)).toEqual(["src/latin1.ts"]);
    expect(evaluasiCakupan(f, { berkas: ["src/**"] })).toMatchObject({
      kode: "UKURAN_LEBIH",
      takTerhitung: ["src/latin1.ts"],
    });
    expect(berkasSensitif(f, { repo: "adamramadhn/seneschal-oss" })).toMatchObject({ ok: true });
    expect(
      (berkasSensitif(f, { repo: "adamramadhn/seneschal-oss" }) as { berkas: string[] }).berkas,
    ).toContain("src/latin1.ts");
  });

  it("C4: lebih dari MAKS_PND PND rujukan → TODO_TIDAK_VALID", () => {
    const pnd = Array.from({ length: MAKS_PND + 1 }, (_, i) => `PND-${i + 1}`);
    expect(putusanTodo({ pelanggaran: [], pnd }, new Set(pnd))).toEqual({
      lolos: false,
      kode: "TODO_TIDAK_VALID",
      rincian: [],
    });
    expect(putusanTodo({ pelanggaran: [], pnd: pnd.slice(1) }, new Set(pnd))).toEqual({
      lolos: true,
    });
  });

  it.each([
    ["// \u22A4ODO: x", "⊤ (down tack)"],
    ["// T\u25CBDO: x", "○ lingkaran"],
    ["// T\u00B0DO: x", "° derajat"],
  ])("C1: simbol non-ASCII %j (%s) dihitung TODO", (b) => {
    expect(satu(b).pelanggaran).toHaveLength(1);
  });

  it.each([
    "// \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500",
    "// \u{1F600}\u{1F600}\u{1F600}\u{1F600}",
    "// \u2605\u2605\u2605\u2605 bintang",
    "// \u2192\u2192 \u00B0C",
  ])("C1/S1 r5: deret simbol %j (tanpa posisi huruf/angka) bukan TODO", (b) => {
    expect(satu(b).pelanggaran).toHaveLength(0);
  });
});

describe("review r5 #45", () => {
  const satu = (b: string, path = "a.ts") => pindaiTodo(fakta([entri(path, { barisTambah: [b] })]));
  it.each([
    ["// \u22A40D0 x", "⊤0D0"],
    ["// \u22A40D\u25CB x", "⊤0D○"],
    ["// \u22A4\u25CBD\u25CB x", "⊤○D○"],
    ["// \u252C\u25CBD\u25CB x", "┬○D○"],
    ["// \u2020odo x", "†odo (tanda baca non-ASCII)"],
    ["// \u22A40\u25CB\u25CB x", "⊤0○○ (satu-satunya bukan-simbol = angka 0)"],
    ["// T\u00B0\u00B0\u00B0", "T°°° (positif palsu yang diterima)"],
  ])("S1: %j (%s) dihitung TODO", (b) => {
    expect(satu(b).pelanggaran).toHaveLength(1);
  });
  it.each([
    "// \u2500\u2500\u2500\u2500",
    "// \u2605\u2605\u2605\u2605",
    "// \u2026\u201C\u201D\u00AB",
    "// \u{1F600}\u{1F600}\u{1F600}\u{1F600}",
  ])("S1: deret simbol/tanda baca tanpa huruf %j bukan TODO", (b) => {
    expect(satu(b).pelanggaran).toHaveLength(0);
  });
});

describe("review r6: TODO linear (S-2) dan token simbol tak memakan token berikutnya (S-1)", () => {
  const satu = (b: string, path = "a.ts") => pindaiTodo(fakta([entri(path, { barisTambah: [b] })]));
  const waktu = (fn: () => unknown) => {
    const t = performance.now();
    fn();
    return performance.now() - t;
  };
  it.each([
    ["// \u2500\u2500\u2500\u22A4\u25CBD\u25CB", "───⊤○D○ (3 simbol di depan)"],
    ["// \u2605\u2605\u2605\u22A4\u25CBD\u25CB", "★★★⊤○D○"],
    ["// \u2605\u2605\u2605\u2605\u2605\u2605\u2605\u22A4\u25CBD\u25CB", "7 simbol di depan"],
    ["// \u2605todo", "★todo"],
    ["// \u{1F600}\u{1F600}\u{1F600}todo", "emoji astral lalu todo"],
    ["// \u{1F600}\u{1F600}\u{1F600}\u22A4\u25CBD\u25CB", "emoji astral lalu ⊤○D○"],
  ])("S-1: %j (%s) tetap TODO", (b) => {
    expect(satu(b).pelanggaran).toHaveLength(1);
  });
  it.each([
    "// \u{1F600}\u{1F600}\u{1F600}\u{1F600}",
    "// \u{1F600}".repeat(1000),
    "// \u2605\u2605\u2605\u2605\u2605\u2605\u2605",
  ])("S-1: deret simbol/emoji %j bukan TODO dan tak macet", (b) => {
    expect(satu(b).pelanggaran).toHaveLength(0);
  });
  it("S-1: `★★★★s` (huruf s penutup) tetap dihitung seperti sebelumnya", () => {
    expect(satu("// \u2605\u2605\u2605\u2605s").pelanggaran).toHaveLength(1);
  });
  it("posisi komentar dihitung sekali: TODO huruf kecil sebelum penanda bukan TODO, sesudahnya TODO", () => {
    expect(satu("const todo = 1; // catatan").pelanggaran).toHaveLength(0);
    expect(satu("const x = 1; // todo").pelanggaran).toHaveLength(1);
    expect(satu("x = 1 # todo").pelanggaran).toHaveLength(1);
    expect(satu("<!-- todo -->").pelanggaran).toHaveLength(1);
    expect(satu("   * todo").pelanggaran).toHaveLength(1);
    expect(satu("x //todo").pelanggaran).toHaveLength(1);
    expect(satu("#todo").pelanggaran).toHaveLength(1);
    expect(satu("*todo").pelanggaran).toHaveLength(1);
    expect(satu("todo -- x").pelanggaran).toHaveLength(0);
    expect(satu("a - todo").pelanggaran).toHaveLength(0);
  });
  it.each([
    ["// " + "todo ".repeat(19000), 4],
    ["todo ".repeat(19000), 0],
    [`// ${"TODO(PND-1) ".repeat(8000)}`, 0],
    [`// ${"\u2500".repeat(99000)}`, 0],
    [`// ${"\u{1F600}".repeat(49000)}`, 0],
    [`// ${"\u2605\u2605\u2605\u22A4".repeat(24000)}`, 0],
  ])("S-2: 4 baris ±100 ribu karakter selesai < 2 dtk (%#)", (b, n) => {
    let h: ReturnType<typeof pindaiTodo> | undefined;
    const f = fakta([entri("a.ts", { barisTambah: [b, b, b, b] })]);
    expect(waktu(() => (h = pindaiTodo(f)))).toBeLessThan(2000);
    expect(h?.pelanggaran).toHaveLength(n);
    expect(h?.batas).toBeUndefined();
  });
  it("baris > MAKS_PANJANG_BARIS = TODO_BARIS_TERLALU_PANJANG (bukan TODO_TANPA_PND), tanpa dipindai", () => {
    const h = pindaiTodo(
      fakta([entri("a.ts", { barisTambah: ["x".repeat(MAKS_PANJANG_BARIS + 1), "// TODO lain"] })]),
    );
    expect(h.pelanggaran).toEqual([
      { path: "a.ts", baris: "(baris terlalu panjang untuk dipindai)" },
      { path: "a.ts", baris: "// TODO lain" },
    ]);
    expect(h.batas).toBe("TODO_BARIS_TERLALU_PANJANG");
    expect(putusanTodo(h, new Set())).toEqual({
      lolos: false,
      kode: "TODO_BARIS_TERLALU_PANJANG",
      rincian: ["a.ts", "a.ts"],
    });
    expect(satu("x".repeat(MAKS_PANJANG_BARIS))).toEqual({ pelanggaran: [], pnd: [] });
  });
});

describe("review #50 S50-1: anggaran total pindaiTodo", () => {
  const waktu = (fn: () => unknown) => {
    const t = performance.now();
    fn();
    return performance.now() - t;
  };
  const pindai = (barisTambah: string[], path = "a.ts") =>
    pindaiTodo(fakta([entri("x.md", { barisTambah: ["// TODO"] }), entri(path, { barisTambah })]));
  const HABIS = {
    pelanggaran: [{ path: "a.ts", baris: "(anggaran pemindaian TODO habis)" }],
    pnd: [],
    batas: "TODO_ANGGARAN_HABIS",
  };
  it.each([
    ["5,59 juta baris kosong", () => Array<string>(5_590_000).fill("")],
    ["1 juta baris 1 karakter", () => Array<string>(1_000_000).fill("x")],
    ["5 baris U+FDFA × 99.999 (NFKC 18×)", () => Array<string>(5).fill("\uFDFA".repeat(99_999))],
    ["50 baris U+FDFA × 33.333", () => Array<string>(50).fill("\uFDFA".repeat(33_333))],
    [
      "14 baris U+1F82 × 95.000 (NFD 4×, review #57 S1)",
      () => Array<string>(14).fill("\u1F82".repeat(95_000)),
    ],
    ["1 baris U+FDFA × 99.999 (NFKC 18× lalu NFD)", () => ["\uFDFA".repeat(99_999)]],
    ["40 baris ASCII × 100.000", () => Array<string>(40).fill("a ".repeat(50_000))],
    [
      "30 baris campuran simbol/lebar penuh",
      () => Array<string>(30).fill("// \u252C\u25CBD\u25CB \uFF34\uFF4F\uFF44\uFF4F ".repeat(4000)),
    ],
  ])("%s → TODO_ANGGARAN_HABIS, < 1 dtk", (_, buat) => {
    const b = buat();
    let h: ReturnType<typeof pindaiTodo> | undefined;
    // Ambang longgar (runner CI sibuk); lokal ±0,3 dtk. Batas sebenarnya = unit kerja, diuji di bawah.
    expect(waktu(() => (h = pindai(b)))).toBeLessThan(2000);
    expect(h).toEqual(HABIS);
    expect(putusanTodo(h as Apa, new Set())).toEqual({
      lolos: false,
      kode: "TODO_ANGGARAN_HABIS",
      rincian: ["a.ts"],
    });
  });
  it.each([
    ["1 baris U+FDFA × 50.000", "\uFDFA".repeat(50_000)],
    ["1 baris U+1F82 × 95.000", "\u1F82".repeat(95_000)],
  ])("%s (di bawah anggaran) tetap dipindai penuh", (_, b) => {
    let h: ReturnType<typeof pindaiTodo> | undefined;
    expect(waktu(() => (h = pindai([b])))).toBeLessThan(2000);
    expect(h?.batas).toBeUndefined();
  });
  it("tepat di batas: KERJA_PER_BARIS + panjang dihitung, baris kosong ikut", () => {
    const n = Math.floor(MAKS_KERJA_TODO / KERJA_PER_BARIS);
    expect(pindai(Array<string>(n).fill("")).batas).toBeUndefined();
    expect(pindai(Array<string>(n + 1).fill(""))).toEqual(HABIS);
  });
  it("prosa/media tidak menghabiskan anggaran; diff wajar tak tersentuh", () => {
    const h = pindaiTodo(
      fakta([
        entri("besar.md", { barisTambah: Array<string>(2_000_000).fill("x") }),
        entri("a.ts", { barisTambah: ["// TODO(PND-1)"] }),
      ]),
    );
    expect(h).toEqual({ pelanggaran: [], pnd: ["PND-1"] });
  });
  it("putusanTodo: batas tak dikenal → TODO_TIDAK_VALID; batas didahulukan dari pelanggaran biasa", () => {
    expect(putusanTodo({ pelanggaran: [], pnd: [], batas: "LAIN" as Apa }, new Set())).toEqual({
      lolos: false,
      kode: "TODO_TIDAK_VALID",
      rincian: [],
    });
    expect(
      putusanTodo(
        {
          pelanggaran: [{ path: "b.ts", baris: "x" }],
          pnd: ["PND-1"],
          batas: "TODO_ANGGARAN_HABIS",
        },
        new Set(),
      ),
    ).toMatchObject({ kode: "TODO_ANGGARAN_HABIS" });
  });
});
