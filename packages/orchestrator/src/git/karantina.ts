import { closeSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { ambilBundle } from "./bundle.js";
import { bukaDir } from "./dirfd.js";
import { GalatGit, keGalatGit } from "./galat.js";
import { gitOk, jalankanGit, type KonfigGit, pastikanBatasMemori } from "./jalankan.js";
import { bersihkanSisaPack, dalamKunciMirror } from "./mirror.js";

export interface BatasBundle {
  bundleByte: number;
  objekByte: number;
  /** Jumlah ukuran TAK TERKOMPRESI semua objek baru (delta kecil bisa mengembang jadi ratusan MiB). */
  totalByte: number;
  jumlahObjek: number;
  jumlahCommit: number;
}
export const BATAS_BUNDLE: BatasBundle = {
  bundleByte: 64 << 20,
  objekByte: 8 << 20,
  totalByte: 256 << 20,
  jumlahObjek: 20_000,
  jumlahCommit: 500,
};

export interface PermintaanBundle {
  /** `T-<n>`; satu-satunya ref yang sah: `refs/heads/seneschal/T-<n>`. */
  task: string;
  /** SHA basis (hasil `bundleBasis`); harus leluhur ujung. */
  basis: string;
  dirKeluar: string;
  namaBundle: string;
  mirror: string;
  /** Direktori milik daemon (mutlak, 0700); tiap verifikasi memakai subdirektori sementara. */
  dirKarantina: string;
  batas?: Partial<BatasBundle>;
}

export interface HasilBundle {
  ref: string;
  tip: string;
  jumlahCommit: number;
  jumlahObjek: number;
}

const RE_TASK = /^T-[1-9][0-9]{0,8}$/;
const RE_SHA = /^[0-9a-f]{40}$/;

/**
 * Salin bundle (N2) → repo karantina bare TERPISAH (N3d) → verifikasi → promosi ke `refs/karantina/T-n`
 * di mirror. Mirror hanya dibaca lewat `alternates` selama verifikasi, tidak pernah ditulis. Objek masuk
 * di-fsck (`transfer.fsckObjects`). Gagal di mana pun → `GalatGit` berkode tetap.
 * Batas: bom kompresi tidak bisa diukur sebelum di-inflate; ia dibatasi memori (`RLIMIT_AS` + objek
 * > ambang di-stream), WAKTU, lalu ukuran per objek DAN total diperiksa sebelum promosi.
 * Tanpa `prlimit` (dan tanpa opt-out) ditolak: `BATAS_MEMORI_TIDAK_ADA`.
 */
export async function terimaBundle(k: KonfigGit, p: PermintaanBundle): Promise<HasilBundle> {
  try {
    return await prosesBundle(k, p);
  } catch (e) {
    throw keGalatGit(e); // batas publik: tak ada galat mentah (pesan bisa memuat argv/jalur)
  }
}

async function prosesBundle(k: KonfigGit, p: PermintaanBundle): Promise<HasilBundle> {
  pastikanBatasMemori(k);
  const b = { ...BATAS_BUNDLE, ...p.batas };
  if (!RE_TASK.test(p.task) || !RE_SHA.test(p.basis) || !isAbsolute(p.mirror)) {
    throw new GalatGit("ARGUMEN_TIDAK_VALID");
  }
  closeSync(bukaDir(p.dirKarantina, { milikDaemon: true }));
  const kerja = mkdtempSync(join(p.dirKarantina, "k-"));
  const berkas = join(kerja, "masuk.bundle");
  const repo = join(kerja, "repo.git");
  const g = { gitDir: repo };
  const ref = `refs/heads/seneschal/${p.task}`;
  try {
    ambilBundle(p.dirKeluar, p.namaBundle, berkas, b.bundleByte);
    await gitOk(k, ["init", "--bare", "--quiet", "--initial-branch=main", repo], "GIT_GAGAL");
    writeFileSync(join(repo, "objects/info/alternates"), `${p.mirror}/objects\n`);

    await gitOk(k, ["bundle", "verify", "--quiet", berkas], "BUNDLE_RUSAK", g);
    const kepala = await gitOk(k, ["bundle", "list-heads", berkas], "BUNDLE_RUSAK", {
      ...g,
      batasKeluaranByte: 16_384,
    }).catch((e) => {
      throw e instanceof GalatGit && e.kode === "GIT_KELUARAN_TERLALU_BESAR"
        ? new GalatGit("REF_SALAH")
        : e;
    });
    const baris = kepala.split("\n").filter(Boolean);
    const [tip, nama] = (baris[0] ?? "").split(" ");
    if (baris.length !== 1 || nama !== ref || !RE_SHA.test(tip ?? ""))
      throw new GalatGit("REF_SALAH");

    const f = await jalankanGit(
      k,
      [
        "-c",
        "transfer.fsckObjects=true",
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-write-fetch-head",
      ].concat(["--", berkas, `+${ref}:${ref}`]),
      g,
    );
    if (f.kode !== 0) {
      throw new GalatGit(/fsck error/.test(f.stderr) ? "FSCK_GAGAL" : "BUNDLE_RUSAK", f.stderr);
    }
    if ((await gitOk(k, ["cat-file", "-t", tip as string], "REF_SALAH", g)).trim() !== "commit") {
      throw new GalatGit("REF_SALAH");
    }

    const leluhur = await jalankanGit(
      k,
      ["merge-base", "--is-ancestor", p.basis, tip as string],
      g,
    );
    if (leluhur.kode === 1) throw new GalatGit("BASIS_BUKAN_LELUHUR");
    if (leluhur.kode !== 0) throw new GalatGit("GIT_GAGAL", leluhur.stderr);

    const rentang = [tip as string, `^${p.basis}`];
    const nCommit = Number(
      await gitOk(
        k,
        ["rev-list", "--count", `--max-count=${b.jumlahCommit + 1}`, ...rentang],
        "GIT_GAGAL",
        g,
      ),
    );
    if (nCommit === 0) throw new GalatGit("TANPA_COMMIT");
    if (nCommit > b.jumlahCommit) throw new GalatGit("COMMIT_TERLALU_BANYAK");

    const kena = await gitOk(
      k,
      ["rev-list", "--full-history", "--max-count=1", ...rentang, "--", ".github/workflows"],
      "GIT_GAGAL",
      g,
    );
    if (kena.trim()) throw new GalatGit("WORKFLOW_DILARANG"); // token tanpa izin Workflows (§2.3 butir 7)

    const daftar = await gitOk(
      k,
      ["rev-list", "--objects", "--no-object-names", ...rentang],
      "GIT_GAGAL",
      {
        ...g,
        batasKeluaranByte: (b.jumlahObjek + 1) * 41,
      },
    ).catch((e) => {
      throw e instanceof GalatGit && e.kode === "GIT_KELUARAN_TERLALU_BESAR"
        ? new GalatGit("OBJEK_TERLALU_BANYAK")
        : e;
    });
    const id = daftar.split("\n").filter(Boolean);
    if (id.length > b.jumlahObjek) throw new GalatGit("OBJEK_TERLALU_BANYAK");
    const ukuran = await gitOk(k, ["cat-file", "--batch-check=%(objectsize)"], "GIT_GAGAL", {
      ...g,
      stdin: `${id.join("\n")}\n`,
      batasKeluaranByte: id.length * 24 + 1024,
    });
    let total = 0;
    for (const u of ukuran.split("\n").filter(Boolean)) {
      if (!/^[0-9]+$/.test(u)) throw new GalatGit("FSCK_GAGAL", "objek hilang"); // "<sha> missing"
      if (Number(u) > b.objekByte) throw new GalatGit("OBJEK_TERLALU_BESAR");
      total += Number(u);
    }
    if (total > b.totalByte) throw new GalatGit("TOTAL_TERLALU_BESAR");

    const tujuan = `refs/karantina/${p.task}`;
    const promosi = ["-c", "transfer.fsckObjects=true", "fetch", "--quiet", "--no-tags"];
    await dalamKunciMirror(p.mirror, async () => {
      try {
        const sisa = ["--no-write-fetch-head", "--", repo, `+${ref}:${tujuan}`];
        await gitOk(k, [...promosi, ...sisa], "GIT_GAGAL", { gitDir: p.mirror });
      } catch (e) {
        bersihkanSisaPack(p.mirror); // mis. batas waktu membunuh fetch di tengah menulis pack
        throw e;
      }
    });
    return { ref: tujuan, tip: tip as string, jumlahCommit: nCommit, jumlahObjek: id.length };
  } finally {
    rmSync(kerja, { recursive: true, force: true });
  }
}
