import { spawn } from "node:child_process";
import { fstatSync } from "node:fs";
import type { BerkasKeluaran } from "./berkas.js";
import { GalatRunner } from "./galat.js";

export interface SpesifikasiProses {
  biner: string;
  argumen: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
  /** Prompt; dikirim lewat stdin, bukan argv. */
  stdin: string;
  /** Dibuat daemon lebih dulu. Peluncur lokal memakai `fd`; MS1a (systemd) memakai `path`. */
  stdout: BerkasKeluaran;
  stderr: BerkasKeluaran;
  batasWaktuMs: number;
  tenggangMs: number;
  /** Abort → hentikan grup proses (SIGTERM → tenggang → SIGKILL). */
  sinyal?: AbortSignal;
  /** Abort → SIGKILL grup proses seketika dan sinkron (sinyal kedua dari pengguna). */
  sinyalPaksa?: AbortSignal;
}

export const MAKS_BATAS_WAKTU_DETIK = 86_400;
export const MAKS_TENGGANG_MS = 300_000;

/** Validasi batas yang sama untuk runner dan peluncur (setTimeout > 2^31-1 ms meluap jadi 1 ms). */
export function validasiBatas(batasWaktuMs: number, tenggangMs: number): void {
  if (!(batasWaktuMs > 0 && batasWaktuMs <= MAKS_BATAS_WAKTU_DETIK * 1000)) {
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "batas waktu di luar (0, 86400] detik");
  }
  if (!(tenggangMs >= 0 && tenggangMs <= MAKS_TENGGANG_MS)) {
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "tenggang di luar [0, 300000] ms");
  }
}

/**
 * Ukuran berkas stream diukur saat pemimpin keluar, SEBELUM sisa grup dibereskan: pembaca hanya boleh
 * membaca sampai offset itu. `penulisTersisa` = berkas bertambah setelahnya (ada yang masih menulis),
 * termasuk penulis di luar grup yang diamati sebentar (heuristik; penjamin sebenarnya cgroup MS1a).
 */
interface SaatKeluar {
  ukuranStreamSaatKeluar?: number;
  penulisTersisa?: boolean;
}

export type HasilProses =
  | ({ jenis: "keluar"; kode: number | null; sinyal: string | null } & SaatKeluar)
  | ({ jenis: "batas_waktu" } & SaatKeluar)
  | ({ jenis: "dibatalkan" } & SaatKeluar)
  | { jenis: "spawn_gagal"; alasan: string };

/** Antarmuka peluncur: sekarang `child_process`; MS1a menggantinya dengan unit systemd. */
export interface Peluncur {
  jalankan(s: SpesifikasiProses): Promise<HasilProses>;
}

const ENV_DIIZINKAN = ["PATH", "HOME", "LANG"] as const;

/** Env proses = allowlist eksplisit; `process.env` TIDAK diwarisi (bisa berisi token). */
export function bangunEnv(
  sumber: Readonly<Record<string, string | undefined>>,
  claudeConfigDir?: string,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of ENV_DIIZINKAN) {
    const v = sumber[k];
    if (v !== undefined) env[k] = v;
  }
  if (claudeConfigDir) env.CLAUDE_CONFIG_DIR = claudeConfigDir;
  return env;
}

const tidur = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Masih ada anggota di grup proses `pgid`? (ESRCH = kosong.) */
function grupAda(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Pemimpin sudah keluar → sisa grup (yatim) tak punya pekerjaan sah: SIGKILL langsung, tanpa tenggang
 * (tenggang justru memberi cucu waktu menulis ke stream). Selesai setelah grup kosong atau 1 dtk.
 */
async function bersihkanGrup(pgid: number): Promise<void> {
  if (!grupAda(pgid)) return;
  kirim(pgid, "SIGKILL");
  for (const akhir = Date.now() + 1000; grupAda(pgid) && Date.now() < akhir; ) await tidur(20);
}

/** Lama mengamati stream setelah grup dibersihkan; penulis di luar grup (`setsid`) tak terjangkau SIGKILL grup. */
export const JENDELA_PENGAMATAN_MS = 150;

/** Tunggu sampai berkas bertambah (→ ada penulis) atau jendela habis; kembalikan ukuran terakhir. */
async function amatiPertumbuhan(
  fd: number,
  ukuran: number | undefined,
): Promise<number | undefined> {
  let akhir = ukuranBerkas(fd);
  for (const batas = Date.now() + JENDELA_PENGAMATAN_MS; Date.now() < batas; await tidur(10)) {
    if (ukuran === undefined || akhir === undefined || akhir > ukuran) break;
    akhir = ukuranBerkas(fd);
  }
  return akhir;
}

const ukuranBerkas = (fd: number): number | undefined => {
  try {
    return fstatSync(fd).size;
  } catch {
    return undefined;
  }
};

function kirim(pgid: number, sinyal: NodeJS.Signals): void {
  try {
    process.kill(-pgid, sinyal);
  } catch {}
}

export class PeluncurLokal implements Peluncur {
  jalankan(s: SpesifikasiProses): Promise<HasilProses> {
    return new Promise((selesai) => {
      validasiBatas(s.batasWaktuMs, s.tenggangMs);
      if (s.sinyal?.aborted) return selesai({ jenis: "dibatalkan" });
      let anak: ReturnType<typeof spawn>;
      try {
        anak = spawn(s.biner, [...s.argumen], {
          cwd: s.cwd,
          env: { ...s.env },
          shell: false,
          detached: true, // grup proses sendiri → bisa dibunuh sekaligus bersama cucunya
          stdio: ["pipe", s.stdout.fd, s.stderr.fd],
        });
      } catch (e) {
        return selesai({
          jenis: "spawn_gagal",
          alasan: (e as NodeJS.ErrnoException).code ?? "SPAWN",
        });
      }
      const pid = anak.pid;
      let sebab: "batas_waktu" | "dibatalkan" | undefined;
      let t2: NodeJS.Timeout | undefined;
      const hentikan = (b: "batas_waktu" | "dibatalkan") => {
        if (sebab || pid === undefined) return;
        sebab = b;
        kirim(pid, "SIGTERM");
        t2 = setTimeout(() => kirim(pid, "SIGKILL"), s.tenggangMs);
      };
      const t1 = setTimeout(() => hentikan("batas_waktu"), s.batasWaktuMs);
      const batal = () => hentikan("dibatalkan");
      const paksa = () => {
        if (pid !== undefined) kirim(pid, "SIGKILL");
      };
      s.sinyal?.addEventListener("abort", batal, { once: true });
      s.sinyalPaksa?.addEventListener("abort", paksa, { once: true });
      if (s.sinyalPaksa?.aborted) paksa();
      anak.once("error", (e) => {
        if (pid !== undefined) return; // galat setelah spawn berhasil: ditangani 'close'
        clearTimeout(t1);
        s.sinyal?.removeEventListener("abort", batal);
        s.sinyalPaksa?.removeEventListener("abort", paksa);
        selesai({ jenis: "spawn_gagal", alasan: (e as NodeJS.ErrnoException).code ?? "SPAWN" });
      });
      anak.stdin?.on("error", () => {}); // EPIPE bila anak keluar sebelum membaca stdin
      anak.stdin?.end(s.stdin);
      anak.once("close", async (kode, sinyal) => {
        clearTimeout(t1);
        clearTimeout(t2);
        s.sinyal?.removeEventListener("abort", batal);
        const ukuran = ukuranBerkas(s.stdout.fd); // sebelum pembersihan
        if (pid !== undefined) await bersihkanGrup(pid);
        s.sinyalPaksa?.removeEventListener("abort", paksa);
        const akhir = await amatiPertumbuhan(s.stdout.fd, ukuran);
        const saatKeluar: SaatKeluar = {
          ukuranStreamSaatKeluar: ukuran,
          // fail-closed: ukuran tak terbaca dianggap ada penulis tersisa
          penulisTersisa: ukuran === undefined || akhir === undefined || akhir > ukuran,
        };
        selesai(
          sebab
            ? { jenis: sebab, ...saatKeluar }
            : { jenis: "keluar", kode, sinyal, ...saatKeluar },
        );
      });
    });
  }
}
