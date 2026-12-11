import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { GalatGit, keGalatGit } from "../git/galat.js";
import { gitOk, type KonfigGit } from "../git/jalankan.js";
import { dalamKunciMirror } from "../git/mirror.js";
import { headClone } from "./review.js";

const RE_TASK = /^T-[1-9][0-9]{0,8}$/;
const RE_SHA = /^[0-9a-f]{40}$/;
const argumenSalah = () => new GalatGit("ARGUMEN_TIDAK_VALID");

/** Ref sementara di mirror untuk bundle review; dihapus lagi setelah bundle dibuat. */
export const refReview = (task: string) => `refs/seneschal-review/${task}`;

/**
 * Bundle review dari mirror milik daemon (M3b): TEPAT satu ref, `refs/seneschal-review/<task>` = `sha`
 * (riwayat penuh, tanpa prasyarat, jadi `git log`/`git diff <merge-base>` jalan di clone). `sha` berasal
 * dari fakta daemon (ref karantina/PR di mirror), bukan dari klaim pekerja. `tujuan` mutlak, belum ada.
 */
export async function bundleReview(
  k: KonfigGit,
  mirror: string,
  task: string,
  sha: string,
  tujuan: string,
): Promise<void> {
  try {
    if (!RE_TASK.test(task) || !RE_SHA.test(sha) || !isAbsolute(tujuan) || !isAbsolute(mirror))
      throw argumenSalah();
    if (existsSync(tujuan)) throw argumenSalah();
    const ref = refReview(task);
    const g = { gitDir: mirror };
    await dalamKunciMirror(mirror, async () => {
      await gitOk(k, ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`], "REF_SALAH", g);
      await gitOk(k, ["update-ref", ref, sha], "GIT_GAGAL", g);
      try {
        await gitOk(k, ["bundle", "create", "--quiet", tujuan, ref], "GIT_GAGAL", g);
      } finally {
        await gitOk(k, ["update-ref", "-d", ref], "GIT_GAGAL", g).catch(() => {});
      }
      const kepala = (await gitOk(k, ["bundle", "list-heads", tujuan], "GIT_GAGAL", g)).trim();
      if (kepala !== `${sha} ${ref}`) {
        rmSync(tujuan, { force: true });
        throw new GalatGit("BUNDLE_RUSAK");
      }
    });
  } catch (e) {
    throw keGalatGit(e);
  }
}

/** chmod a-w seluruh pohon (dir 0555, berkas 0444/0555) tanpa mengikuti symlink. */
function jadikanBacaSaja(dir: string): void {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isSymbolicLink()) continue; // chmod mengikuti symlink: dilewati
    if (e.isDirectory()) jadikanBacaSaja(p);
    else if (e.isFile()) chmodSync(p, lstatSync(p).mode & 0o111 ? 0o555 : 0o444);
  }
  chmodSync(dir, 0o555);
}

/**
 * Clone BARU untuk reviewer (bukan checkout pekerja): `init` + `fetch` dari bundle review ke `tujuan`
 * (mutlak, belum ada; induknya milik daemon), checkout lepas pada `sha` persis dengan env git daemon
 * (N3a: tanpa config global/sistem, hook, LFS smudge, atau filter), verifikasi HEAD, lalu seluruh pohon
 * dijadikan baca-saja. Baca-saja ini hanya mengikat bila proses reviewer ber-uid lain dari pemilik clone
 * (sandbox, §4.2); pada jalur lokal (uid sama) ia hanya pencegah ketidaksengajaan. Gagal → `tujuan` dihapus.
 */
export async function siapkanCloneReview(
  k: KonfigGit,
  bundle: string,
  task: string,
  sha: string,
  tujuan: string,
): Promise<string> {
  try {
    if (!RE_TASK.test(task) || !RE_SHA.test(sha) || !isAbsolute(bundle) || !isAbsolute(tujuan))
      throw argumenSalah();
    if (existsSync(tujuan) || !existsSync(dirname(tujuan))) throw argumenSalah();
    mkdirSync(tujuan, { mode: 0o700 });
    try {
      const c = { cwd: tujuan };
      await gitOk(k, ["init", "--quiet", "--initial-branch=kosong"], "GIT_GAGAL", c);
      const spec = `+${refReview(task)}:refs/heads/review`;
      await gitOk(k, ["fetch", "--quiet", "--no-tags", "--", bundle, spec], "BUNDLE_RUSAK", c);
      // Hanya ujung bundle itu sendiri yang boleh di-checkout (bukan leluhur di riwayatnya).
      const ujung = await gitOk(
        k,
        ["rev-parse", "--verify", "refs/heads/review"],
        "BUNDLE_RUSAK",
        c,
      );
      if (ujung.trim() !== sha) throw new GalatGit("REF_SALAH");
      await gitOk(k, ["checkout", "--quiet", "--detach", sha], "REF_SALAH", c);
      if ((await headClone(k, tujuan)) !== sha) throw new GalatGit("REF_SALAH");
      jadikanBacaSaja(tujuan);
      return sha;
    } catch (e) {
      hapusCloneReview(tujuan);
      throw e;
    }
  } catch (e) {
    throw keGalatGit(e);
  }
}

/** Hapus clone review (yang dibuat baca-saja): kembalikan izin tulis lalu hapus. */
export function hapusCloneReview(tujuan: string): void {
  const buka = (dir: string) => {
    try {
      chmodSync(dir, 0o700);
      for (const e of readdirSync(dir, { withFileTypes: true }))
        if (e.isDirectory()) buka(join(dir, e.name));
    } catch {}
  };
  buka(tujuan);
  rmSync(tujuan, { recursive: true, force: true });
}

/** Opsi diff yang sama dengan gerbang M3a (N3b): `.gitattributes` (binary, textconv, ext-diff) tak berpengaruh. */
const OPSI_PATCH = ["-r", "--no-renames", "--no-ext-diff", "--no-textconv", "--text", "--no-color"];
export const BATAS_PATCH_REVIEW = 512 * 1024;

/**
 * Patch `mergeBase..head` dari mirror milik daemon untuk brief reviewer (reviewer tak punya git, Z11).
 * Melebihi `maksByte` → `null` (diff tak disertakan; putusan `aman` atas diff tak lengkap tidak sah).
 */
export async function ambilPatchReview(
  k: KonfigGit,
  mirror: string,
  mergeBase: string,
  head: string,
  maksByte = BATAS_PATCH_REVIEW,
): Promise<string | null> {
  try {
    if (!RE_SHA.test(mergeBase) || !RE_SHA.test(head) || !isAbsolute(mirror)) throw argumenSalah();
    const args = ["diff-tree", ...OPSI_PATCH, "-p", mergeBase, head, "--"];
    return await gitOk(k, args, "GIT_GAGAL", { gitDir: mirror, batasKeluaranByte: maksByte });
  } catch (e) {
    const g = keGalatGit(e);
    if (g.kode === "GIT_KELUARAN_TERLALU_BESAR") return null;
    throw g;
  }
}
