import { entriSah, type FaktaDiff } from "./diff.js";
import { AnggaranHabis, anggaranBaru, cocokSalahSatu, type Glob, kompilasiGlob } from "./glob.js";

/**
 * Daftar sensitif UMUM K6 (§5.1 butir 5) + penegasan N7, sebagai BATAS BAWAH untuk semua repo.
 * Dicocokkan tanpa membedakan huruf besar/kecil, pada path lama dan baru (rename = hapus + tambah,
 * keduanya dinilai). Berlaku SELALU, juga untuk path di allowlist non-sensitif per repo.
 */
export const POLA_SENSITIF: readonly string[] = Object.freeze([
  // Workflow dan aksi CI (K6; seluruh .github karena aksi komposit dijalankan workflow).
  "**/.github/**",
  // Skrip deploy dan semua skrip yang dieksekusi (N7), direktori deploy (unit, polkit, wrapper).
  "**/scripts/**",
  "**/deploy*",
  "**/deploy*/**",
  // Migrasi DB.
  "**/*migrat*",
  "**/*migrat*/**",
  "**/*migrasi*",
  "**/*migrasi*/**",
  // Autentikasi, token, izin, proxy ledger hermes-client.
  "**/auth*",
  "**/auth*/**",
  "**/peran*",
  "**/peran*/**",
  "**/middleware*",
  "**/middleware*/**",
  "**/*proxy*",
  "**/api/gw/**",
  // Konfigurasi/env produksi dan unit systemd.
  "**/.env*",
  "**/*.service",
  "**/*.socket",
  "**/*.timer",
  "**/*.slice",
  "**/*.mount",
  "**/systemd/**",
  "**/polkit/**",
  "**/tmpfiles.d/**",
  "**/sudoers*",
  // Dependensi dan lockfile.
  "**/package.json",
  "**/pnpm-lock.yaml",
  "**/pnpm-workspace.yaml",
  "**/package-lock.json",
  "**/npm-shrinkwrap.json",
  "**/yarn.lock",
  "**/bun.lock*",
  "**/.npmrc",
  "**/.yarnrc*",
  "**/.pnpmfile.cjs",
  // Penyaring galat.
  "**/saring.ts",
  "**/safe-reason.ts",
  "**/safe-event.ts",
  "**/scrub-internal.ts",
  // Berkas pengendali agent (B7).
  // Berkas instruksi/konfigurasi alat AI (W3 r3): dimuat agent apa pun; selalu sensitif, juga di
  // allowlist non-sensitif (mis. `docs/CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.override.md`).
  "**/CLAUDE*.md",
  "**/AGENTS*.md",
  "**/GEMINI*.md",
  "**/.claude/**",
  "**/.codex/**",
  "**/.gemini/**",
  "**/.cursor/**",
  "**/.cursorrules",
  "**/.mcp.json",
  // Review r4 W2: Hermes (agen root VPS; diduga memuat `.hermes.md`/`HERMES.md`/`SOUL.md` dari cwd ke
  // atas, belum terverifikasi) dan agent lain; `.pnpmfile.*` (hook pnpm); `node_modules` vendored.
  "**/HERMES*.md",
  "**/.hermes*",
  "**/.hermes/**",
  "**/SOUL*.md",
  "**/AGENT.md",
  "**/.agents/**",
  "**/QWEN*.md",
  "**/CRUSH*.md",
  "**/WARP.md",
  "**/.clinerules*",
  "**/.clinerules*/**",
  "**/.windsurf*",
  "**/.windsurf*/**",
  "**/.kiro/**",
  "**/CONVENTIONS.md",
  "**/.pnpmfile.*",
  "**/node_modules/**",
  // Konfigurasi yang menentukan hasil CI/build (S2, N7).
  "**/vitest.config*",
  "**/tsconfig*",
  "**/biome.json*",
  "**/*.config.*",
  "**/.eslintrc*",
  "**/.babelrc*",
  "**/.gitattributes",
  "**/.gitmodules",
  "**/Dockerfile*",
  "**/Makefile",
  "**/.husky/**",
  // Konfigurasi editor/hook yang bisa menjalankan perintah di mesin pengembang/agent.
  "**/.vscode/**",
  "**/.devcontainer/**",
  "**/.idea/**",
  "**/lefthook*",
  "**/.pre-commit-config.yaml",
]);

/**
 * Model ALLOWLIST per repo (keputusan orkestrator, review r3–r4 M3a, §10.3 Y6): SEMUA path sensitif
 * KECUALI dokumen Markdown di `docs/`. README (bahan brief pekerja, §2.3/§3) dan tes (dieksekusi sesi
 * T3/Hermes di VPS dengan kredensial pemilik, setara kode) SENSITIF. Pengecualian tetap tunduk pada
 * `POLA_SENSITIF` umum (alat AI, workflow, `**\/deploy*`, …), `POLA_SENSITIF_REPO` (dokumen normatif),
 * `sensitif_tambahan`, dan entri aneh. Repo tak terdaftar → `REPO_TIDAK_DIKENAL`.
 */
export const POLA_NON_SENSITIF_REPO: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "adamramadhn/seneschal": Object.freeze(["docs/**/*.md"]),
  "adamramadhn/hermes-client": Object.freeze(["docs/**/*.md"]),
  // Nama baru sesudah repo dipindah (publik): aturan SAMA PERSIS dengan nama lama.
  "adamramadhn/seneschal-oss": Object.freeze(["docs/**/*.md"]),
  "adamramadhn/hermes-client-oss": Object.freeze(["docs/**/*.md"]),
});

/** Selalu sensitif per repo walau cocok allowlist: dokumen NORMATIF (K6, kartu, kontrak, keputusan). */
const NORMATIF_SENESCHAL = [
  "docs/fase-3-orkestrator.md",
  "docs/kartu-approval.md",
  "docs/kontrak-v2.md",
  "docs/keputusan-desain.md",
] as const;
// Desain keamanan /api/ledger, dirujuk normatif oleh kontrak-v2 (review r5 S3).
const NORMATIF_HERMES = ["docs/ledger.md"] as const;
export const POLA_SENSITIF_REPO: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "adamramadhn/seneschal": Object.freeze([...NORMATIF_SENESCHAL]),
  "adamramadhn/hermes-client": Object.freeze([...NORMATIF_HERMES]),
  // Nama baru sesudah repo dipindah (publik): aturan SAMA PERSIS dengan nama lama.
  "adamramadhn/seneschal-oss": Object.freeze([...NORMATIF_SENESCHAL]),
  "adamramadhn/hermes-client-oss": Object.freeze([...NORMATIF_HERMES]),
});

/** Batas `sensitif_tambahan` dari reviewer (masukan tak tepercaya). */
export const MAKS_POLA_TAMBAHAN = 64;

const sensitif = (p: string) => kompilasiGlob(p, { abaikanHuruf: true }) as Glob;
// Allowlist PEKA huruf (fail-closed: `TEST/`, `Docs/` bukan pengecualian).
const peka = (p: string) => kompilasiGlob(p) as Glob;
const BAWAAN = POLA_SENSITIF.map(sensitif);
const PER_REPO = new Map(
  Object.entries(POLA_NON_SENSITIF_REPO).map(([r, d]) => [
    r,
    { bebas: d.map(peka), wajib: (POLA_SENSITIF_REPO[r] ?? []).map(sensitif) },
  ]),
);

/** Repo terdaftar (punya allowlist `POLA_NON_SENSITIF_REPO`); repo lain selalu ditolak gerbang. */
export const repoDikenal = (repo: unknown): boolean =>
  typeof repo === "string" && PER_REPO.has(repo);

export type HasilSensitif =
  | { ok: true; berkas: string[] }
  | {
      ok: false;
      kode:
        | "POLA_TAMBAHAN_TIDAK_VALID"
        | "FAKTA_TIDAK_VALID"
        | "REPO_TIDAK_DIKENAL"
        | "ANGGARAN_HABIS";
    };

/**
 * Berkas sensitif di diff (murni). Sensitif bila entri aneh (symlink, submodule, biner, ganti tipe,
 * mode, path non-UTF8/kontrol/format), ATAU cocok `POLA_SENSITIF` umum, `POLA_SENSITIF_REPO[repo]`,
 * atau `tambahan` (`sensitif_tambahan` reviewer, ≤ `MAKS_POLA_TAMBAHAN`), ATAU TIDAK cocok allowlist
 * `POLA_NON_SENSITIF_REPO[repo]`. Hasil unik dan terurut. Satu pola tambahan tak valid → ditolak.
 * Total langkah pencocokan glob dibatasi `MAKS_LANGKAH_GLOB`; habis → `ANGGARAN_HABIS` (gagal-tertutup).
 */
export function berkasSensitif(
  f: FaktaDiff,
  o: { repo: string; tambahan?: readonly unknown[] },
): HasilSensitif {
  const repo = PER_REPO.get(typeof o?.repo === "string" ? o.repo : "");
  if (!repo) return { ok: false, kode: "REPO_TIDAK_DIKENAL" };
  const tambahan = o.tambahan ?? [];
  if (!Array.isArray(tambahan) || tambahan.length > MAKS_POLA_TAMBAHAN)
    return { ok: false, kode: "POLA_TAMBAHAN_TIDAK_VALID" };
  // `Array.from`: lubang di array menjadi `undefined` (pola tidak valid), bukan dilewati diam-diam.
  const ekstra = Array.from(tambahan, (p) => kompilasiGlob(p, { abaikanHuruf: true }));
  if (ekstra.some((p) => p === null)) return { ok: false, kode: "POLA_TAMBAHAN_TIDAK_VALID" };
  if (!Array.isArray(f?.entri)) return { ok: false, kode: "FAKTA_TIDAK_VALID" };
  const wajib = [...BAWAAN, ...repo.wajib, ...(ekstra as Glob[])];
  const berkas = new Set<string>();
  const a = anggaranBaru();
  for (const e of f.entri) {
    if (!entriSah(e)) return { ok: false, kode: "FAKTA_TIDAK_VALID" };
    // Segmen berawalan `.` (direktori/berkas titik di posisi mana pun: `.clinerules/`, `.roo/`,
    // `.continue/`, …) tak pernah ikut allowlist: konfigurasi alat tersembunyi selalu sensitif (r5 W1).
    const bertitik = e.path.split("/").some((s) => s.startsWith("."));
    let sens: boolean;
    try {
      sens =
        e.aneh.length > 0 ||
        cocokSalahSatu(e.path, wajib, a) ||
        bertitik ||
        !cocokSalahSatu(e.path, repo.bebas, a);
    } catch (x) {
      if (x instanceof AnggaranHabis) return { ok: false, kode: "ANGGARAN_HABIS" };
      throw x;
    }
    if (sens) berkas.add(e.path);
  }
  return { ok: true, berkas: [...berkas].sort() };
}
