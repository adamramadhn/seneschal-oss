import type { Db } from "../db/connection.js";
import { CairnError } from "../domain/errors.js";
import type { Konteks } from "../domain/peran.js";

/** Panjang id maksimum yang digemakan dalam pesan galat (id ledger: `PRJ-1`, `APR-12`, …). */
const MAKS_ID = 64;

export interface OpsiLedger {
  /** Jam yang bisa disuntikkan untuk uji. */
  now?: () => Date;
  /**
   * Bila true, POST /decide wajib membawa `versi` (perlindungan tampilan basi).
   * Bawaan false agar klien lama tetap berjalan; nyalakan setelah semua klien mengirim versi.
   */
  wajibVersiKeputusan?: boolean;
}

/** Utilitas bersama: transaksi, nomor ID berurutan, dan penulisan event. */
export class Core {
  readonly now: () => Date;
  readonly wajibVersiKeputusan: boolean;

  constructor(
    readonly db: Db,
    opsi: OpsiLedger = {},
  ) {
    this.now = opsi.now ?? (() => new Date());
    this.wajibVersiKeputusan = opsi.wajibVersiKeputusan ?? false;
  }

  waktu(): string {
    return this.now().toISOString();
  }

  /** Menjalankan fn dalam transaksi IMMEDIATE (atau savepoint bila bersarang). */
  tx<T>(fn: () => T): T {
    if (this.db.inTransaction) return this.db.transaction(fn)();
    return this.db.transaction(fn).immediate();
  }

  /** ID mudah dibaca, mis. PRJ-1, T-12, PND-7, APR-3. Hanya dipanggil di dalam transaksi. */
  nextId(prefix: string): string {
    const row = this.db
      .prepare(
        "INSERT INTO seq (prefix, n) VALUES (?, 1) ON CONFLICT(prefix) DO UPDATE SET n = n + 1 RETURNING n",
      )
      .get(prefix) as { n: number };
    return `${prefix}-${row.n}`;
  }

  nextNumber(prefix: string): number {
    return Number(this.nextId(prefix).split("-").at(-1));
  }

  event(ctx: Konteks, aksi: string, rujukan: string, data: Record<string, unknown> = {}): void {
    this.db
      .prepare(
        "INSERT INTO event (waktu, pelaku, peran, aksi, rujukan, data) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(this.waktu(), ctx.pelaku, ctx.peran, aksi, rujukan, JSON.stringify(data));
  }

  /**
   * Menghapus entri idempotency yang lebih tua dari `umurMs` (berdasarkan kolom `dibuat`, ISO UTC
   * sehingga perbandingan string = perbandingan waktu). Dihapus per batch kecil agar kunci tulis
   * tidak ditahan lama. Setelah dihapus, permintaan ulang dengan kunci lama dieksekusi lagi
   * sebagai permintaan baru. Mengembalikan jumlah baris yang dihapus.
   */
  bersihkanIdempotency(umurMs: number, batch = 500): number {
    if (!Number.isInteger(batch) || batch < 1) {
      throw new RangeError("batch pembersihan idempotency harus bilangan bulat ≥ 1");
    }
    if (!(umurMs > 0)) return 0;
    const t = this.now().getTime() - umurMs;
    // Umur melampaui rentang Date (mis. 1e9 hari): tidak ada entri setua itu.
    if (!Number.isFinite(new Date(t).getTime())) return 0;
    const batas = new Date(t).toISOString();
    const hapus = this.db.prepare(
      "DELETE FROM idempotency WHERE rowid IN (SELECT rowid FROM idempotency WHERE dibuat < ? LIMIT ?)",
    );
    let total = 0;
    for (;;) {
      const n = hapus.run(batas, batch).changes;
      total += n;
      if (n < batch) return total;
    }
  }

  /**
   * Id dari klien hanya digemakan di pesan bila pendek (≤ `MAKS_ID`); id panjang (mis. 14 KB dari
   * path) tidak pernah sampai ke pesan maupun penyaring.
   */
  wajibAda<T>(row: T | undefined, jenis: string, id: string): T {
    if (row === undefined) {
      throw new CairnError(
        "TIDAK_DITEMUKAN",
        id.length > MAKS_ID
          ? `${jenis} tidak ditemukan (id lebih dari ${MAKS_ID} karakter)`
          : `${jenis} ${id} tidak ditemukan`,
      );
    }
    return row;
  }
}

export interface HasilIdempoten {
  status: number;
  body: unknown;
  replay: boolean;
}

/**
 * Idempotency-Key untuk POST pembuat dan POST /decide. Kunci dicakup per peran (bukan per klien):
 * dua klien berperan sama yang memakai kunci sama akan saling menerima replay, jadi klien wajib
 * membuat kunci unik (mis. UUID). Entri lebih tua dari masa retensi dihapus berkala
 * (`Core.bersihkanIdempotency`, CAIRN_IDEMPOTENCY_HARI). Permintaan ulang
 * dengan kunci dan isi yang sama mengembalikan respons tersimpan; isi berbeda ditolak (422).
 * Hanya respons sukses yang disimpan, jadi permintaan yang gagal boleh diulang setelah diperbaiki.
 * Pemeriksaan, pembuatan, dan penyimpanan berjalan dalam satu transaksi.
 */
export function idempoten(
  core: Core,
  ctx: Konteks,
  kunci: string | undefined,
  hash: string,
  fn: () => { status: number; body: unknown },
): HasilIdempoten {
  if (kunci === undefined) return { ...fn(), replay: false };
  if (!/^[\x21-\x7e]{1,200}$/.test(kunci)) {
    throw new CairnError("VALIDASI", "Idempotency-Key harus 1-200 karakter ASCII tanpa spasi");
  }
  return core.tx(() => {
    const ada = core.db
      .prepare("SELECT hash, status, body FROM idempotency WHERE peran = ? AND kunci = ?")
      .get(ctx.peran, kunci) as { hash: string; status: number; body: string } | undefined;
    if (ada) {
      if (ada.hash !== hash) {
        throw new CairnError("VALIDASI", "Idempotency-Key sudah dipakai untuk permintaan lain", {
          idempotency_key: kunci,
        });
      }
      return { status: ada.status, body: JSON.parse(ada.body), replay: true };
    }
    const hasil = fn();
    core.db
      .prepare(
        "INSERT INTO idempotency (peran, kunci, hash, status, body, dibuat) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(ctx.peran, kunci, hash, hasil.status, JSON.stringify(hasil.body), core.waktu());
    return { ...hasil, replay: false };
  });
}
