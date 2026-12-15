import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";

/**
 * Bacaan kuota mingguan (7 hari) untuk daemon. Sumber TEPERCAYA satu-satunya: berkas yang ditulis proxy egress
 * dari header jawaban hulu (`anthropic-ratelimit-unified-7d-*`, `deploy/lib/egress.mjs`), bukan stdout sesi
 * (`rate_limit_event` tak dipakai untuk keputusan pelonggaran) dan bukan `GET /api/oauth/usage` (403 untuk
 * setup-token). Modul ini hanya MEMBACA dan memvalidasi berkas; aturan jeda/ambang ada di `daemon/gerbang-kuota.ts`.
 */
export const BERKAS_KUOTA_BAWAAN = "/run/seneschal/kuota/7d.json";
/** Ambang awal (persen) saat belum ada nilai tersimpan di DB daemon. */
export const AMBANG_KUOTA_AWAL = 60;
/** Plafon bawaan (persen) bila `SENESCHAL_AMBANG_MINGGUAN_MAKS` tak diset. */
export const PLAFON_KUOTA_BAWAAN = 80;
export const MAKS_BYTE_KUOTA = 4096;
/** Masa cache/selang baca ulang berkas bacaan (pemantau plafon membaca ≈ tiap ini); BUKAN syarat memulai sesi. */
export const UMUR_SEGAR_MS = 60_000;
/** Bacaan ≤ ini = segar untuk MEMULAI sesi baru (dan melepas jeda lewat saklar); sama dengan `UMUR_MAKS_MS`. */
export const UMUR_MULAI_MS = 5 * 60_000;
/** Bacaan terakhir yang baik lebih tua dari ini = tak terbaca. */
export const UMUR_MAKS_MS = 5 * 60_000;
/** Percobaan beruntun yang gagal memperoleh bacaan segar sebelum dianggap tak terbaca. */
export const GAGAL_BERUNTUN_MAKS = 3;
/** `dibaca` lebih dari ini di masa depan (jam egress ≠ jam daemon) = berkas tak dipercaya. */
export const MASA_DEPAN_MAKS_MS = 60_000;
export const UTILISASI_KUOTA_MAKS = 1.5;
/** `resetsAt` wajib dalam [dibaca − 1 hari, dibaca + 8 hari] (jendela 7 hari; selain itu bacaan tak sah). */
export const RESET_LEWAT_MAKS_S = 86_400;
export const RESET_DEPAN_MAKS_S = 8 * 86_400;

export interface BacaanKuota {
  /** Pecahan 0..1.5 (bukan persen). */
  utilisasi: number;
  /** Epoch DETIK akhir jendela 7 hari. */
  resetsAt: number;
  status: string | null;
  /** Epoch MS pada jam egress saat header jawaban tiba. */
  dibaca: number;
}

/**
 * `bentuk` = isi berkas tak sah (JSON/bentuk/versi/angka/waktu): langsung tak terbaca. `akses` = berkas tak ada
 * / bukan berkas biasa / pemilik, grup, mode, atau ukuran salah: dihitung sebagai percobaan gagal.
 */
export class GalatKuota extends Error {
  constructor(
    readonly jenis: "bentuk" | "akses",
    pesan: string,
  ) {
    super(pesan);
    this.name = "GalatKuota";
  }
}

export interface OpsiBacaKuota {
  /** uid `seneschal-egress` (satu-satunya penulis yang dipercaya). */
  uidEgress: number;
  /** gid grup daemon (`seneschal`); berkas wajib bergrup ini. */
  gidDaemon: number;
  sekarangMs: number;
}

const KUNCI = ["dibaca", "resetsAt", "status", "utilisasi", "versi"];
const RE_STATUS = /^[a-z][a-z_]{0,31}$/;

/** Validasi isi (sudah di-parse): bentuk persis `{versi:1, utilisasi, resetsAt, status, dibaca}`. */
export function validasiIsiKuota(x: unknown, sekarangMs: number): BacaanKuota {
  const tolak = (p: string) => new GalatKuota("bentuk", p);
  if (typeof x !== "object" || x === null || Array.isArray(x)) throw tolak("bukan objek");
  const o = x as Record<string, unknown>;
  if (Object.keys(o).sort().join(",") !== KUNCI.join(",")) throw tolak("kunci tak sesuai");
  if (o.versi !== 1) throw tolak("versi tak dikenal");
  const { utilisasi, resetsAt, status, dibaca } = o;
  if (
    typeof utilisasi !== "number" ||
    !Number.isFinite(utilisasi) ||
    utilisasi < 0 ||
    utilisasi > UTILISASI_KUOTA_MAKS
  )
    throw tolak("utilisasi di luar rentang");
  if (status !== null && !(typeof status === "string" && RE_STATUS.test(status)))
    throw tolak("status tak sah");
  if (typeof dibaca !== "number" || !Number.isSafeInteger(dibaca) || dibaca <= 0)
    throw tolak("dibaca tak sah");
  if (dibaca > sekarangMs + MASA_DEPAN_MAKS_MS) throw tolak("dibaca di masa depan");
  if (
    typeof resetsAt !== "number" ||
    !Number.isSafeInteger(resetsAt) ||
    resetsAt < dibaca / 1000 - RESET_LEWAT_MAKS_S ||
    resetsAt > dibaca / 1000 + RESET_DEPAN_MAKS_S
  )
    throw tolak("resetsAt di luar rentang terhadap dibaca");
  return { utilisasi, resetsAt, status, dibaca };
}

/**
 * Baca berkas bacaan kuota: `O_NOFOLLOW`, `fstat` pada fd yang sama, wajib berkas biasa milik `uidEgress`,
 * bergrup `gidDaemon`, mode persis 0640, ≤ 4 KiB; lalu isi divalidasi (`validasiIsiKuota`). Penolakan apa pun =
 * `GalatKuota` (bacaan gagal). Sinkron dan murah (≤ 1× per `UMUR_SEGAR_MS` oleh pemanggil).
 */
export function bacaBerkasKuota(path: string, o: OpsiBacaKuota): BacaanKuota {
  const tolak = (p: string) => new GalatKuota("akses", p);
  let fd = -1;
  try {
    try {
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch {
      throw tolak("tak terbuka");
    }
    const st = fstatSync(fd);
    if (!st.isFile()) throw tolak("bukan berkas biasa");
    if (st.uid !== o.uidEgress) throw tolak("pemilik salah");
    if (st.gid !== o.gidDaemon) throw tolak("grup salah");
    if ((st.mode & 0o7777) !== 0o640) throw tolak("mode salah");
    if (st.size > MAKS_BYTE_KUOTA) throw tolak("terlalu besar");
    const buf = Buffer.alloc(st.size);
    let n = 0;
    while (n < buf.length) {
      const r = readSync(fd, buf, n, buf.length - n, n);
      if (r === 0) break;
      n += r;
    }
    if (n !== buf.length) throw tolak("terbaca sebagian");
    let isi: unknown;
    try {
      isi = JSON.parse(buf.toString("utf8"));
    } catch {
      throw new GalatKuota("bentuk", "bukan JSON");
    }
    return validasiIsiKuota(isi, o.sekarangMs);
  } finally {
    if (fd >= 0) closeSync(fd);
  }
}

/** Utilisasi dalam persen satu desimal (0.713 → 71.3). */
export const persenKuota = (utilisasi: number): number => Math.round(utilisasi * 1000) / 10;
