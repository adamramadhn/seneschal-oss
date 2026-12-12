import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { bukaBerkasBaru, tutupBerkas } from "../berkas.js";
import type { Peluncur } from "../peluncur.js";
import { PROMPT_PROBE } from "../penjadwal/peluncur-systemd.js";

/** Batas waktu satu probe (1 giliran haiku, `--max-turns 1`): jauh di atas lazimnya (detik). */
export const BATAS_WAKTU_PROBE_MS = 120_000;
export const TENGGANG_PROBE_MS = 10_000;

/**
 * Pelaksana probe kuota (`OpsiGerbangKuota.probe`): satu giliran dengan prompt TETAP lewat peluncur probe
 * (`buatPeluncurSystemd({slot: "plan", probe: true})`: unit `seneschal-sesi-plan@` yang sudah ada, parameter
 * berjenis `probe`; prompt/model/flag ditegakkan wrapper root). Keluaran sesi hanya disalin ke berkas sementara
 * di direktori log milik daemon lalu dibuang: TAK dipakai untuk keputusan apa pun; satu-satunya efek yang dipakai
 * adalah header kuota yang ditulis egress. Tak pernah melempar ke pemanggil kecuali galat berkas log.
 */
export function pelaksanaProbe(o: {
  peluncur: Peluncur;
  dirLog: string;
  cwd: string;
  idSesi: () => string;
  catat?: (k: Record<string, unknown>) => void;
}): () => Promise<void> {
  return async () => {
    const sesi = o.idSesi();
    const keluaran = bukaBerkasBaru(o.dirLog, `probe-${sesi}.stream.jsonl`);
    try {
      const h = await o.peluncur.jalankan({
        biner: "claude", // diabaikan peluncur systemd (wrapper root memakai biner terpasang)
        argumen: ["--session-id", sesi],
        cwd: o.cwd,
        env: {},
        stdin: PROMPT_PROBE,
        stdout: keluaran,
        stderr: keluaran,
        batasWaktuMs: BATAS_WAKTU_PROBE_MS,
        tenggangMs: TENGGANG_PROBE_MS,
      });
      // Hanya jenis hasil (tanpa isi) ke journal.
      try {
        o.catat?.({
          kejadian: "kuota_probe_selesai",
          jenis: h.jenis,
          ...(h.jenis === "spawn_gagal" ? { alasan: h.alasan } : {}),
        });
      } catch {}
    } finally {
      tutupBerkas(keluaran);
      try {
        unlinkSync(join(o.dirLog, `probe-${sesi}.stream.jsonl`));
      } catch {}
    }
  };
}
