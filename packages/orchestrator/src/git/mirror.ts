import { existsSync, readdirSync, rmSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { CABANG_BASE } from "./cabang.js";
import { GalatGit, keGalatGit } from "./galat.js";
import { gitOk, type KonfigGit } from "./jalankan.js";

const RE_CABANG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export { CABANG_BASE } from "./cabang.js";

const RE_SHA = /^[0-9a-f]{40}$/;

const antrean = new Map<string, Promise<unknown>>();

/**
 * Serialkan operasi yang MENULIS/membaca-lalu-menulis mirror yang sama dalam satu proses (segarkan,
 * bundle basis, promosi karantina). Antar-proses TIDAK dikunci: asumsinya satu daemon per mirror.
 */
export function dalamKunciMirror<T>(mirror: string, fn: () => Promise<T>): Promise<T> {
  const hasil = (antrean.get(mirror) ?? Promise.resolve()).then(fn, fn);
  const ekor = hasil.catch(() => {});
  antrean.set(mirror, ekor);
  ekor.then(() => antrean.get(mirror) === ekor && antrean.delete(mirror));
  return hasil;
}

/** Sisa `tmp_pack_*` dari fetch yang dibunuh (mis. batas waktu); aman di bawah kunci mirror. */
export function bersihkanSisaPack(mirror: string): void {
  const dir = join(mirror, "objects/pack");
  try {
    for (const f of readdirSync(dir)) {
      if (f.startsWith("tmp_pack_")) rmSync(join(dir, f), { force: true });
    }
  } catch {}
}

/** Mirror = repo bare milik daemon (bukan clone kerja). Dibuat bila belum ada. */
export async function siapkanMirror(k: KonfigGit, mirror: string): Promise<void> {
  try {
    if (!isAbsolute(mirror)) throw new GalatGit("ARGUMEN_TIDAK_VALID");
    if (!existsSync(join(mirror, "HEAD"))) {
      await gitOk(k, ["init", "--bare", "--quiet", "--initial-branch=main", mirror], "GIT_GAGAL");
    }
  } catch (e) {
    throw keGalatGit(e);
  }
}

/** Ambil `cabang` dari `asal` (URL/jalur) ke mirror; kembalikan SHA ujungnya. Objek di-fsck saat masuk. */
export async function segarkanMirror(
  k: KonfigGit,
  mirror: string,
  asal: string,
  cabang = CABANG_BASE,
): Promise<string> {
  try {
    if (!RE_CABANG.test(cabang)) throw new GalatGit("ARGUMEN_TIDAK_VALID");
    const ref = `refs/heads/${cabang}`;
    const g = { gitDir: mirror };
    const args = ["-c", "transfer.fsckObjects=true", "fetch", "--quiet", "--no-tags"];
    return await dalamKunciMirror(mirror, async () => {
      try {
        const sisa = ["--no-write-fetch-head", "--", asal, `+${ref}:${ref}`];
        await gitOk(k, [...args, ...sisa], "GIT_GAGAL", g);
      } catch (e) {
        bersihkanSisaPack(mirror);
        throw e;
      }
      return (await gitOk(k, ["rev-parse", "--verify", `${ref}^{commit}`], "GIT_GAGAL", g)).trim();
    });
  } catch (e) {
    throw keGalatGit(e);
  }
}

/**
 * Bundle basis ke spool `masuk/` sesi (`tujuan` mutlak). Sesi tak melihat `masuk/` (tak di-bind, docs §10.3
 * S17): helper pra menyalinnya ke `siap/` atau meng-clone-nya ke `kerja/` (M5a2). SHA basis dibaca dari
 * bundle JADI (`list-heads`), bukan dari `rev-parse` terpisah, jadi pasti sama dengan isi bundle.
 */
export async function bundleBasis(
  k: KonfigGit,
  mirror: string,
  tujuan: string,
  cabang = CABANG_BASE,
): Promise<string> {
  try {
    if (!RE_CABANG.test(cabang) || !isAbsolute(tujuan)) throw new GalatGit("ARGUMEN_TIDAK_VALID");
    const ref = `refs/heads/${cabang}`;
    const g = { gitDir: mirror };
    return await dalamKunciMirror(mirror, async () => {
      // HEAD ikut di bundle (diarahkan ke cabang) agar `git clone` dari bundle langsung checkout cabang itu.
      await gitOk(k, ["symbolic-ref", "HEAD", ref], "GIT_GAGAL", g);
      await gitOk(k, ["bundle", "create", "--quiet", tujuan, ref, "HEAD"], "GIT_GAGAL", g);
      const kepala = await gitOk(k, ["bundle", "list-heads", tujuan], "GIT_GAGAL", g);
      const sha = new Map(
        kepala.split("\n").map((l) => l.split(" ").reverse() as [string, string]),
      );
      const basis = sha.get(ref);
      if (!basis || !RE_SHA.test(basis) || sha.get("HEAD") !== basis)
        throw new GalatGit("GIT_GAGAL");
      return basis;
    });
  } catch (e) {
    throw keGalatGit(e);
  }
}

/**
 * Manifest deps offline (deploy/README "Dependensi offline pekerja"; selaras `validasiDeps` sesi-lib.mjs):
 * `package.json` di akar/direktori workspace (segmen tanpa awalan `.`, bukan `node_modules`).
 */
const RE_MANIFEST_DEPS =
  /^(?:(?!node_modules\/)[A-Za-z0-9_@][A-Za-z0-9._@-]{0,99}\/){0,8}package\.json$/;
export const MAKS_DEPS_BYTE = 4 * 1024 * 1024;

/**
 * `deps.json` untuk helper pra (`{versi:1, berkas:{<jalur>: <isi>}}`) dari UJUNG cabang base mirror, bukan head
 * PR: lockfile yang diubah agent tak pernah memicu build/unduhan. Repo tanpa `pnpm-lock.yaml` + `package.json`
 * akar, > 200 manifest, atau > 4 MiB → `null` (sesi tanpa deps; brief punya jalan keluar).
 */
export async function manifestDeps(
  k: KonfigGit,
  mirror: string,
  cabang = CABANG_BASE,
): Promise<string | null> {
  try {
    if (!RE_CABANG.test(cabang) || !isAbsolute(mirror)) throw new GalatGit("ARGUMEN_TIDAK_VALID");
    const ref = `refs/heads/${cabang}`;
    const g = { gitDir: mirror };
    return await dalamKunciMirror(mirror, async () => {
      const semua = await gitOk(k, ["ls-tree", "-r", "-z", "--name-only", ref], "GIT_GAGAL", g);
      const jalur = semua
        .split("\0")
        .filter(
          (j) => RE_MANIFEST_DEPS.test(j) || j === "pnpm-lock.yaml" || j === "pnpm-workspace.yaml",
        )
        .sort();
      if (
        !jalur.includes("pnpm-lock.yaml") ||
        !jalur.includes("package.json") ||
        jalur.length > 200
      )
        return null;
      const berkas: Record<string, string> = {};
      for (const j of jalur)
        berkas[j] = await gitOk(k, ["cat-file", "blob", `${ref}:${j}`], "GIT_GAGAL", g);
      const teks = `${JSON.stringify({ versi: 1, berkas })}\n`;
      return Buffer.byteLength(teks, "utf8") > MAKS_DEPS_BYTE ? null : teks;
    });
  } catch (e) {
    throw keGalatGit(e);
  }
}

const RE_TASK = /^T-[1-9][0-9]{0,8}$/;

/**
 * Bundle kepala task (`refs/karantina/T-n` di mirror = head PR terakhir yang daemon terima) untuk putaran
 * perbaikan (§3): sesi pekerja baru meng-clone bundle ini lalu `checkout -B seneschal/T-n <X>`. HEAD
 * bundle diarahkan ke ref itu (di bawah kunci mirror, lalu dikembalikan ke `refs/heads/main`) agar
 * `git clone` dari bundle mengambil objeknya. Kembalian = SHA X (dibaca dari bundle jadi).
 * #92 S3: HEAD yang tertinggal di `refs/karantina/…` (proses mati di antara pengarahan dan pemulihan)
 * dipulihkan ke `refs/heads/<cabangBase>`, bukan dianggap HEAD asli (bundle berikutnya tak gagal terus).
 */
export async function bundleKarantina(
  k: KonfigGit,
  mirror: string,
  tujuan: string,
  task: string,
  cabangBase = CABANG_BASE,
): Promise<string> {
  try {
    // #103 N1: hanya `CABANG_BASE` (base lain belum didukung antrean/gerbang).
    if (!RE_TASK.test(task) || !isAbsolute(tujuan) || cabangBase !== CABANG_BASE)
      throw new GalatGit("ARGUMEN_TIDAK_VALID");
    const ref = `refs/karantina/${task}`;
    const g = { gitDir: mirror };
    return await dalamKunciMirror(mirror, async () => {
      await gitOk(k, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], "REF_SALAH", g);
      // #79 C3: HEAD dikembalikan ke nilai SEBELUMNYA (base mirror), bukan `main` tetap.
      let asli = (await gitOk(k, ["symbolic-ref", "HEAD"], "GIT_GAGAL", g)).trim();
      if (/^refs\/karantina\/T-[1-9][0-9]{0,8}$/.test(asli)) asli = `refs/heads/${cabangBase}`;
      if (!/^refs\/heads\/[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(asli))
        throw new GalatGit("GIT_GAGAL", "HEAD mirror tak dikenal");
      try {
        await gitOk(k, ["symbolic-ref", "HEAD", ref], "GIT_GAGAL", g);
        await gitOk(k, ["bundle", "create", "--quiet", tujuan, ref, "HEAD"], "GIT_GAGAL", g);
      } finally {
        await gitOk(k, ["symbolic-ref", "HEAD", asli], "GIT_GAGAL", g);
      }
      const kepala = await gitOk(k, ["bundle", "list-heads", tujuan], "GIT_GAGAL", g);
      const sha = new Map(
        kepala.split("\n").map((l) => l.split(" ").reverse() as [string, string]),
      );
      const x = sha.get(ref);
      if (!x || !RE_SHA.test(x) || sha.get("HEAD") !== x) throw new GalatGit("GIT_GAGAL");
      return x;
    });
  } catch (e) {
    throw keGalatGit(e);
  }
}
