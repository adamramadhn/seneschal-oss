import { spawn } from "node:child_process";
import { GalatRunner } from "./galat.js";
import { periksaPath } from "./pembatas.js";

/**
 * Env git tetap daemon (N3a, §2.3): tanpa mewarisi `process.env`, tanpa config sistem/pengguna, tanpa
 * LFS smudge, tanpa prompt. (Util kecil milik modul ini; M1c punya util git sendiri, penyatuan = tindak lanjut.)
 */
export const ENV_GIT: Readonly<Record<string, string>> = {
  PATH: "/usr/local/bin:/usr/bin:/bin",
  LC_ALL: "C",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_LFS_SKIP_SMUDGE: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_NO_LAZY_FETCH: "1",
  GIT_OPTIONAL_LOCKS: "0",
};

export const BATAS_BRIEF_BAWAAN = { maksByte: 256 * 1024, batasWaktuMs: 10_000 } as const;
const MAKS_BYTE_TERTINGGI = 8 * 1024 * 1024;
const MAKS_LS_TREE = 64 * 1024;

export interface OpsiBrief {
  /** Repo git bare milik daemon (mirror), path absolut direktori sungguhan. */
  mirror: string;
  /** Ref lengkap (`refs/heads/main`) atau SHA hex 40/64; singkatan ditolak (tak ambigu, tak berawalan `-`). */
  ref: string;
  /** Path berkas relatif di dalam tree (mis. `README.md`, `docs/AGENTS.md`). */
  berkas: string;
  maksByte?: number;
  batasWaktuMs?: number;
  /** Biner git (bawaan `git` di PATH tetap). */
  git?: string;
}

const RE_REF = /^(refs\/[A-Za-z0-9._/-]{1,200}|[0-9a-f]{40}|[0-9a-f]{64})$/;
const RE_SEGMEN = /^[A-Za-z0-9._@+][A-Za-z0-9._@+-]{0,99}$/;
const tidakValid = (pesan: string) => new GalatRunner("ARGUMEN_TIDAK_VALID", pesan);
const gitGagal = () => new GalatRunner("BRIEF_GIT_GAGAL", "git gagal membaca mirror");

/** git tanpa shell, argv array, env tetap, batas waktu dan batas stdout; stderr git tidak diteruskan. */
function jalankanGit(o: Required<OpsiBrief>, args: string[], maksStdout: number): Promise<Buffer> {
  return new Promise((selesai, tolak) => {
    const anak = spawn(o.git, ["--git-dir", o.mirror, "-c", "core.hooksPath=/dev/null", ...args], {
      cwd: "/",
      env: { ...ENV_GIT },
      shell: false,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const potongan: Buffer[] = [];
    let total = 0;
    let gagal = false;
    const akhiri = (e?: GalatRunner) => {
      clearTimeout(timer);
      if (e) tolak(e);
    };
    const timer = setTimeout(() => {
      gagal = true;
      anak.kill("SIGKILL");
    }, o.batasWaktuMs);
    anak.stdout.on("data", (c: Buffer) => {
      total += c.length;
      if (total > maksStdout) {
        gagal = true;
        anak.kill("SIGKILL");
      } else potongan.push(c);
    });
    anak.once("error", () => akhiri(gitGagal()));
    anak.once("close", (kode) => {
      if (gagal || kode !== 0) return akhiri(gitGagal());
      akhiri();
      selesai(Buffer.concat(potongan));
    });
  });
}

const MODE_BLOB = new Set(["100644", "100755"]);

/**
 * Baca satu berkas dari `ref` di mirror sebagai BLOB (N3a, N3e): `ls-tree` + `cat-file`, tanpa checkout,
 * filter, atau hook. Setiap komponen path harus berupa tree, dan berkas akhirnya blob biasa; symlink
 * (`120000`) dan gitlink (`160000`) di posisi mana pun ditolak. Kembalian = teks tak tepercaya.
 */
export async function bacaBriefDariMirror(opsi: OpsiBrief): Promise<string> {
  const o: Required<OpsiBrief> = {
    maksByte: BATAS_BRIEF_BAWAAN.maksByte,
    batasWaktuMs: BATAS_BRIEF_BAWAAN.batasWaktuMs,
    git: "git",
    ...opsi,
  };
  if (!Number.isInteger(o.maksByte) || o.maksByte <= 0 || o.maksByte > MAKS_BYTE_TERTINGGI) {
    throw tidakValid("maksByte brief di luar (0, 8 MiB]");
  }
  if (!(o.batasWaktuMs > 0 && o.batasWaktuMs <= 600_000)) throw tidakValid("batas waktu git salah");
  if (typeof o.ref !== "string" || !RE_REF.test(o.ref) || /\.\.|\/\/|\/$|\.lock$/.test(o.ref)) {
    throw tidakValid("ref harus ref lengkap atau SHA hex");
  }
  const segmen = typeof o.berkas === "string" ? o.berkas.split("/") : [];
  if (
    segmen.length === 0 ||
    o.berkas.length > 400 ||
    segmen.some((s) => s === "." || s === ".." || !RE_SEGMEN.test(s))
  ) {
    throw tidakValid("path berkas harus relatif, tanpa `.`/`..`");
  }
  periksaPath("mirror", o.mirror, "dir"); // absolut, kanonik (tanpa symlink di komponen mana pun)

  // Satu ls-tree untuk semua awalan path. Git hanya mencantumkan entri terdalam yang cocok (tree antara
  // yang bisa ditelusuri tidak dicantumkan), dan berhenti di symlink/gitlink: entri itu yang tercantum.
  const awalan = segmen.map((_, i) => segmen.slice(0, i + 1).join("/"));
  const keluar = await jalankanGit(o, ["ls-tree", "-z", o.ref, "--", ...awalan], MAKS_LS_TREE);
  const entri = new Map<string, { mode: string; tipe: string; oid: string }>();
  for (const baris of keluar.toString("utf8").split("\0")) {
    const m = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t(.+)$/s.exec(baris);
    if (m)
      entri.set(m[4] as string, {
        mode: m[1] as string,
        tipe: m[2] as string,
        oid: m[3] as string,
      });
  }
  for (const [i, nama] of awalan.entries()) {
    const e = entri.get(nama);
    if (!e) continue;
    if (e.mode === "120000") throw new GalatRunner("BRIEF_SYMLINK", "brief melewati symlink");
    if (e.mode === "160000") throw new GalatRunner("BRIEF_GITLINK", "brief melewati gitlink");
    if (i < awalan.length - 1 ? e.mode !== "040000" : !MODE_BLOB.has(e.mode) || e.tipe !== "blob") {
      throw new GalatRunner("BRIEF_BUKAN_BLOB", "brief bukan berkas biasa");
    }
  }
  const akhir = entri.get(o.berkas);
  if (!akhir) throw new GalatRunner("BRIEF_TIDAK_ADA", "berkas brief tidak ada di ref");
  const { oid } = akhir;
  const ukuran = Number((await jalankanGit(o, ["cat-file", "-s", oid], 32)).toString().trim());
  if (!Number.isSafeInteger(ukuran) || ukuran < 0) throw gitGagal();
  if (ukuran > o.maksByte) throw new GalatRunner("BRIEF_TERLALU_BESAR", "brief melebihi batas");
  const isi = await jalankanGit(o, ["cat-file", "blob", oid], o.maksByte);
  return new TextDecoder("utf-8").decode(isi);
}
