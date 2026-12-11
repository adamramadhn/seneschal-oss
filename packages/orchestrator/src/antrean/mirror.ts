import { CABANG_BASE } from "../git/cabang.js";
import { GalatGit } from "../git/galat.js";
import { gitOk, jalankanGit, type KonfigGit } from "../git/jalankan.js";
import { dalamKunciMirror, segarkanMirror } from "../git/mirror.js";
import { RE_SHA_GERBANG, RE_TASK_GERBANG } from "./validasi.js";

/** `tidak_perlu`: `main` sudah leluhur X. `konflik`: tak ada commit/ref yang ditulis. */
export type HasilUpdateMerge =
  | { hasil: "bersih"; sha: string }
  | { hasil: "konflik" | "tidak_perlu" };

/** Fakta git yang dibutuhkan proses antrean, selalu dari MIRROR milik daemon (bukan clone sesi). */
export interface MirrorAntrean {
  /** Fetch `main` dari remote ke mirror; kembalikan ujungnya (SHA 40 hex). */
  segarkanMain(): Promise<string>;
  /** `leluhur` sama dengan atau leluhur `turunan` (`git merge-base --is-ancestor`). */
  leluhur(leluhur: string, turunan: string): Promise<boolean>;
  /** Parent commit berurutan (`git rev-list --parents -n1 <sha>`); indeks 0 = `^1`. */
  parent(sha: string): Promise<string[]>;
  /**
   * Update-merge (§5.3, N3c) di mirror bare tanpa worktree: `merge-tree --write-tree X main` lalu
   * `commit-tree -p X -p main` (^1 = X yang di-review, ^2 = `main`), dan `refs/karantina/<task>` digeser
   * X → M secara compare-and-swap supaya `push(task)` mengirim M (fast-forward). Ref ≠ X → galat.
   */
  updateMerge(task: string, x: string, main: string): Promise<HasilUpdateMerge>;
  /** Batalkan update-merge yang belum dicatat: `refs/karantina/<task>` M → X, hanya bila masih M (CAS). */
  kembalikanUpdateMerge(task: string, m: string, x: string): Promise<void>;
  /** Tree commit (`<sha>^{tree}`). */
  tree(sha: string): Promise<string>;
  /** Tree hasil `merge-tree --write-tree a b`; konflik → `null`. */
  mergeTree(a: string, b: string): Promise<string | null>;
  /**
   * Path workflow yang ADA di commit `main` (§5.2, M2a3): blob biasa langsung di `.github/workflows/`
   * berakhiran `.yml`/`.yaml` (yang dijalankan GitHub). Symlink/submodule/subdirektori tidak ikut.
   */
  workflowMain(main: string): Promise<string[]>;
}

const RE_WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/;

const shaSah = (s: string) => {
  if (!RE_SHA_GERBANG.test(s)) throw new GalatGit("ARGUMEN_TIDAK_VALID");
  return s;
};

/** Implementasi `MirrorAntrean` dengan git asli di mirror bare (`asal` = URL/jalur remote). */
export function mirrorGit(k: KonfigGit, mirror: string, asal: string): MirrorAntrean {
  const g = { gitDir: mirror };
  const leluhur = async (a: string, b: string) => {
    const h = await jalankanGit(k, ["merge-base", "--is-ancestor", shaSah(a), shaSah(b)], g);
    // 0 = leluhur, 1 = bukan; kode lain (objek hilang, dsb.) = galat, bukan "bukan leluhur".
    if (h.kode === 0 || h.kode === 1) return h.kode === 0;
    throw new GalatGit("GIT_GAGAL", h.stderr);
  };
  const updateMerge = async (task: string, x: string, main: string): Promise<HasilUpdateMerge> => {
    const ref = `refs/karantina/${task}`;
    const kini = (
      await gitOk(k, ["rev-parse", "--verify", `${ref}^{commit}`], "REF_SALAH", g)
    ).trim();
    if (kini !== x) throw new GalatGit("REF_SALAH");
    if (await leluhur(main, x)) return { hasil: "tidak_perlu" };
    const mt = await jalankanGit(k, ["merge-tree", "--write-tree", "--no-messages", x, main], g);
    if (mt.kode === 1) return { hasil: "konflik" };
    if (mt.kode !== 0) throw new GalatGit("GIT_GAGAL", mt.stderr);
    const tree = shaSah(mt.stdout.split("\n")[0] ?? "");
    const id = ["-c", "user.name=Seneschal", "-c", "user.email=seneschal@localhost.invalid"];
    const pesan = `Merge main ke seneschal/${task} (update-merge daemon)`;
    const args = [...id, "commit-tree", tree, "-p", x, "-p", main, "-m", pesan];
    const m = shaSah((await gitOk(k, args, "GIT_GAGAL", g)).trim());
    await gitOk(k, ["update-ref", ref, m, x], "GIT_GAGAL", g);
    return { hasil: "bersih", sha: m };
  };
  return {
    tree: async (sha) =>
      shaSah(
        (await gitOk(k, ["rev-parse", "--verify", `${shaSah(sha)}^{tree}`], "GIT_GAGAL", g)).trim(),
      ),
    mergeTree: async (a, b) => {
      const mt = await jalankanGit(
        k,
        ["merge-tree", "--write-tree", "--no-messages", shaSah(a), shaSah(b)],
        g,
      );
      if (mt.kode === 1) return null;
      if (mt.kode !== 0) throw new GalatGit("GIT_GAGAL", mt.stderr);
      return shaSah(mt.stdout.split("\n")[0] ?? "");
    },
    updateMerge: async (task, x, main) => {
      if (!RE_TASK_GERBANG.test(task)) throw new GalatGit("ARGUMEN_TIDAK_VALID");
      const [a, b] = [shaSah(x), shaSah(main)];
      return dalamKunciMirror(mirror, () => updateMerge(task, a, b));
    },
    kembalikanUpdateMerge: async (task, m, x) => {
      if (!RE_TASK_GERBANG.test(task)) throw new GalatGit("ARGUMEN_TIDAK_VALID");
      const args = ["update-ref", `refs/karantina/${task}`, shaSah(x), shaSah(m)];
      await dalamKunciMirror(mirror, () => gitOk(k, args, "REF_SALAH", g));
    },
    segarkanMain: async () => shaSah(await segarkanMirror(k, mirror, asal, CABANG_BASE)),
    async workflowMain(main) {
      const args = ["ls-tree", "-z", shaSah(main), "--", ".github/workflows/"];
      const out = await gitOk(k, args, "GIT_GAGAL", g);
      const hasil: string[] = [];
      for (const baris of out.split("\0")) {
        if (!baris) continue;
        const m = /^(100644|100755) blob [0-9a-f]{40}\t(.+)$/s.exec(baris);
        // Path bukan UTF-8 (U+FFFD setelah dekode) tak pernah sama dengan path API: dibuang.
        const p = m?.[2];
        if (p && RE_WORKFLOW.test(p) && !p.includes("\uFFFD")) hasil.push(p);
      }
      return hasil;
    },
    leluhur,
    async parent(sha) {
      const out = await gitOk(
        k,
        ["rev-list", "--parents", "-n1", shaSah(sha), "--"],
        "GIT_GAGAL",
        g,
      );
      const [diri, ...p] = out.trim().split(" ");
      if (diri !== sha) throw new GalatGit("GIT_GAGAL", "rev-list tak dikenali");
      return p.map(shaSah);
    },
  };
}
