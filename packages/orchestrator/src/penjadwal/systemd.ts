import { execFile } from "node:child_process";
import { RE_UUID } from "../argumen.js";
import { GalatPenjadwal } from "./galat.js";
import { type PenghentiSesi, SLOT, type Slot, type SumberUnit } from "./slot.js";

/** Hasil satu pemanggilan `systemctl` (tanpa shell). `kode` null = sinyal/batas waktu/spawn gagal. */
export interface HasilSystemctl {
  kode: number | null;
  stdout: string;
}
export type PelaksanaSystemctl = (argv: readonly string[]) => Promise<HasilSystemctl>;

/**
 * Batas klien `systemctl` untuk verb yang menunggu job unit (`start`/`stop`), diselaraskan dengan unit luar
 * (deploy `10-luar.conf`): `TimeoutStartSec=300` (helper pra: salin bundle + clone rev/plan) + `TimeoutStopSec=180`
 * (helper pasca di `ExecStopPost`) + margin 60 dtk = 540 dtk. Keduanya dijumlah karena job `start` baru selesai
 * saat unit `inactive`/`failed`: pra yang gagal atau habis waktu masih menjalankan pasca sebelum `start` kembali.
 * Klien yang dibunuh lebih dulu (kode null) tak berarti job batal: unit bisa tetap hidup tanpa pengawas, dan pra
 * sah yang lambat menjadi `SYSTEMCTL_GAGAL` palsu. Kueri (`is-active`/`list-units`) tetap memakai bawaan 30 dtk.
 * Plafon antrean kendali PWA (`plafonKendaliMs`) wajib di atas nilai ini. Dijaga `test/deploy-unit.test.ts`.
 */
export const BATAS_SYSTEMCTL_JOB_MS = 540_000;

/** `systemctl` lewat `execFile` (argv, tanpa shell), env tetap, batas waktu dan keluaran. */
export function pelaksanaSystemctl(
  biner = "/usr/bin/systemctl",
  batasMs = 30_000,
): PelaksanaSystemctl {
  return (argv) =>
    new Promise((selesai) => {
      execFile(
        biner,
        [...argv],
        {
          env: { LANG: "C", SYSTEMD_COLORS: "0", SYSTEMD_PAGER: "", SYSTEMD_URLIFY: "0" },
          timeout: batasMs,
          maxBuffer: 1024 * 1024,
          killSignal: "SIGKILL",
        },
        (galat, stdout) => {
          const kode = galat === null ? 0 : typeof galat.code === "number" ? galat.code : null;
          selesai({ kode, stdout: typeof stdout === "string" ? stdout : "" });
        },
      );
    });
}

/** Nama unit sesi yang lolos polkit R1 dan helper MS1a (`%i` = UUID huruf kecil). */
export function namaUnitSesi(slot: Slot, id: string): string {
  if (!(SLOT as readonly unknown[]).includes(slot) || typeof id !== "string" || !RE_UUID.test(id)) {
    throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "slot atau id sesi tidak valid");
  }
  return `seneschal-sesi-${slot}@${id}.service`;
}

/**
 * P2/§6.2: unit sesi yang hidup menurut systemd. `activating`/`deactivating` ikut dihitung (U2): unit yang
 * sedang dihentikan/dihapus pohonnya masih memegang slot. Baris dikembalikan apa adanya (kolom pertama);
 * validasi nama + anomali = `rekonstruksiSlot`. systemctl gagal → `UNIT_TAK_TERBACA` (fail-closed).
 */
export class SumberUnitSystemd implements SumberUnit {
  constructor(private readonly jalankan: PelaksanaSystemctl = pelaksanaSystemctl()) {}

  async daftarUnitAktif(): Promise<readonly string[]> {
    const r = await this.jalankan([
      "list-units",
      "--type=service",
      "--state=active,activating,deactivating,reloading",
      "--plain",
      "--no-legend",
      "--no-pager",
      "--full",
      "seneschal-sesi-*@*",
    ]);
    if (r.kode !== 0) throw new GalatPenjadwal("UNIT_TAK_TERBACA", "systemctl list-units gagal");
    return r.stdout
      .split("\n")
      .map((b) => b.replace(/^\s*●?\s*/, "").split(/\s+/)[0] ?? "")
      .filter((n) => n !== "");
  }
}

/**
 * P5: henti sesi = `systemctl stop` unit. cgroup membunuh semua proses unit (termasuk `setsid`/double
 * fork) tanpa pid yang bisa dipakai ulang; SIGTERM lalu SIGKILL setelah `TimeoutStopSec` unit luar (180 dtk,
 * mencakup stop kotak 60 dtk + helper pasca; deploy `10-luar.conf`).
 * `paksa` tidak punya jalur lebih keras: polkit R1 hanya mengizinkan verb `start`/`stop` (`kill` ditolak),
 * jadi henti paksa = stop yang sama. Gagal (polkit/systemd) → `SYSTEMCTL_GAGAL` dilempar ke pemanggil.
 */
export class PenghentiSesiSystemd implements PenghentiSesi {
  constructor(
    private readonly jalankan: PelaksanaSystemctl = pelaksanaSystemctl(
      undefined,
      BATAS_SYSTEMCTL_JOB_MS,
    ),
  ) {}

  async hentikan(slot: Slot, id: string, _paksa: boolean): Promise<void> {
    const unit = namaUnitSesi(slot, id);
    const r = await this.jalankan(["--no-ask-password", "stop", "--", unit]);
    if (r.kode !== 0) throw new GalatPenjadwal("SYSTEMCTL_GAGAL", "systemctl stop gagal");
  }
}

/** Mulai satu giliran (`systemctl start`); unit `Type=exec`, jadi kembali setelah exec wrapper. */
export async function mulaiUnitSesi(
  slot: Slot,
  id: string,
  jalankan: PelaksanaSystemctl = pelaksanaSystemctl(undefined, BATAS_SYSTEMCTL_JOB_MS),
): Promise<void> {
  const unit = namaUnitSesi(slot, id);
  const r = await jalankan(["--no-ask-password", "start", "--", unit]);
  if (r.kode !== 0) throw new GalatPenjadwal("SYSTEMCTL_GAGAL", "systemctl start gagal");
}
