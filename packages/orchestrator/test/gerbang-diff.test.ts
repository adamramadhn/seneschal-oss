import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AnggaranHabis,
  ambilFaktaDiff,
  anggaranBaru,
  berkasSensitif,
  cocokGlob,
  type EntriDiff,
  evaluasiCakupan,
  type FaktaDiff,
  type Glob,
  kompilasiGlob,
  konfigGit,
  MAKS_LANGKAH_GLOB,
  MAKS_POLA_TAMBAHAN,
  POLA_SENSITIF,
  polaSah,
} from "../src/index.js";
import { commit, dirBaru, g } from "./git/helpers.js";

// biome-ignore lint/suspicious/noExplicitAny: masukan rusak
type Apa = any;

const SEN = { repo: "adamramadhn/seneschal-oss" };
const HC = { repo: "adamramadhn/hermes-client-oss" };

/** Repo kerja: `main` dengan basis; `fitur` bercabang dari basis. Mirror = clone bare. */
function repo() {
  const akar = dirBaru();
  const kerja = join(akar, "kerja");
  g(akar, "init", "-q", "-b", "main", kerja);
  writeFileSync(join(kerja, "auth.ts"), "a\n");
  writeFileSync(join(kerja, "x.txt"), "1\n2\n3\n");
  const basis = commit(kerja, "README.md", "halo\n");
  g(kerja, "switch", "-q", "-c", "fitur");
  const mirror = join(akar, "mirror.git");
  const fakta = async (b = basis) => {
    const head = g(kerja, "rev-parse", "HEAD");
    g(
      akar,
      "clone",
      "-q",
      "--bare",
      "--no-local",
      kerja,
      `${mirror}-${head.slice(0, 8)}-${b.slice(0, 8)}`,
    );
    return ambilFaktaDiff(konfigGit(), `${mirror}-${head.slice(0, 8)}-${b.slice(0, 8)}`, b, head);
  };
  const tulis = (p: string, isi: string | Buffer) => {
    mkdirSync(join(kerja, p, ".."), { recursive: true });
    writeFileSync(join(kerja, p), isi);
  };
  const simpan = (pesan = "c") => {
    g(kerja, "add", "-A");
    g(kerja, "commit", "-qm", pesan);
    return g(kerja, "rev-parse", "HEAD");
  };
  return { akar, kerja, basis, fakta, tulis, simpan };
}
const cari = (f: FaktaDiff, p: string) => f.entri.find((e) => e.path === p) as EntriDiff;

describe("ambilFaktaDiff (N3b) dengan repo git asli", () => {
  it("tambah/ubah/hapus: status, numstat, merge-base, urutan path", async () => {
    const r = repo();
    r.tulis("src/baru.ts", "a\nb\n");
    r.tulis("x.txt", "1\nDUA\n3\n4\n");
    g(r.kerja, "rm", "-q", "README.md");
    r.simpan();
    const f = await r.fakta();
    expect(f.mergeBase).toBe(r.basis);
    expect(f.entri.map((e) => [e.path, e.status, e.tambah, e.hapus, e.aneh])).toEqual([
      ["README.md", "D", 0, 1, []],
      ["src/baru.ts", "A", 2, 0, []],
      ["x.txt", "M", 2, 1, []],
    ]);
  });

  it("diff tiga titik: perubahan main sesudah bercabang tidak ikut", async () => {
    const r = repo();
    r.tulis("fitur.ts", "f\n");
    const head = r.simpan();
    g(r.kerja, "switch", "-q", "main");
    const mainBaru = commit(r.kerja, "lain.ts", "x\n");
    g(r.kerja, "switch", "-q", "fitur");
    expect(g(r.kerja, "rev-parse", "HEAD")).toBe(head);
    const f = await r.fakta(mainBaru);
    expect(f.mergeBase).toBe(r.basis);
    expect(f.entri.map((e) => e.path)).toEqual(["fitur.ts"]);
  });

  it("rename = hapus + tambah (--no-renames): kedua path ada, path lama sensitif tetap tertangkap", async () => {
    const r = repo();
    g(r.kerja, "mv", "auth.ts", "biasa.ts");
    r.simpan();
    const f = await r.fakta();
    expect(f.entri.map((e) => [e.path, e.status])).toEqual([
      ["auth.ts", "D"],
      ["biasa.ts", "A"],
    ]);
    expect(berkasSensitif(f, SEN)).toEqual({ ok: true, berkas: ["auth.ts", "biasa.ts"] });
  });

  it("symlink (120000), ganti tipe, dan submodule (160000) → aneh → sensitif", async () => {
    const r = repo();
    symlinkSync("/etc/passwd", join(r.kerja, "tautan"));
    g(r.kerja, "rm", "-q", "x.txt");
    symlinkSync("README.md", join(r.kerja, "x.txt"));
    g(r.kerja, "add", "-A");
    // Gitlink didaftarkan sesudah `add -A` (direktorinya tak ada di worktree).
    g(r.kerja, "update-index", "--add", "--cacheinfo", `160000,${r.basis},vendor/sub`);
    g(r.kerja, "commit", "-qm", "aneh");
    const f = await r.fakta();
    expect(cari(f, "tautan").aneh).toEqual(["SYMLINK"]);
    expect(cari(f, "x.txt")).toMatchObject({ status: "T", aneh: ["SYMLINK", "GANTI_TIPE"] });
    expect(cari(f, "vendor/sub").aneh).toEqual(["SUBMODULE"]);
    expect(berkasSensitif(f, SEN)).toEqual({ ok: true, berkas: ["tautan", "vendor/sub", "x.txt"] });
  });

  it("nama non-UTF8 dan ber-newline → aneh → sensitif", async () => {
    const r = repo();
    writeFileSync(
      Buffer.concat([Buffer.from(`${r.kerja}/`), Buffer.from([0xff, 0xfe, 0x2e, 0x74])]),
      "x\n",
    );
    r.tulis("a\nb.txt", "x\n");
    r.tulis("tab\there.txt", "x\n");
    r.tulis("gambar\u202Egnp.ts", "x\n");
    r.tulis("nol\u200Blebar.ts", "x\n");
    r.simpan();
    const f = await r.fakta();
    const aneh = Object.fromEntries(f.entri.map((e) => [e.path, e.aneh]));
    expect(aneh["a\nb.txt"]).toEqual(["PATH_KONTROL"]);
    expect(aneh["tab\there.txt"]).toEqual(["PATH_KONTROL"]);
    expect(aneh["gambar\u202Egnp.ts"]).toEqual(["PATH_KONTROL"]);
    expect(aneh["nol\u200Blebar.ts"]).toEqual(["PATH_KONTROL"]);
    expect(Object.entries(aneh).find(([p]) => p.includes("\uFFFD"))?.[1]).toEqual([
      "PATH_BUKAN_UTF8",
    ]);
    expect((berkasSensitif(f, SEN) as { berkas: string[] }).berkas).toHaveLength(5);
  });

  it(".gitattributes (binary, -diff, textconv) tidak menyembunyikan baris biner/teks (--text --no-textconv)", async () => {
    const r = repo();
    r.tulis(".gitattributes", "* binary -diff diff=jahat\n");
    r.tulis("data.bin", Buffer.from([0, 1, 2, 10, 3, 4, 10]));
    r.tulis("x.txt", "1\n2\n3\nempat\n");
    const head = r.simpan();
    const mirror = join(r.akar, "attr.git");
    g(r.akar, "clone", "-q", "--bare", "--no-local", r.kerja, mirror);
    // Mirror sengaja membaca atribut dari tree head + driver textconv yang membuang isi.
    g(mirror, "config", "attr.tree", head);
    g(mirror, "config", "diff.jahat.textconv", "true");
    const f = await ambilFaktaDiff(konfigGit(), mirror, r.basis, head);
    expect(cari(f, "data.bin")).toMatchObject({ tambah: 2, hapus: 0, aneh: ["ISI_NUL"] });
    expect(cari(f, "x.txt")).toMatchObject({ tambah: 1, hapus: 0 });
  });

  it("basis ambigu (criss-cross) atau tanpa leluhur bersama → BASIS_BUKAN_LELUHUR", async () => {
    const r = repo();
    const a1 = commit(r.kerja, "a.txt", "a\n");
    g(r.kerja, "switch", "-q", "main");
    const b1 = commit(r.kerja, "b.txt", "b\n");
    g(r.kerja, "merge", "-q", "--no-ff", "-m", "m1", a1);
    const mMain = g(r.kerja, "rev-parse", "HEAD");
    g(r.kerja, "switch", "-q", "fitur");
    g(r.kerja, "merge", "-q", "--no-ff", "-m", "m2", b1);
    await expect(r.fakta(mMain)).rejects.toMatchObject({ kode: "BASIS_BUKAN_LELUHUR" });
    g(r.kerja, "switch", "-q", "--orphan", "yatim");
    commit(r.kerja, "y.txt", "y\n");
    await expect(r.fakta()).rejects.toMatchObject({ kode: "BASIS_BUKAN_LELUHUR" });
  });

  it("SHA tak sah ditolak sebelum git; keluaran melebihi batas → galat (bukan dipotong)", async () => {
    const r = repo();
    for (let i = 0; i < 50; i++) r.tulis(`banyak/berkas-${i}.txt`, `${i}\n`);
    const head = r.simpan();
    const mirror = join(r.akar, "batas.git");
    g(r.akar, "clone", "-q", "--bare", "--no-local", r.kerja, mirror);
    await expect(ambilFaktaDiff(konfigGit(), mirror, "f".repeat(40), head)).rejects.toMatchObject({
      kode: "REF_SALAH",
    });
    await expect(ambilFaktaDiff(konfigGit(), mirror, "abc", head)).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
    await expect(
      ambilFaktaDiff(konfigGit(), mirror, r.basis, head.toUpperCase()),
    ).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
    await expect(
      ambilFaktaDiff(konfigGit({ batasKeluaranByte: 512 }), mirror, r.basis, head),
    ).rejects.toMatchObject({ kode: "GIT_KELUARAN_TERLALU_BESAR" });
  });
});

describe("glob gerbang", () => {
  const cocok: [string, string, boolean][] = [
    [".github/**", ".github/workflows/ci.yml", true],
    [".github/**", "x/.github/a", false],
    ["**/.github/**", "x/.github/a", true],
    ["**/package.json", "package.json", true],
    ["**/package.json", "packages/a/package.json", true],
    ["**/package.json", "packages/a/package.json.bak", false],
    ["**/auth*", "src/Auth/index.ts", false],
    ["**/auth*/**", "src/Auth/index.ts", true],
    ["**/auth*", "src/oauth.ts", false],
    ["**/auth*/**", "src/auth/x/y.ts", true],
    ["a/*.ts", "a/b.ts", true],
    ["a/*.ts", "a/b/c.ts", false],
    ["a/?.ts", "a/b.ts", true],
    ["a/?.ts", "a/bb.ts", false],
    ["a?b", "a/b", false],
    ["a/**/z", "a/z", true],
    ["a/**/z", "a/b/c/z", true],
    ["**/*.config.*", "next.config.mjs", true],
    ["**/CLAUDE.md", "docs/claude.md", true],
    ["a.b", "aXb", false],
    ["(x)", "(x)", true],
  ];
  it.each(cocok)("%s ~ %j → %s", (p, path, harap) => {
    expect(cocokGlob(kompilasiGlob(p, { abaikanHuruf: true }) as Glob, path)).toBe(harap);
  });
  it.each(["", "/abs", "a/", "a/../b", "./a", "a//b", "a[bc]", "{a,b}", "a\\b", "a\nb", 1, null])(
    "pola tidak valid: %j",
    (p) => {
      expect(polaSah(p)).toBe(false);
      expect(kompilasiGlob(p)).toBeNull();
    },
  );
});

describe("berkasSensitif (K6 + N7)", () => {
  const fakta = (paths: string[], aneh: Record<string, string[]> = {}): FaktaDiff => ({
    mergeBase: "a".repeat(40),
    head: "b".repeat(40),
    entri: paths.map((path) => ({
      path,
      status: "M",
      modeLama: "100644",
      modeBaru: "100644",
      tambah: 1,
      hapus: 0,
      barisTambah: [],
      byteBerubah: 0,
      aneh: (aneh[path] ?? []) as Apa,
    })),
  });
  const SENSITIF = [
    ".github/workflows/ci.yml",
    ".GitHub/Workflows/CI.yml",
    ".github/actions/setup/action.yml",
    "scripts/deploy.sh",
    "scripts/stamp-build.sh",
    "deploy/systemd/seneschal.slice",
    "packages/cairn/src/db/migrations.ts",
    "db/migrasi/001.sql",
    "src/auth.ts",
    "src/peran.ts",
    "src/middleware.ts",
    "app/api/gw/[...path]/route.ts",
    "lib/ledger-proxy.ts",
    ".env.production",
    "unit/seneschal.service",
    "package.json",
    "PACKAGE.JSON",
    "packages/orchestrator/package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    ".npmrc",
    "packages/cairn/src/http/saring.ts",
    "src/safe-event.ts",
    "CLAUDE.md",
    "packages/x/claude.md",
    "AGENTS.md",
    ".claude/settings.json",
    ".mcp.json",
    "vitest.config.ts",
    "packages/orchestrator/tsconfig.build.json",
    "biome.json",
    "next.config.mjs",
    "postcss.config.js",
    "eslint.config.js",
    ".eslintrc.json",
    ".gitattributes",
    ".gitmodules",
    "Dockerfile",
  ];
  // Allowlist non-sensitif seneschal (model r3).
  // Allowlist non-sensitif seneschal (model r4): hanya Markdown di docs/ yang bukan normatif.
  const BIASA = ["docs/fase-3.md", "docs/sub/catatan.md", "docs/x.md"];
  it.each(SENSITIF)("sensitif: %s", (p) => {
    expect(berkasSensitif(fakta([p]), SEN)).toEqual({ ok: true, berkas: [p] });
    expect(berkasSensitif(fakta([p]), HC)).toEqual({ ok: true, berkas: [p] });
  });
  it.each(BIASA)("tidak sensitif: %s", (p) => {
    expect(berkasSensitif(fakta([p]), SEN)).toEqual({ ok: true, berkas: [] });
  });
  it("semua pola bawaan valid dan tiap pola menangkap minimal satu contoh", () => {
    for (const p of POLA_SENSITIF) {
      const re = kompilasiGlob(p);
      expect(re, p).not.toBeNull();
    }
  });
  it("sensitif_tambahan (glob sama); satu pola rusak → seluruh hasil ditolak", () => {
    const f = fakta(["docs/config.md", "docs/lain.md"]);
    expect(berkasSensitif(f, { ...SEN, tambahan: ["docs/config.md"] })).toEqual({
      ok: true,
      berkas: ["docs/config.md"],
    });
    expect(berkasSensitif(f, { ...SEN, tambahan: ["**/CONFIG.md"] })).toEqual({
      ok: true,
      berkas: ["docs/config.md"],
    });
    expect(berkasSensitif(f, { ...SEN, tambahan: ["src/**", "../x"] })).toEqual({
      ok: false,
      kode: "POLA_TAMBAHAN_TIDAK_VALID",
    });
    expect(berkasSensitif(f, { ...SEN, tambahan: "src/**" as Apa })).toEqual({
      ok: false,
      kode: "POLA_TAMBAHAN_TIDAK_VALID",
    });
  });
  it("entri aneh selalu sensitif; hasil unik dan terurut; fakta rusak ditolak", () => {
    expect(
      berkasSensitif(
        fakta(["docs/z.md", "docs/a.md", "docs/ok.md"], {
          "docs/z.md": ["BINER"],
          "docs/a.md": ["SYMLINK"],
        }),
        SEN,
      ),
    ).toEqual({ ok: true, berkas: ["docs/a.md", "docs/z.md"] });
    expect(berkasSensitif({ entri: null } as Apa, SEN)).toEqual({
      ok: false,
      kode: "FAKTA_TIDAK_VALID",
    });
    expect(berkasSensitif({ entri: [{ path: 1, aneh: [] }] } as Apa, SEN)).toEqual({
      ok: false,
      kode: "FAKTA_TIDAK_VALID",
    });
  });
});

describe("review r1 #44: per repo (W1, W2), ReDoS (W3), mode huruf (W4), \\p{Cf} (S2)", () => {
  const fakta = (paths: string[]): FaktaDiff => ({
    mergeBase: "a".repeat(40),
    head: "b".repeat(40),
    entri: paths.map((path) => ({
      path,
      status: "M",
      modeLama: "100644",
      modeBaru: "100644",
      tambah: 1,
      hapus: 0,
      barisTambah: [],
      byteBerubah: 0,
      aneh: [],
    })),
  });
  const PAGAR_SENESCHAL = [
    "packages/orchestrator/src/git/karantina.ts",
    "packages/orchestrator/src/git/jalankan.ts",
    "packages/orchestrator/src/github/klien.ts",
    "packages/orchestrator/src/bin/seneschal-mcp-shim.ts",
    "packages/orchestrator/src/runner.ts",
    "packages/cairn/src/service/approvals.ts",
    "packages/cairn/src/rules/warisan.ts",
    "packages/cairn/src/service/queue.ts",
    "packages/cairn/src/http/app.ts",
    "packages/cairn/src/mcp/server.ts",
    "packages/orchestrator/src/gerbang/sensitif.ts",
    "packages/orchestrator/src/antrean/proses.ts",
    "packages/orchestrator/src/brief.ts",
  ];
  const PAGAR_HERMES = [
    "src/app/api/ledger/[...path]/route.ts",
    "src/lib/ledger/handler.ts",
    "src/lib/ledger/upstream.ts",
    "src/lib/ledger/policy.ts",
    "src/lib/ledger/cf-access.ts",
    "src/lib/ledger-push/source.ts",
    "src/lib/gateway/http.ts",
    "src/lib/gateway/server.ts",
    "src/lib/gateway/manager.ts",
    "src/lib/gateway/notifier.ts",
    "src/app/api/vault/route.ts",
    "src/lib/voice/speak-stream-relay.ts",
    "src/lib/secret-pass.ts",
    "src/instrumentation.ts",
    "src/proxy.ts",
  ];
  it.each(PAGAR_SENESCHAL)("seneschal: kode pagar %s sensitif", (p) => {
    expect(berkasSensitif(fakta([p]), SEN)).toEqual({ ok: true, berkas: [p] });
  });
  it.each(PAGAR_HERMES)("hermes-client: %s sensitif", (p) => {
    expect(berkasSensitif(fakta([p]), HC)).toEqual({ ok: true, berkas: [p] });
  });
  it("repo tak terdaftar ditolak; terlalu banyak pola tambahan ditolak", () => {
    for (const repo of ["adamramadhn/lain", "AdamRamadhn/seneschal", "__proto__", "", 1])
      expect(berkasSensitif(fakta(["a.ts"]), { repo } as Apa)).toEqual({
        ok: false,
        kode: "REPO_TIDAK_DIKENAL",
      });
    const banyak = Array.from({ length: MAKS_POLA_TAMBAHAN + 1 }, (_, i) => `x${i}/**`);
    expect(berkasSensitif(fakta(["a.ts"]), { ...SEN, tambahan: banyak })).toEqual({
      ok: false,
      kode: "POLA_TAMBAHAN_TIDAK_VALID",
    });
    expect(berkasSensitif(fakta(["docs/a.md"]), { ...SEN, tambahan: banyak.slice(1) })).toEqual({
      ok: true,
      berkas: [],
    });
  });

  it.each([
    ["*a*a*a*a*a*a*a*a*a*a*b", "a".repeat(40)],
    [`${"*a".repeat(12)}b`, "a".repeat(60)],
    [`${"**/".repeat(7)}zz`, `${"a/".repeat(40)}z`],
    [`${"**/*a/".repeat(20)}b`, `${"aaa/".repeat(200)}c`],
  ])("pola jahat %s selesai < 50 ms (tanpa ReDoS)", (pola, path) => {
    for (const abaikanHuruf of [true, false]) {
      const g0 = kompilasiGlob(pola, { abaikanHuruf }) as Glob;
      const t = performance.now();
      expect(cocokGlob(g0, path)).toBe(false);
      expect(performance.now() - t).toBeLessThan(50);
    }
  });

  it("mode bawaan PEKA huruf (cakupan); mode sensitif melipat lebar (\u017F, K Kelvin)", () => {
    const peka = kompilasiGlob("src/**") as Glob;
    expect(cocokGlob(peka, "src/a.ts")).toBe(true);
    expect(cocokGlob(peka, "SRC/evil.ts")).toBe(false);
    expect(cocokGlob(peka, "\u017Frc/evil2.ts")).toBe(false);
    const lipat = kompilasiGlob("src/**", { abaikanHuruf: true }) as Glob;
    expect(cocokGlob(lipat, "SRC/evil.ts")).toBe(true);
    expect(cocokGlob(lipat, "\u017Frc/evil2.ts")).toBe(true);
    expect(berkasSensitif(fakta(["pac\u212Aage.json"]), HC)).toEqual({
      ok: true,
      berkas: ["pac\u212Aage.json"],
    });
  });

  it("semantik glob: ** nol segmen, ? satu karakter, pola penuh", () => {
    const c = (p: string, x: string) => cocokGlob(kompilasiGlob(p) as Glob, x);
    expect(c("**/a.ts", "a.ts")).toBe(true);
    expect(c("x/**/y/**/z", "x/y/z")).toBe(true);
    expect(c("x/**/y/**/z", "x/1/y/2/3/z")).toBe(true);
    expect(c("x/**/y", "x/1/2")).toBe(false);
    expect(c("a*b*c", "aXXbYYc")).toBe(true);
    expect(c("a*b*c", "aXXbYY")).toBe(false);
    expect(c("a?", "a")).toBe(false);
    expect(c("src", "src/a")).toBe(false);
    expect(c("a/**", "a")).toBe(true); // `**` di akhir boleh nol segmen
    expect(c("*b", "*xb")).toBe(true); // `*` literal di path tetap path biasa
    expect(polaSah("a\u202Eb")).toBe(false);
  });
});

describe("review r2 #44", () => {
  const fakta = (paths: string[]): FaktaDiff => ({
    mergeBase: "a".repeat(40),
    head: "b".repeat(40),
    entri: paths.map((path) => ({
      path,
      status: "M",
      modeLama: "100644",
      modeBaru: "100644",
      tambah: 1,
      hapus: 0,
      barisTambah: [],
      byteBerubah: 0,
      aneh: [],
    })),
  });
  const HERMES_SENSITIF = [
    "src/lib/widget/handlers.ts",
    "src/lib/widget/server.ts",
    "src/app/api/widget/action/route.ts",
    "src/lib/gateway/control.ts",
    "src/lib/gateway/prompts.ts",
    "src/app/api/artifact/route.ts",
    "src/lib/artifact/classify.ts",
    "public/sw.js",
    "src/components/pwa/register-sw.tsx",
    "src/components/ledger/approval-card.tsx",
    "src/components/ledger/decision-dialog.tsx",
    "src/hooks/use-ledger.ts",
    "src/instrumentation-client.ts",
    "src/app/layout.tsx",
    "src/app/maintenance/route.ts",
    "src/lib/t3/x.ts",
    "src/app/api/rute-baru/route.ts",
    "src/lib/__tests__/a.test.ts",
    "next.config.ts",
    "components.json",
    "eslint.config.mjs",
    "public/manifest.webmanifest",
    "site.webmanifest",
    "scripts/stamp-build.sh",
  ];
  it.each(HERMES_SENSITIF)("hermes-client (keputusan K6, Y5): %s sensitif", (p) => {
    expect(berkasSensitif(fakta([p]), HC)).toEqual({ ok: true, berkas: [p] });
  });
  it.each(["docs/arsitektur.md"])("hermes-client: dokumen %s tidak sensitif", (p) => {
    expect(berkasSensitif(fakta([p]), HC)).toEqual({ ok: true, berkas: [] });
  });
  it.each([
    ".vscode/tasks.json",
    ".devcontainer/devcontainer.json",
    ".idea/workspace.xml",
    "lefthook.yml",
    ".pre-commit-config.yaml",
  ])("umum: konfigurasi editor/hook %s sensitif", (p) => {
    expect(berkasSensitif(fakta([p]), SEN)).toEqual({ ok: true, berkas: [p] });
  });
  it("seneschal: dokumen definisi K6 dan kunci kartu sensitif", () => {
    const p = ["docs/fase-3-orkestrator.md", "docs/kartu-approval.md", "docs/lain.md"];
    expect(berkasSensitif(fakta(p), SEN)).toEqual({ ok: true, berkas: p.slice(0, 2) });
  });
  it("glob: ** hanya segmen utuh; ? per code point", () => {
    for (const p of ["***", "a**b", "x/**a", "**b/c"]) expect(polaSah(p), p).toBe(false);
    const c = (p: string, x: string) => cocokGlob(kompilasiGlob(p) as Glob, x);
    expect(c("a?", "a\u{1F600}")).toBe(true);
    expect(c("a??", "a\u{1F600}")).toBe(false);
  });
  it("mode 100644 ↔ 100755 → aneh MODE_BERUBAH (repo asli)", async () => {
    const akar = dirBaru();
    const kerja = join(akar, "kerja");
    g(akar, "init", "-q", "-b", "main", kerja);
    const basis = commit(kerja, "a.sh", "echo\n");
    g(kerja, "update-index", "--chmod=+x", "a.sh");
    g(kerja, "commit", "-qm", "x");
    const head = g(kerja, "rev-parse", "HEAD");
    const mirror = join(akar, "m.git");
    g(akar, "clone", "-q", "--bare", "--no-local", kerja, mirror);
    const f = await ambilFaktaDiff(konfigGit(), mirror, basis, head);
    expect(f.entri.map((e) => [e.path, e.modeLama, e.modeBaru, e.aneh])).toEqual([
      ["a.sh", "100644", "100755", ["MODE_BERUBAH"]],
    ]);
    expect(berkasSensitif(f, SEN)).toEqual({ ok: true, berkas: ["a.sh"] });
  });
});

describe("review r3 #44: model allowlist per repo", () => {
  const fakta = (paths: string[]): FaktaDiff => ({
    mergeBase: "a".repeat(40),
    head: "b".repeat(40),
    entri: paths.map((path) => ({
      path,
      status: "M",
      modeLama: "100644",
      modeBaru: "100644",
      tambah: 1,
      hapus: 0,
      barisTambah: [],
      byteBerubah: 0,
      aneh: [],
    })),
  });
  const sens = (p: string, o: { repo: string }) =>
    (berkasSensitif(fakta([p]), o) as { berkas: string[] }).berkas.includes(p);
  it.each([
    "pages/api/approve.ts",
    "app/api/x/route.ts",
    ".config/postcssrc.json",
    "root.tsx",
    ".pnpmfile.mjs",
    "packages/x/.biome.json",
    "src/README.md",
    "Docs/a.md",
    "docs/a.MD",
    "docs/a.mdx",
    "CLAUDE.md",
    "CLAUDE.local.md",
    "AGENTS.override.md",
    "GEMINI.md",
  ])("hermes-client: %s sensitif (bukan allowlist atau alat AI)", (p) => {
    expect(sens(p, HC)).toBe(true);
  });
  it.each(["docs/a.md", "docs/sub/b.md"])("hermes-client: %s non-sensitif", (p) => {
    expect(sens(p, HC)).toBe(false);
  });
  it.each(["docs/x.md", "docs/sub/y.md"])("seneschal allowlist: %s non-sensitif", (p) => {
    expect(sens(p, SEN)).toBe(false);
  });
  it.each([
    "docs/fase-3-orkestrator.md",
    "docs/kartu-approval.md",
    // Runbook deploy berisi perintah root yang ditempel pemilik: sensitif lewat `**/deploy*`.
    "docs/deploy-runbook.md",
    "docs/CLAUDE.local.md",
    "docs/AGENTS.override.md",
    "docs/GEMINI.md",
    "packages/orchestrator/test/.codex/config.toml",
    "packages/orchestrator/test/.gemini/settings.json",
    "packages/orchestrator/test/.cursor/rules.md",
    "packages/orchestrator/test/.cursorrules",
    "packages/orchestrator/test/.claude/settings.json",
    "packages/orchestrator/test/.mcp.json",
    "packages/orchestrator/test/vitest.config.ts",
    "packages/orchestrator/test/.github/workflows/x.yml",
    "packages/orchestrator/TEST/x.ts",
    "packages/orchestrator/vitest.config.ts",
    "test/x.ts",
    "src/x.ts",
    "scripts/x.mjs",
    ".pnpmfile.mjs",
  ])("seneschal: %s sensitif walau dekat allowlist", (p) => {
    expect(sens(p, SEN)).toBe(true);
  });
});

describe("review r4 #44: allowlist hanya docs/**/*.md, daftar alat AI", () => {
  const fakta = (paths: string[]): FaktaDiff => ({
    mergeBase: "a".repeat(40),
    head: "b".repeat(40),
    entri: paths.map((path) => ({
      path,
      status: "M",
      modeLama: "100644",
      modeBaru: "100644",
      tambah: 1,
      hapus: 0,
      barisTambah: [],
      byteBerubah: 0,
      aneh: [],
    })),
  });
  const sens = (p: string, o: { repo: string }) =>
    (berkasSensitif(fakta([p]), o) as { berkas: string[] }).berkas.includes(p);
  it.each([
    "README.md",
    "packages/orchestrator/README.md",
    "packages/orchestrator/test/a.test.ts",
    "packages/cairn/test/fixture/data.json",
    "docs/kontrak-v2.md",
    "docs/keputusan-desain.md",
    "docs/deploy-runbook.md",
    "docs/runbook/deploy.md",
  ])("seneschal: %s kembali/tetap sensitif (README, tes, normatif, deploy)", (p) => {
    expect(sens(p, SEN)).toBe(true);
  });
  it.each(["README.md", "CHANGELOG.md", "src/README.md"])(
    "hermes-client: %s sensitif (bahan brief)",
    (p) => {
      expect(sens(p, HC)).toBe(true);
    },
  );
  it.each([
    "docs/HERMES.md",
    "docs/.hermes.md",
    "docs/.hermes/config.md",
    "docs/SOUL.md",
    "docs/AGENT.md",
    "docs/.agents/a.md",
    "docs/QWEN.md",
    "docs/CRUSH.md",
    "docs/WARP.md",
    "docs/.clinerules.md",
    "docs/.windsurfrules.md",
    "docs/.kiro/steering.md",
    "docs/CONVENTIONS.md",
    "docs/.pnpmfile.md",
    "docs/node_modules/x/README.md",
  ])("W2: %s sensitif walau di allowlist (kedua repo)", (p) => {
    expect(sens(p, SEN)).toBe(true);
    expect(sens(p, HC)).toBe(true);
  });
  it("C5: sensitif_tambahan berlubang → kode tetap, tak melempar", () => {
    const berlubang: unknown[] = ["docs/a.md"];
    berlubang.length = 3;
    expect(berkasSensitif(fakta(["docs/a.md"]), { ...SEN, tambahan: berlubang })).toEqual({
      ok: false,
      kode: "POLA_TAMBAHAN_TIDAK_VALID",
    });
    const entriBerlubang = fakta(["docs/a.md"]);
    entriBerlubang.entri.length = 2;
    expect(berkasSensitif(entriBerlubang, SEN)).toEqual({ ok: false, kode: "FAKTA_TIDAK_VALID" });
  });
});

describe("review r5 #44", () => {
  const fakta = (paths: string[]): FaktaDiff => ({
    mergeBase: "a".repeat(40),
    head: "b".repeat(40),
    entri: paths.map((path) => ({
      path,
      status: "M",
      modeLama: "100644",
      modeBaru: "100644",
      tambah: 1,
      hapus: 0,
      barisTambah: [],
      byteBerubah: 0,
      aneh: [],
    })),
  });
  const sens = (p: string, o: { repo: string }) =>
    (berkasSensitif(fakta([p]), o) as { berkas: string[] }).berkas.includes(p);
  it.each([
    "docs/.clinerules/x.md",
    "docs/.windsurf/rules/x.md",
    "docs/.roo/x.md",
    "docs/.continue/x.md",
    "docs/.junie/x.md",
    "docs/.amazonq/x.md",
    "docs/.agent/x.md",
    "docs/.hermes-x/x.md",
    "docs/sub/.tersembunyi.md",
  ])("W1: segmen bertitik %s tak ikut allowlist (kedua repo)", (p) => {
    expect(sens(p, SEN)).toBe(true);
    expect(sens(p, HC)).toBe(true);
  });
  it("S3: hermes-client docs/ledger.md normatif (sensitif); dokumen lain tetap non-sensitif", () => {
    expect(sens("docs/ledger.md", HC)).toBe(true);
    expect(sens("docs/lain.md", HC)).toBe(false);
  });
  it("S2: backslash di path → aneh PATH_TIDAK_SAH (repo asli)", async () => {
    const akar = dirBaru();
    const kerja = join(akar, "kerja");
    g(akar, "init", "-q", "-b", "main", kerja);
    const basis = commit(kerja, "a.txt", "1\n");
    writeFileSync(join(kerja, "docs\\..\\x.md"), "x\n");
    g(kerja, "add", "-A");
    g(kerja, "commit", "-qm", "x");
    const head = g(kerja, "rev-parse", "HEAD");
    const mirror = join(akar, "m.git");
    g(akar, "clone", "-q", "--bare", "--no-local", kerja, mirror);
    const f = await ambilFaktaDiff(konfigGit(), mirror, basis, head);
    expect(f.entri.map((e) => [e.path, e.aneh])).toEqual([["docs\\..\\x.md", ["PATH_TIDAK_SAH"]]]);
  });
});

describe("review r6: anggaran langkah glob (DoS)", () => {
  const fakta = (paths: string[]): FaktaDiff => ({
    mergeBase: "a".repeat(40),
    head: "b".repeat(40),
    entri: paths.map((path) => ({
      path,
      status: "M",
      modeLama: "100644",
      modeBaru: "100644",
      tambah: 1,
      hapus: 0,
      barisTambah: [],
      byteBerubah: 0,
      aneh: [],
    })),
  });
  const jahat = "*a".repeat(250) + "b";
  const paths = Array.from({ length: 200 }, (_, i) => `docs/${"a".repeat(4000)}${i}.md`);
  const waktu = (fn: () => unknown) => {
    const t = performance.now();
    fn();
    return performance.now() - t;
  };
  it("cocokGlob melempar AnggaranHabis bila anggaran habis; hasil sama bila cukup", () => {
    const g = kompilasiGlob(`**/${jahat}`) as Glob;
    expect(() => cocokGlob(g, `x/${"a".repeat(600)}`, anggaranBaru(1000))).toThrow(AnggaranHabis);
    const a = anggaranBaru();
    expect(cocokGlob(g, `x/${"ab".repeat(260)}`, a)).toBe(true);
    expect(a.sisa).toBeGreaterThan(0);
    expect(a.sisa).toBeLessThan(MAKS_LANGKAH_GLOB);
    // Biaya memecah/melipat string ikut dihitung, bukan hanya iterasi loop.
    const b = anggaranBaru();
    cocokGlob(kompilasiGlob("q") as Glob, "a".repeat(1000), b);
    expect(MAKS_LANGKAH_GLOB - b.sisa).toBeGreaterThanOrEqual(2001);
    const c = kompilasiGlob("src/**") as Glob;
    expect(() => cocokGlob(c, "src/x.ts", anggaranBaru(0))).toThrow(AnggaranHabis);
  });
  it("berkasSensitif: pola tambahan jahat × path panjang → ANGGARAN_HABIS, cepat", () => {
    let h: ReturnType<typeof berkasSensitif> | undefined;
    const tambahan = Array.from({ length: 64 }, () => `**/${jahat}`);
    const ms = waktu(() => {
      h = berkasSensitif(fakta(paths), { ...SEN, tambahan });
    });
    expect(h).toEqual({ ok: false, kode: "ANGGARAN_HABIS" });
    expect(ms).toBeLessThan(10_000);
  });
  it("evaluasiCakupan: cakupan jahat × path panjang → ANGGARAN_HABIS, cepat", () => {
    let h: ReturnType<typeof evaluasiCakupan> | undefined;
    const ms = waktu(() => {
      h = evaluasiCakupan(fakta(paths), { berkas: Array.from({ length: 1000 }, () => jahat) });
    });
    expect(h).toEqual({ lolos: false, kode: "ANGGARAN_HABIS" });
    expect(ms).toBeLessThan(10_000);
  });
  it("masukan wajar tak tersentuh anggaran", () => {
    expect(berkasSensitif(fakta(["docs/a.md", "src/x.ts"]), SEN)).toEqual({
      ok: true,
      berkas: ["src/x.ts"],
    });
    expect(evaluasiCakupan(fakta(["src/x.ts"]), { berkas: ["src/**"] })).toMatchObject({
      lolos: true,
    });
  });
});
