import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { GalatGit, type KodeGalatGit, keGalatGit } from "./galat.js";

export interface KonfigGit {
  git: string;
  /** Jalur `prlimit`; null = tak ada. Tanpa `prlimit` semua git DITOLAK (`BATAS_MEMORI_TIDAK_ADA`), kecuali opt-out di bawah. */
  prlimit: string | null;
  /** Opt-out eksplisit (hanya tes/lingkungan tanpa util-linux): git berjalan TANPA `RLIMIT_AS`. */
  tanpaBatasMemoriHanyaTes?: boolean;
  /** PATH tetap proses git (bukan hasil mewarisi `process.env`). */
  path: string;
  batasWaktuMs: number;
  batasMemoriMb: number;
  batasKeluaranByte: number;
  /** `core.bigFileThreshold`: objek di atasnya di-stream git, tidak di-buffer di memori. */
  ambangObjekMb: number;
  /** Titik injeksi kredensial: helper git yang dicakup ke `https://github.com` saja. Bawaan: tak ada. */
  helperKredensial?: string;
  home?: string;
}

export function cariBiner(nama: string, path: string): string | null {
  if (nama.includes("/")) return nama;
  for (const d of path.split(delimiter)) {
    if (!d) continue;
    try {
      accessSync(join(d, nama), constants.X_OK);
      return join(d, nama);
    } catch {}
  }
  return null;
}

export function konfigGit(o: Partial<KonfigGit> = {}): KonfigGit {
  // Nilai `undefined` eksplisit dibuang: tidak boleh menimpa bawaan.
  const { git, prlimit, ...lain } = Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== undefined),
  ) as Partial<KonfigGit>;
  const path = lain.path ?? process.env.PATH ?? "/usr/bin:/bin";
  return {
    batasWaktuMs: 60_000,
    batasMemoriMb: 1024,
    batasKeluaranByte: 1 << 20,
    ambangObjekMb: 8,
    ...lain,
    path,
    git: cariBiner(git ?? "git", path) ?? "git",
    prlimit: prlimit === undefined ? cariBiner("prlimit", path) : prlimit,
  };
}

/** Fail-closed: memproses data tak tepercaya tanpa batas memori ditolak, kecuali opt-out bernama jelas. */
export function pastikanBatasMemori(k: KonfigGit): void {
  if (!k.prlimit && !k.tanpaBatasMemoriHanyaTes) throw new GalatGit("BATAS_MEMORI_TIDAK_ADA");
}

/** Env tetap (N3a). `process.env` tidak diwarisi: token apa pun di dalamnya tidak sampai ke git. */
export function envGit(k: KonfigGit): Record<string, string> {
  return {
    PATH: k.path,
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_LFS_SKIP_SMUDGE: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "file:https",
    GIT_NO_REPLACE_OBJECTS: "1",
    MALLOC_ARENA_MAX: "2", // tiap arena glibc mereservasi 64 MB ruang alamat; RLIMIT_AS menghitungnya
    ...(k.home ? { HOME: k.home } : {}),
  };
}

/** `-c` tetap: tanpa hook, helper kredensial dikosongkan, dan batas mmap pack sesuai batas memori (L8). */
export function opsiKonfigGit(k: KonfigGit): string[] {
  const mb = (x: number) => `${Math.max(1, Math.floor(x))}m`;
  const m = k.batasMemoriMb;
  const c = [
    "core.hooksPath=/dev/null",
    "credential.helper=",
    "protocol.ext.allow=never",
    "gc.auto=0",
    "pack.threads=1",
    "transfer.unpackLimit=1", // pack tetap pack: tidak meledak jadi objek longgar
    "fetch.unpackLimit=1",
    `core.bigFileThreshold=${k.ambangObjekMb}m`,
    `core.packedGitLimit=${mb(m / 4)}`,
    `core.packedGitWindowSize=${mb(Math.min(32, m / 32))}`,
    `pack.windowMemory=${mb(m / 16)}`,
    `core.deltaBaseCacheLimit=${mb(m / 16)}`,
  ];
  if (k.helperKredensial) c.push(`credential.https://github.com.helper=${k.helperKredensial}`);
  return c.flatMap((x) => ["-c", x]);
}

export interface OpsiJalan {
  gitDir?: string;
  cwd?: string;
  stdin?: string;
  batasKeluaranByte?: number;
  batasWaktuMs?: number;
  /** Lampaui batas keluaran → simpan hanya EKOR sebanyak ini (`terpotong`), bukan galat (log CI). */
  ekorByte?: number;
}

export interface HasilGit {
  kode: number;
  stdout: string;
  stderr: string;
  terpotong: boolean;
}

/** Tanpa shell, grup proses sendiri, batas waktu + batas keluaran (keduanya membunuh grup). */
export function jalankanProses(
  biner: string,
  av: readonly string[],
  env: Readonly<Record<string, string>>,
  k: Pick<KonfigGit, "batasWaktuMs" | "batasKeluaranByte">,
  o: OpsiJalan = {},
): Promise<HasilGit> {
  const batas = o.ekorByte ?? o.batasKeluaranByte ?? k.batasKeluaranByte;
  return new Promise((selesai, tolak) => {
    let anak: ChildProcessWithoutNullStreams;
    try {
      anak = spawn(biner, [...av], {
        cwd: o.cwd ?? "/",
        env: { ...env },
        shell: false,
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (e) {
      return tolak(keGalatGit(e)); // mis. NUL di argv: pesan aslinya memuat argv
    }
    const bunuh = () => {
      try {
        if (anak.pid !== undefined) process.kill(-anak.pid, "SIGKILL");
      } catch {}
    };
    let galat: GalatGit | undefined;
    const gagal = (g: GalatGit) => {
      galat ??= g;
      bunuh();
    };
    const timer = setTimeout(
      () => gagal(new GalatGit("GIT_BATAS_WAKTU")),
      o.batasWaktuMs ?? k.batasWaktuMs,
    );
    const out: Buffer[] = [];
    let n = 0; // total byte yang masuk
    let simpan = 0; // byte yang ditahan di `out`
    let err = "";
    anak.stdout.on("data", (b: Buffer) => {
      n += b.length;
      if (o.ekorByte === undefined && n > batas) {
        return gagal(new GalatGit("GIT_KELUARAN_TERLALU_BESAR"));
      }
      out.push(b);
      simpan += b.length;
      while (
        o.ekorByte !== undefined &&
        out.length > 1 &&
        simpan - (out[0]?.length ?? 0) >= batas
      ) {
        simpan -= out.shift()?.length ?? 0;
      }
    });
    anak.stderr.on("data", (b: Buffer) => {
      if (err.length < 8192) err += b.toString("utf8");
    });
    anak.stdin.on("error", () => {});
    anak.stdin.end(o.stdin ?? "");
    anak.once("error", (e) => {
      clearTimeout(timer);
      tolak(new GalatGit("GIT_GAGAL", `spawn: ${(e as NodeJS.ErrnoException).code}`));
    });
    anak.once("close", (kode) => {
      clearTimeout(timer);
      bunuh(); // sisa grup (mis. cucu upload-pack)
      if (galat) return tolak(galat);
      const semua = Buffer.concat(out);
      const potong = o.ekorByte !== undefined && n > batas;
      selesai({
        kode: kode ?? -1,
        stdout: (potong ? semua.subarray(-batas) : semua).toString("utf8"),
        stderr: err,
        terpotong: potong,
      });
    });
  });
}

export async function jalankanGit(
  k: KonfigGit,
  args: readonly string[],
  o: OpsiJalan = {},
): Promise<HasilGit> {
  pastikanBatasMemori(k);
  const argv = [...opsiKonfigGit(k), ...(o.gitDir ? [`--git-dir=${o.gitDir}`] : []), ...args];
  const [biner, ...av] = k.prlimit
    ? [k.prlimit, `--as=${k.batasMemoriMb * 1024 * 1024}`, "--", k.git, ...argv]
    : [k.git, ...argv];
  return jalankanProses(biner as string, av, envGit(k), k, o);
}

/** Seperti `jalankanGit`, tetapi keluar non-nol → `GalatGit(gagal)`. */
export async function gitOk(
  k: KonfigGit,
  args: readonly string[],
  gagal: KodeGalatGit,
  o: OpsiJalan = {},
): Promise<string> {
  const h = await jalankanGit(k, args, o);
  if (h.kode !== 0) throw new GalatGit(gagal, h.stderr);
  return h.stdout;
}
