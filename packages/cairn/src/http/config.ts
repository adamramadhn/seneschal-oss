import { type TokenPeran, validasiToken } from "./auth.js";
import { BODY_MAKS_KB_BAWAAN } from "./body.js";

export interface KonfigServer {
  dbPath: string;
  host: string;
  port: number;
  token: TokenPeran;
  /** CAIRN_DECIDE_WAJIB_VERSI=1: POST /decide tanpa `versi` ditolak 422. Bawaan mati. */
  wajibVersiKeputusan: boolean;
  /**
   * CAIRN_IDEMPOTENCY_HARI: umur maksimum entri Idempotency-Key (hari, boleh pecahan). Dibersihkan
   * saat start lalu tiap 6 jam. Bawaan 30; 0 = tidak pernah dibersihkan; maks 3650.
   */
  idempotencyHari: number;
  /**
   * CAIRN_BODY_MAKS_KB: batas ukuran body POST (KiB, bilangan bulat 1..1024). Bawaan 64.
   * Lebih dari itu → 413 `TERLALU_BESAR` sebelum body diparse.
   */
  bodyMaksKb: number;
}

/** Batas atas CAIRN_BODY_MAKS_KB (1 MiB). */
const MAKS_BODY_KB = 1024;

/** Bilangan bulat desimal biasa 1..MAKS_BODY_KB; selain itu (`0`, `64.5`, `1e2`, `0x40`) server menolak start. */
function bacaBodyMaksKb(nilai: string | undefined): number {
  if (nilai === undefined || nilai.trim() === "") return BODY_MAKS_KB_BAWAAN;
  const t = nilai.trim();
  const n = /^\d{1,4}$/.test(t) ? Number(t) : Number.NaN;
  if (!(n >= 1 && n <= MAKS_BODY_KB)) {
    throw new Error(`CAIRN_BODY_MAKS_KB harus bilangan bulat 1..${MAKS_BODY_KB} (KiB)`);
  }
  return n;
}

/** Batas atas CAIRN_IDEMPOTENCY_HARI (≈ 10 tahun). */
const MAKS_HARI = 3650;

/**
 * Desimal biasa saja (`30`, `0.5`); notasi lain yang diterima `Number()` (`1e9`, `0x1e`, `Infinity`)
 * ditolak agar salah ketik tidak diam-diam berubah makna. Di luar 0..MAKS_HARI → server menolak start.
 */
function bacaHari(nilai: string | undefined): number {
  if (nilai === undefined || nilai.trim() === "") return 30;
  const t = nilai.trim();
  const n = /^\d{1,4}(?:\.\d{1,6})?$/.test(t) ? Number(t) : Number.NaN;
  if (!(n >= 0 && n <= MAKS_HARI)) {
    throw new Error(
      `CAIRN_IDEMPOTENCY_HARI harus angka desimal 0..${MAKS_HARI} (hari; 0 = tidak dibersihkan)`,
    );
  }
  return n;
}

/** Konfigurasi server dari environment. Default bind: 127.0.0.1 (loopback saja). */
export function bacaKonfig(env: Record<string, string | undefined>): KonfigServer {
  return {
    dbPath: env.CAIRN_DB ?? "./cairn.db",
    host: env.CAIRN_HOST ?? "127.0.0.1",
    port: Number(env.CAIRN_PORT ?? 7420),
    wajibVersiKeputusan: env.CAIRN_DECIDE_WAJIB_VERSI === "1",
    idempotencyHari: bacaHari(env.CAIRN_IDEMPOTENCY_HARI),
    bodyMaksKb: bacaBodyMaksKb(env.CAIRN_BODY_MAKS_KB),
    token: validasiToken({
      owner: env.CAIRN_TOKEN_OWNER,
      system: env.CAIRN_TOKEN_SYSTEM,
      agent: env.CAIRN_TOKEN_AGENT,
      readonly: env.CAIRN_TOKEN_READONLY || undefined,
    }),
  };
}
