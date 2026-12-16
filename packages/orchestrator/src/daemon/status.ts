import { closeSync, constants, lstatSync, openSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import type { CatatanUpdateMerge } from "../antrean/berlaku.js";
import type { CatatanDaemon, CatatanMerge, SumberHarapan } from "../antrean/proses.js";
import { RE_SHA_GERBANG, RE_TASK_GERBANG } from "../antrean/validasi.js";
import { AMBANG_KUOTA_AWAL } from "../penjadwal/kuota.js";
import { periksaDirStatus } from "../penjadwal/statusatomik.js";
import type { CatatanReview } from "../reviewer/review.js";
import { PUTUSAN, validasiKeluaran } from "../reviewer/skema.js";
import {
  type Alur,
  alurSah,
  FASE_ALUR,
  type FaseAlur,
  MAKS_PUTARAN_ALUR,
  type PeristiwaAlur,
  RE_KODE_STATUS,
  transisiAlur,
} from "./fase.js";

/** Kode galat tetap penyimpanan status daemon. Pemanggil memperlakukan semuanya gagal-tertutup. */
export type KodeGalatStatus =
  | "STATUS_TAK_TERBUKA"
  | "STATUS_VERSI_TAK_DIKENAL"
  | "STATUS_RUSAK"
  | "STATUS_MASUKAN_TIDAK_VALID"
  | "STATUS_KONFLIK"
  /** `kunci` permintaan sudah dipakai permintaan dengan isi lain (PWA v3 `arahan`: `KUNCI_BENTROK`). */
  | "STATUS_KUNCI_BENTROK"
  /** Sudah `MAKS_PERMINTAAN_BARU` permintaan `baru` untuk repo itu (PWA v3: `ANTREAN_ARAHAN_PENUH`). */
  | "STATUS_ANTREAN_PENUH"
  /** Galat SQLite lain (busy, disk, I/O): tak pernah diteruskan mentah. */
  | "STATUS_SQL_GAGAL";

export class GalatStatus extends Error {
  constructor(
    readonly kode: KodeGalatStatus,
    pesan: string,
    /** SQLite BUSY/LOCKED (proses lain memegang kunci): bisa diulang. */
    readonly sibuk = false,
  ) {
    super(pesan);
    this.name = "GalatStatus";
  }
}

export const NAMA_DB_STATUS = "daemon.sqlite";
export const VERSI_SKEMA_STATUS = 1;
export const JENIS_SESI = ["pekerja", "reviewer", "perencana"] as const;
export type JenisSesi = (typeof JENIS_SESI)[number];
export const STATUS_PERMINTAAN = ["baru", "diterapkan", "gagal", "dibatalkan"] as const;
export type StatusPermintaan = (typeof STATUS_PERMINTAAN)[number];

const RE_SESI = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const RE_SLOT = /^(p1|p2|rev|plan)$/;
const RE_REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const RE_KODE = RE_KODE_STATUS;
const RE_BAGIAN = /^(induk|spec|kontrak|anak:(0|[1-9][0-9]{0,2}))$/;
const RE_ID_CAIRN = /^(T|APR)-[1-9][0-9]{0,8}$/;
const MAKS_TEKS_PERMINTAAN = 16 * 1024;
/** Kunci idempoten permintaan buatan klien PWA (v3 `arahan`); sama dengan `RE_KUNCI_ARAHAN` kontrak. */
const RE_KUNCI_PERMINTAAN = /^[A-Za-z0-9_-]{16,64}$/;
const RE_PROJECT_PERMINTAAN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
/**
 * Batas permintaan `baru` (belum diproses perencana) per repo, dicek di dalam transaksi `buatPermintaan`
 * (review #130 S1): banjir arahan tak menumpuk antrean perencana tanpa batas. Pengulangan dengan kunci yang
 * sudah ada tetap mengembalikan `P-n` lamanya (tak terkena batas).
 */
export const MAKS_PERMINTAAN_BARU = 10;

/**
 * Tambahan ADITIF skema v1 (PWA v3 `arahan`, idempoten per kunci): kolom `permintaan.kunci` (NULL untuk
 * permintaan tanpa kunci) + indeks UNIQUE (NULL boleh ganda). Sengaja TANPA menaikkan `user_version`: daemon
 * lama (rollback) tetap membuka DB yang sama (memeriksa versi + keberadaan tabel; kolom tambahan diabaikan
 * karena semua INSERT/SELECT-nya menyebut kolom). Dipasang di pembukaan bila belum ada, di dalam transaksi
 * `BEGIN IMMEDIATE` yang sama dengan pemeriksaan versi (idempoten; DDL SQLite transaksional).
 */
const KOLOM_KUNCI =
  "kunci TEXT CHECK (kunci IS NULL OR (length(kunci) BETWEEN 16 AND 64 AND kunci NOT GLOB '*[^A-Za-z0-9_-]*'))";
const INDEKS_KUNCI = "CREATE UNIQUE INDEX IF NOT EXISTS permintaan_kunci ON permintaan(kunci)";

/**
 * Tambahan ADITIF kedua (ambang kuota mingguan runtime): `kuota_konfig` (nilai ambang tersimpan, satu baris per
 * kunci) dan `audit_kuota` (HANYA-TAMBAH: pemicu menolak UPDATE/DELETE). Seperti `KOLOM_KUNCI`: tanpa menaikkan
 * `user_version` (daemon lama tetap membuka DB yang sama dan mengabaikan tabel ini), `IF NOT EXISTS` di dalam
 * transaksi pembukaan. Audit tanpa rahasia: hanya angka, kode tetap, uid peer.
 */
export const KEJADIAN_AUDIT_KUOTA = [
  "ambang_diubah",
  "masuk_ambang",
  "keluar_ambang",
  "henti_plafon",
  "tak_terbaca_masuk",
  "tak_terbaca_keluar",
] as const;
export type KejadianAuditKuota = (typeof KEJADIAN_AUDIT_KUOTA)[number];
const TABEL_KUOTA = `
CREATE TABLE IF NOT EXISTS kuota_konfig (
  kunci TEXT PRIMARY KEY CHECK (kunci IN ('ambang', 'tak_terbaca')),
  nilai INTEGER NOT NULL CHECK (nilai BETWEEN 1 AND 100), diubah_ms INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS kuota_jeda (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  resets_at_s INTEGER NOT NULL CHECK (resets_at_s > 0),
  ambang_masuk INTEGER NOT NULL CHECK (ambang_masuk BETWEEN 1 AND 100),
  utilisasi REAL NOT NULL CHECK (utilisasi >= 0 AND utilisasi <= 150),
  dibaca_ms INTEGER NOT NULL CHECK (dibaca_ms > 0),
  sejak_ms INTEGER NOT NULL CHECK (sejak_ms >= 0)
) STRICT;
CREATE TABLE IF NOT EXISTS audit_kuota (
  id INTEGER PRIMARY KEY AUTOINCREMENT, waktu_ms INTEGER NOT NULL CHECK (waktu_ms >= 0),
  kejadian TEXT NOT NULL CHECK (kejadian IN (${KEJADIAN_AUDIT_KUOTA.map((k) => `'${k}'`).join(", ")})),
  lama INTEGER, baru INTEGER, utilisasi REAL, jumlah INTEGER CHECK (jumlah IS NULL OR jumlah >= 0),
  gagal INTEGER CHECK (gagal IS NULL OR gagal >= 0),
  peer_uid INTEGER CHECK (peer_uid IS NULL OR peer_uid >= 0),
  sebab TEXT CHECK (sebab IS NULL OR (length(sebab) BETWEEN 1 AND 64 AND sebab NOT GLOB '*[^A-Za-z0-9_.:-]*'))
) STRICT;
CREATE TRIGGER IF NOT EXISTS audit_kuota_tak_diubah BEFORE UPDATE ON audit_kuota
  BEGIN SELECT RAISE(ABORT, 'audit_kuota hanya-tambah'); END;
CREATE TRIGGER IF NOT EXISTS audit_kuota_tak_dihapus BEFORE DELETE ON audit_kuota
  BEGIN SELECT RAISE(ABORT, 'audit_kuota hanya-tambah'); END;
`;

/**
 * Skema v1 (belum pernah dipasang di produksi, jadi CHECK #75 ditambahkan di v1 tanpa naik versi). CHECK =
 * lapis kedua di bawah validasi TS: baris yang menyalahi bentuk tak bisa ditulis sama sekali.
 */
const SHA = (k: string) =>
  `${k} TEXT NOT NULL CHECK (length(${k}) = 40 AND ${k} NOT GLOB '*[^0-9a-f]*')`;
/** Tabel skema v1 (review #89 S2): DB v1 lama tanpa salah satunya → `STATUS_VERSI_TAK_DIKENAL`. */
const TABEL_SKEMA = [
  "pr",
  "harapan",
  "update_merge",
  "merge",
  "review",
  "sesi",
  "permintaan",
  "epoch_id",
  "alur",
  "rencana",
] as const;
/** Skema v1: catatan PR/harapan/merge (M5a2-2), review, sesi, permintaan + ID per epoch, alur, rencana. */
const SKEMA = `
CREATE TABLE pr (
  task TEXT PRIMARY KEY CHECK (task GLOB 'T-[1-9]*'), repo TEXT NOT NULL,
  pr INTEGER NOT NULL CHECK (pr > 0)
) STRICT;
CREATE TABLE harapan (
  task TEXT PRIMARY KEY REFERENCES pr(task), ${SHA("sha")},
  diperbarui_ms INTEGER NOT NULL CHECK (diperbarui_ms >= 0)
) STRICT;
CREATE TABLE update_merge (
  id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL CHECK (task GLOB 'T-[1-9]*'),
  ${SHA("sha")}, ${SHA("dari_head")}, ${SHA("main")}, bersih INTEGER NOT NULL CHECK (bersih IN (0, 1)),
  dibuat_ms INTEGER NOT NULL CHECK (dibuat_ms >= 0)
) STRICT;
CREATE TABLE merge (
  id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL CHECK (task GLOB 'T-[1-9]*'),
  pr INTEGER NOT NULL CHECK (pr > 0), ${SHA("main")}, ${SHA("head")}
) STRICT;
CREATE TABLE review (
  id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL CHECK (task GLOB 'T-[1-9]*'), ${SHA("sha")},
  putusan TEXT NOT NULL CHECK (putusan IN ('aman', 'perlu_perbaikan', 'tolak')),
  catatan TEXT NOT NULL CHECK (length(catatan) <= ${512 * 1024})
) STRICT;
CREATE TABLE sesi (
  sesi TEXT PRIMARY KEY, task TEXT NOT NULL CHECK (task GLOB '[TP]-[1-9]*'),
  jenis TEXT NOT NULL CHECK (jenis IN ('pekerja', 'reviewer', 'perencana')),
  slot TEXT NOT NULL CHECK (slot IN ('p1', 'p2', 'rev', 'plan')),
  putaran INTEGER NOT NULL CHECK (putaran >= 0), mulai_ms INTEGER NOT NULL, selesai_ms INTEGER, hasil TEXT,
  CHECK ((selesai_ms IS NULL) = (hasil IS NULL))
) STRICT;
CREATE TABLE permintaan (
  id INTEGER PRIMARY KEY AUTOINCREMENT, repo TEXT NOT NULL, project TEXT NOT NULL,
  teks TEXT NOT NULL CHECK (length(teks) BETWEEN 1 AND ${16 * 1024}),
  status TEXT NOT NULL CHECK (status IN ('baru', 'diterapkan', 'gagal', 'dibatalkan')), kode TEXT,
  epoch INTEGER NOT NULL DEFAULT 0 CHECK (epoch >= 0),
  dibuat_ms INTEGER NOT NULL, diperbarui_ms INTEGER NOT NULL
) STRICT;
CREATE TABLE epoch_id (
  permintaan INTEGER NOT NULL REFERENCES permintaan(id), epoch INTEGER NOT NULL CHECK (epoch >= 0),
  bagian TEXT NOT NULL, id TEXT NOT NULL CHECK (id GLOB 'T-[1-9]*' OR id GLOB 'APR-[1-9]*'),
  PRIMARY KEY (permintaan, epoch, bagian)
) STRICT;
CREATE TABLE alur (
  task TEXT PRIMARY KEY CHECK (task GLOB 'T-[1-9]*'), repo TEXT NOT NULL,
  fase TEXT NOT NULL CHECK (fase IN ('pekerja', 'ci', 'review', 'pemilik', 'antre', 'selesai', 'berhenti')),
  putaran INTEGER NOT NULL CHECK (putaran BETWEEN 0 AND ${MAKS_PUTARAN_ALUR}),
  head TEXT CHECK (head IS NULL OR (length(head) = 40 AND head NOT GLOB '*[^0-9a-f]*')),
  pr INTEGER CHECK (pr IS NULL OR pr > 0), kode TEXT, coba INTEGER NOT NULL CHECK (coba >= 0),
  urutan INTEGER NOT NULL, masuk_ms INTEGER NOT NULL, diperbarui_ms INTEGER NOT NULL
) STRICT;
CREATE TABLE rencana (
  permintaan INTEGER NOT NULL REFERENCES permintaan(id), epoch INTEGER NOT NULL CHECK (epoch >= 0),
  rencana TEXT NOT NULL CHECK (length(rencana) <= ${256 * 1024}),
  bukti TEXT NOT NULL CHECK (length(bukti) <= ${16 * 1024}),
  PRIMARY KEY (permintaan, epoch)
) STRICT;
CREATE INDEX review_task_sha ON review(task, sha);
CREATE INDEX sesi_task ON sesi(task, jenis);
`;

type Baris = Record<string, unknown>;
const rusak = () => new GalatStatus("STATUS_RUSAK", "baris status tidak sah");
const tidakValid = () =>
  new GalatStatus("STATUS_MASUKAN_TIDAK_VALID", "masukan status tidak valid");
const bulat = (x: unknown, min = 0): x is number => Number.isSafeInteger(x) && (x as number) >= min;
const task = (t: unknown): string => {
  if (typeof t !== "string" || !RE_TASK_GERBANG.test(t)) throw tidakValid();
  return t;
};
const sha = (s: unknown): string => {
  if (typeof s !== "string" || !RE_SHA_GERBANG.test(s)) throw tidakValid();
  return s;
};
/** Nilai kolom: bentuk persis atau `STATUS_RUSAK` (baris rusak tak pernah dipercaya). */
const kolom = <T>(b: Baris, k: string, sah: (x: unknown) => x is T): T => {
  const x = b[k];
  if (!sah(x)) throw rusak();
  return x;
};
const cocok =
  (re: RegExp) =>
  (x: unknown): x is string =>
    typeof x === "string" && re.test(x);
const nomor = (x: unknown): x is number => typeof x === "number" && bulat(x);
const nomorPositif = (x: unknown): x is number => typeof x === "number" && bulat(x, 1);

/** Catatan review berbentuk sah (subset yang dipakai gerbang + bukti kartu); tak pernah melempar. */
function reviewSah(c: unknown): c is CatatanReview {
  try {
    const x = c as CatatanReview;
    const b = x.bukti;
    return (
      typeof x === "object" &&
      x !== null &&
      RE_TASK_GERBANG.test(x.task) &&
      RE_SHA_GERBANG.test(x.sha) &&
      (PUTUSAN as readonly unknown[]).includes(x.putusan) &&
      typeof x.ringkasan === "string" &&
      Array.isArray(x.temuan) &&
      typeof b === "object" &&
      b !== null &&
      [b.hashBrief, b.hashSkema, b.sesi, b.model, b.effort, b.berkasStream].every(
        (s) => typeof s === "string" && s.length > 0 && s.length <= 4096,
      ) &&
      (b.modelSesi === null || typeof b.modelSesi === "string") &&
      // Isi putusan (ringkasan, elemen temuan, konsistensi putusan ↔ temuan) = validator keluaran reviewer.
      validasiKeluaran(
        { putusan: x.putusan, sha: x.sha, ringkasan: x.ringkasan, temuan: x.temuan },
        x.sha,
      ).sah
    );
  } catch {
    return false;
  }
}

/** Batas tunggu kunci SQLite (busy_timeout dan ulang `journal_mode`). */
const BUSY_MS = 5000;
/** SQLITE_BUSY (5) / SQLITE_LOCKED (6), termasuk kode diperluas. */
const sibuk = (e: unknown): boolean => {
  if (e instanceof GalatStatus) return e.sibuk;
  const k = (e as { errcode?: unknown })?.errcode;
  return typeof k === "number" && ((k & 0xff) === 5 || (k & 0xff) === 6);
};
/** Ulang `f` selama BUSY, jeda ±50 ms (Atomics.wait, sinkron), sampai ±BUSY_MS; galat lain langsung. */
function ulangSaatSibuk(f: () => void): void {
  const akhir = Date.now() + BUSY_MS;
  const sel = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      f();
      return;
    } catch (e) {
      if (!sibuk(e) || Date.now() >= akhir) throw e;
      Atomics.wait(sel, 0, 0, 40 + Math.floor(Math.random() * 20));
    }
  }
}

/** #75 S5: galat SQLite → `GalatStatus` berkode tetap; `GalatStatus` diteruskan apa adanya. */
function bungkus(e: unknown): GalatStatus {
  if (e instanceof GalatStatus) return e;
  const kode = (e as { errcode?: unknown })?.errcode;
  // SQLITE_CONSTRAINT (19) dan turunannya (PK/UNIQUE/CHECK/FK): data bertabrakan, bukan galat disk.
  if (typeof kode === "number" && (kode & 0xff) === 19)
    return new GalatStatus("STATUS_KONFLIK", "batasan basis data");
  if (sibuk(e)) return new GalatStatus("STATUS_SQL_GAGAL", "basis data dikunci proses lain", true);
  return new GalatStatus("STATUS_SQL_GAGAL", "operasi basis data gagal");
}
const aman = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (e) {
    throw bungkus(e);
  }
};

/** Pernyataan yang galatnya selalu `GalatStatus`. */
class Pernyataan {
  constructor(private readonly st: StatementSync) {}
  get(...p: SQLInputValue[]) {
    return aman(() => this.st.get(...p));
  }
  all(...p: SQLInputValue[]) {
    return aman(() => this.st.all(...p));
  }
  run(...p: SQLInputValue[]) {
    return aman(() => this.st.run(...p));
  }
}

/** `DatabaseSync` yang galatnya selalu `GalatStatus` (#75 S5). */
class DbAman {
  constructor(readonly db: DatabaseSync) {}
  prepare(sql: string): Pernyataan {
    return new Pernyataan(aman(() => this.db.prepare(sql)));
  }
  exec(sql: string): void {
    aman(() => this.db.exec(sql));
  }
  close(): void {
    try {
      this.db.close();
    } catch {}
  }
}

/** Status permintaan akhir: hanya dari `baru` (#75 S6); `baru` hanya lewat `epochBaru`. */
const STATUS_AKHIR: readonly StatusPermintaan[] = ["diterapkan", "gagal", "dibatalkan"];
/** Batas JSON catatan review yang disimpan (#75 catatan). */
export const MAKS_CATATAN_REVIEW_BYTE = 512 * 1024;

/** Alur + urutan masuk, waktu masuk, waktu perubahan terakhir (awal batas tunggu CI). */
export type AlurTercatat = Alur & { urutan: number; masukMs: number; diperbaruiMs: number };

export interface SesiTercatat {
  sesi: string;
  task: string;
  jenis: JenisSesi;
  slot: string;
  putaran: number;
  mulaiMs: number;
  selesaiMs: number | null;
  hasil: string | null;
}

export interface Permintaan {
  id: string;
  repo: string;
  project: string;
  teks: string;
  status: StatusPermintaan;
  kode: string | null;
  epoch: number;
  /** Waktu permintaan dibuat (ms): `masukMs` entri perencana di penjadwal (aging, #91 C4). */
  dibuatMs: number;
}

/** Ringkasan permintaan tanpa teks (`StatusDaemon.daftarPermintaan`). */
export interface RingkasanPermintaan {
  id: string;
  status: StatusPermintaan;
  kode: string | null;
  dibuatMs: number;
  /** Task induk Cairn (`T-n`) epoch berjalan, hanya bila `diterapkan`. */
  induk: string | null;
}

/**
 * Status lokal daemon (§6.2) di SQLite (`node:sqlite`, tanpa dependensi): PR per task (1 task = 1 PR),
 * harapan antrean (`SumberHarapan`), catatan update-merge/merge (`CatatanDaemon`), putusan reviewer per
 * SHA (Z13), sesi per task (semua putaran pekerja = `sesiPenulis`, Z14), dan permintaan perencanaan +
 * ID Cairn per epoch (H4, review #70 C2: Idempotency-Key Cairn hanya 30 hari). Berkas `daemon.sqlite`
 * di direktori status 0700 milik daemon (sesi tak bisa melihatnya). **Hilang → hanya gagal-tertutup**:
 * harapan tak ada → halted, putusan tak ada → review ulang, sesi tak ada → sesi diulang; tidak pernah
 * membuat gerbang lolos. Baris yang bentuknya tak sah dilempar `STATUS_RUSAK` (bukan dipercaya); versi
 * skema tak dikenal → `STATUS_VERSI_TAK_DIKENAL` (daemon tak berjalan, pemilik memeriksa).
 * Penulis tunggal = proses daemon (DatabaseSync, sinkron).
 */
export class StatusDaemon implements SumberHarapan, CatatanDaemon {
  private constructor(
    private readonly db: DbAman,
    private readonly jam: () => number,
    /** `true` bila berkas status baru dibuat saat dibuka: daemon mengirim alarm (§6.2: hilang = mungkin crash/penghapusan). */
    readonly dibuatBaru: boolean = false,
  ) {}

  /**
   * Buka (atau buat) `daemon.sqlite` di `dir` (absolut, kanonik, 0700, milik daemon). Berkas baru dibuat
   * `O_CREAT|O_EXCL|O_NOFOLLOW` 0600 SEBELUM SQLite membukanya (#75 S3: `-wal`/`-shm` mewarisi mode
   * berkas utama). Berkas yang ada wajib berkas biasa milik uid daemon, `nlink 1`, tanpa izin grup/lain
   * (#75 S2), dan bisa ditulis (uji `BEGIN IMMEDIATE`). Semua galat → `GalatStatus`.
   */
  static buka(
    dir: string,
    jam: () => number = Date.now,
    /** Hanya tes: uid pembanding pemilik berkas (bawaan uid proses). */
    uidProses: number | undefined = process.getuid?.(),
  ): StatusDaemon {
    try {
      periksaDirStatus(dir);
    } catch {
      throw new GalatStatus("STATUS_TAK_TERBUKA", "direktori status tidak valid");
    }
    const path = join(dir, NAMA_DB_STATUS);
    try {
      closeSync(
        openSync(
          path,
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
          0o600,
        ),
      );
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST")
        throw new GalatStatus("STATUS_TAK_TERBUKA", "berkas status tidak bisa dibuat");
    }
    // Berkas utama wajib ada; -wal/-shm (#80 S2) diperiksa bila ada: berkas biasa milik daemon, satu
    // tautan, tanpa izin grup/lain. Pesan menyebut berkasnya (pemulihan: deploy/README §status lokal).
    for (const [nama, wajib] of [
      [NAMA_DB_STATUS, true],
      [`${NAMA_DB_STATUS}-wal`, false],
      [`${NAMA_DB_STATUS}-shm`, false],
    ] as const) {
      let st: ReturnType<typeof lstatSync>;
      try {
        st = lstatSync(join(dir, nama));
      } catch (e) {
        if (!wajib && (e as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw new GalatStatus("STATUS_TAK_TERBUKA", `${nama} tak terbaca`);
      }
      if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) !== 0 || st.uid !== uidProses)
        throw new GalatStatus(
          "STATUS_TAK_TERBUKA",
          `${nama} bukan berkas biasa milik daemon / longgar`,
        );
      // Susulan #80: pemilik wajib bisa baca DAN tulis (0400/0200/0000 dulu baru gagal sebagai "tak bisa
      // ditulis" tanpa nama berkas); pesan menyebut berkasnya.
      if ((st.mode & 0o600) !== 0o600)
        throw new GalatStatus(
          "STATUS_TAK_TERBUKA",
          `${nama} tak bisa dibaca-tulis pemilik (wajib 0600)`,
        );
    }
    const { db, skemaDibuat } = StatusDaemon.bukaDb(path);
    return new StatusDaemon(db, jam, skemaDibuat);
  }

  /** Basis data dalam memori (tes/pengembangan). */
  static memori(jam: () => number = Date.now): StatusDaemon {
    return new StatusDaemon(StatusDaemon.bukaDb(":memory:").db, jam);
  }

  /**
   * Buka + siapkan skema. `skemaDibuat` = skema dibuat DI PEMBUKAAN INI (#80 S1: bukan "berkas dibuat"; crash
   * sesudah berkas dibuat sebelum skema tetap memberi alarm pada pembukaan berikutnya). BUSY (proses lain
   * memegang kunci, #80 W1) → `STATUS_SQL_GAGAL` (bisa diulang), bukan `STATUS_TAK_TERBUKA`.
   */
  private static bukaDb(path: string): { db: DbAman; skemaDibuat: boolean } {
    // Dimuat malas: `node:sqlite` mencetak ExperimentalWarning saat dimuat; CLI lain tak perlu.
    const m = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite") | undefined;
    if (!m) throw new GalatStatus("STATUS_TAK_TERBUKA", "node:sqlite tidak tersedia");
    let db: DbAman;
    try {
      db = new DbAman(new m.DatabaseSync(path, { enableForeignKeyConstraints: true }));
    } catch {
      throw new GalatStatus("STATUS_TAK_TERBUKA", "basis data status tidak terbuka");
    }
    let skemaDibuat = false;
    try {
      db.exec(`PRAGMA busy_timeout = ${BUSY_MS}; PRAGMA synchronous = FULL;`);
      // #80 W1: `journal_mode = WAL` butuh kunci eksklusif dan langsung BUSY (tanpa busy_timeout) bila
      // proses lain sedang membuka DB yang sama: diulang dengan jeda sampai ±BUSY_MS.
      if (path !== ":memory:") ulangSaatSibuk(() => db.exec("PRAGMA journal_mode = WAL;"));
      // #75 S2 + S4: kunci tulis dulu (gagal = berkas baca-saja / tak bisa ditulis), lalu baca versi DI
      // DALAM transaksi: dua proses yang membuat DB baru bersamaan tak saling menimpa skema.
      db.exec("BEGIN IMMEDIATE");
      try {
        const versi = (db.prepare("PRAGMA user_version").get() as Baris | undefined)?.user_version;
        if (versi === 0) {
          const ada = db.prepare("SELECT count(*) AS n FROM sqlite_master").get() as Baris;
          // Berkas berisi tabel tanpa versi = bukan milik kita: jangan ditimpa.
          if (ada.n !== 0) throw new GalatStatus("STATUS_VERSI_TAK_DIKENAL", "skema tanpa versi");
          db.exec(`${SKEMA} PRAGMA user_version = ${VERSI_SKEMA_STATUS};`);
          StatusDaemon.tambahanAditif(db);
          skemaDibuat = true;
        } else if (versi !== VERSI_SKEMA_STATUS) {
          throw new GalatStatus("STATUS_VERSI_TAK_DIKENAL", "versi skema status tidak dikenal");
        } else {
          // #89 S2: v1 lama (sebelum tabel permintaan/alur ditambahkan, belum pernah dipasang di produksi)
          // tanpa salah satu tabel → bukan skema yang dikenal (dulu: STATUS_SQL_GAGAL tiap siklus).
          const ada = new Set(
            (
              db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Baris[]
            ).map((b) => b.name),
          );
          if (!TABEL_SKEMA.every((t) => ada.has(t)))
            throw new GalatStatus("STATUS_VERSI_TAK_DIKENAL", "tabel skema status tidak lengkap");
          StatusDaemon.tambahanAditif(db);
          // Uji tulis nyata: di mode WAL `BEGIN IMMEDIATE` lolos pada berkas baca-saja; tulis header tidak.
          db.exec(`PRAGMA user_version = ${VERSI_SKEMA_STATUS};`);
        }
        db.exec("COMMIT");
      } catch (e) {
        skemaDibuat = false;
        try {
          db.exec("ROLLBACK");
        } catch {}
        throw e;
      }
    } catch (e) {
      db.close();
      const g = bungkus(e);
      if (g.kode === "STATUS_VERSI_TAK_DIKENAL") throw g;
      // Kunci dipegang proses lain melewati batas tunggu: sementara, pemanggil boleh mengulang.
      if (g.sibuk)
        throw new GalatStatus("STATUS_SQL_GAGAL", "basis data status dikunci proses lain", true);
      throw new GalatStatus("STATUS_TAK_TERBUKA", "basis data status tidak bisa ditulis");
    }
    return { db, skemaDibuat };
  }

  /** Pasang tambahan aditif skema v1 bila belum ada (dipanggil di dalam transaksi pembukaan). */
  private static tambahanAditif(db: DbAman): void {
    const kolom = (db.prepare("PRAGMA table_info(permintaan)").all() as Baris[]).map((b) => b.name);
    if (!kolom.includes("kunci")) db.exec(`ALTER TABLE permintaan ADD COLUMN ${KOLOM_KUNCI}`);
    db.exec(INDEKS_KUNCI);
    db.exec(TABEL_KUOTA);
  }

  tutup(): void {
    this.db.close();
  }

  private transaksi<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const r = fn();
      this.db.exec("COMMIT");
      return r;
    } catch (e) {
      try {
        this.db.exec("ROLLBACK");
      } catch {}
      throw bungkus(e);
    }
  }

  // ── PR per task (1 task = 1 PR, §5.4) ──────────────────────────────────────────────────────────

  /** Catat PR task. Sudah ada dengan PR/repo lain → `STATUS_KONFLIK` (daemon tak pernah membuka PR kedua). */
  catatPr(t: string, repo: string, pr: number): void {
    task(t);
    if (!RE_REPO.test(repo) || !bulat(pr, 1)) throw tidakValid();
    this.transaksi(() => {
      const ada = this.db.prepare("SELECT repo, pr FROM pr WHERE task = ?").get(t) as
        | Baris
        | undefined;
      if (ada && (ada.repo !== repo || ada.pr !== pr))
        throw new GalatStatus("STATUS_KONFLIK", "task sudah punya PR lain");
      if (!ada)
        this.db.prepare("INSERT INTO pr (task, repo, pr) VALUES (?, ?, ?)").run(t, repo, pr);
    });
  }

  prTask(t: string): { repo: string; pr: number } | null {
    const b = this.db.prepare("SELECT repo, pr FROM pr WHERE task = ?").get(task(t)) as
      | Baris
      | undefined;
    if (!b) return null;
    return { repo: kolom(b, "repo", cocok(RE_REPO)), pr: kolom(b, "pr", nomorPositif) };
  }

  // ── SumberHarapan: PR + head X yang di-review (dicatat saat enqueue) ───────────────────────────

  /** Head X yang di-review dan boleh di-merge (setelah putusan AMAN, sebelum enqueue). PR wajib tercatat. */
  setelHarapan(t: string, s: string): void {
    task(t);
    sha(s);
    this.transaksi(() => {
      if (!this.prTask(t)) throw new GalatStatus("STATUS_KONFLIK", "PR task belum tercatat");
      this.db
        .prepare(
          "INSERT INTO harapan (task, sha, diperbarui_ms) VALUES (?, ?, ?) ON CONFLICT(task) DO UPDATE SET sha = excluded.sha, diperbarui_ms = excluded.diperbarui_ms",
        )
        .run(t, s, this.jam());
    });
  }

  /** Cabut harapan (mis. task kembali ke pekerja): `langkahAntrean` lalu halted `HARAPAN_TIDAK_ADA`. */
  hapusHarapan(t: string): void {
    this.db.prepare("DELETE FROM harapan WHERE task = ?").run(task(t));
  }

  async harapan(t: string): Promise<{ pr: number; sha: string } | null> {
    const b = this.db
      .prepare(
        "SELECT p.pr AS pr, h.sha AS sha FROM harapan h JOIN pr p USING (task) WHERE task = ?",
      )
      .get(task(t)) as Baris | undefined;
    if (!b) return null;
    return { pr: kolom(b, "pr", nomorPositif), sha: kolom(b, "sha", cocok(RE_SHA_GERBANG)) };
  }

  // ── CatatanDaemon: update-merge dan merge (§5.3, §6.2) ────────────────────────────────────────

  async terakhir(t: string): Promise<CatatanUpdateMerge | null> {
    const b = this.db
      .prepare(
        "SELECT sha, dari_head, main, bersih, dibuat_ms FROM update_merge WHERE task = ? ORDER BY id DESC LIMIT 1",
      )
      .get(task(t)) as Baris | undefined;
    if (!b) return null;
    const s = cocok(RE_SHA_GERBANG);
    return {
      sha: kolom(b, "sha", s),
      dariHead: kolom(b, "dari_head", s),
      main: kolom(b, "main", s),
      bersih: kolom(b, "bersih", (x): x is number => x === 0 || x === 1) === 1,
      dibuatMs: kolom(b, "dibuat_ms", nomor),
    };
  }

  async catat(t: string, c: CatatanUpdateMerge): Promise<void> {
    task(t);
    if (typeof c?.bersih !== "boolean" || !bulat(c.dibuatMs)) throw tidakValid();
    this.db
      .prepare(
        "INSERT INTO update_merge (task, sha, dari_head, main, bersih, dibuat_ms) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(t, sha(c.sha), sha(c.dariHead), sha(c.main), c.bersih ? 1 : 0, c.dibuatMs);
  }

  async catatMerge(t: string, c: CatatanMerge): Promise<void> {
    task(t);
    if (!bulat(c?.pr, 1)) throw tidakValid();
    this.db
      .prepare("INSERT INTO merge (task, pr, main, head) VALUES (?, ?, ?, ?)")
      .run(t, c.pr, sha(c.main), sha(c.head));
  }

  async merge(t: string): Promise<CatatanMerge | null> {
    const b = this.db
      .prepare("SELECT pr, main, head FROM merge WHERE task = ? ORDER BY id DESC LIMIT 1")
      .get(task(t)) as Baris | undefined;
    if (!b) return null;
    const s = cocok(RE_SHA_GERBANG);
    return {
      pr: kolom(b, "pr", nomorPositif),
      main: kolom(b, "main", s),
      head: kolom(b, "head", s),
    };
  }

  // ── Putusan reviewer per SHA (Z13) ──────────────────────────────────────────────────────────────

  /** Simpan catatan SAH dari `jalankanReview`. Putusan terbaru per (task, SHA) yang berlaku. */
  simpanReview(c: CatatanReview): void {
    if (!reviewSah(c)) throw tidakValid();
    const json = JSON.stringify(c);
    if (Buffer.byteLength(json) > MAKS_CATATAN_REVIEW_BYTE) throw tidakValid();
    this.db
      .prepare("INSERT INTO review (task, sha, putusan, catatan) VALUES (?, ?, ?, ?)")
      .run(c.task, c.sha, c.putusan, json);
  }

  /** Catatan TERKINI untuk task + SHA persis (`SumberGerbangM3c.review`), atau `null`. */
  async review(t: string, s: string): Promise<CatatanReview | null> {
    const b = this.db
      .prepare(
        "SELECT task, sha, putusan, catatan FROM review WHERE task = ? AND sha = ? ORDER BY id DESC LIMIT 1",
      )
      .get(task(t), sha(s)) as Baris | undefined;
    if (!b) return null;
    let c: unknown;
    try {
      c = JSON.parse(kolom(b, "catatan", (x): x is string => typeof x === "string"));
    } catch {
      throw rusak();
    }
    // Kolom dan isi JSON wajib sepakat: baris yang diubah setengah tak dipercaya.
    if (!reviewSah(c) || c.task !== b.task || c.sha !== b.sha || c.putusan !== b.putusan)
      throw rusak();
    return c;
  }

  // ── Sesi per task (Z14, U1) ─────────────────────────────────────────────────────────────────────

  /** Dicatat SEBELUM unit dimulai: gagal tulis = sesi tidak dimulai. */
  mulaiSesi(x: {
    sesi: string;
    task: string;
    jenis: JenisSesi;
    slot: string;
    putaran: number;
  }): void {
    const sahTask =
      x?.jenis === "perencana" ? /^P-[1-9][0-9]{0,8}$/.test(x.task) : RE_TASK_GERBANG.test(x?.task);
    if (
      !RE_SESI.test(x?.sesi) ||
      !sahTask ||
      !(JENIS_SESI as readonly unknown[]).includes(x.jenis) ||
      !RE_SLOT.test(x.slot) ||
      !bulat(x.putaran) ||
      x.putaran > 1000
    )
      throw tidakValid();
    this.db
      .prepare(
        "INSERT INTO sesi (sesi, task, jenis, slot, putaran, mulai_ms) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(x.sesi, x.task, x.jenis, x.slot, x.putaran, this.jam());
  }

  /** Tandai sesi selesai dengan kode hasil tetap (bukan teks bebas). Idempoten untuk hasil yang sama. */
  selesaiSesi(sesi: string, hasil: string): void {
    if (!RE_SESI.test(sesi) || !RE_KODE.test(hasil)) throw tidakValid();
    const r = this.db
      .prepare(
        "UPDATE sesi SET selesai_ms = ?, hasil = ? WHERE sesi = ? AND (hasil IS NULL OR hasil = ?)",
      )
      .run(this.jam(), hasil, sesi, hasil);
    if (r.changes !== 1) throw new GalatStatus("STATUS_KONFLIK", "sesi tak ada atau sudah selesai");
  }

  private sesiDari(b: Baris): SesiTercatat {
    return {
      sesi: kolom(b, "sesi", cocok(RE_SESI)),
      task: kolom(b, "task", cocok(/^[TP]-[1-9][0-9]{0,8}$/)),
      jenis: kolom(b, "jenis", (x): x is JenisSesi =>
        (JENIS_SESI as readonly unknown[]).includes(x),
      ),
      slot: kolom(b, "slot", cocok(RE_SLOT)),
      putaran: kolom(b, "putaran", nomor),
      mulaiMs: kolom(b, "mulai_ms", nomor),
      selesaiMs: kolom(b, "selesai_ms", (x): x is number | null => x === null || nomor(x)),
      hasil: kolom(b, "hasil", (x): x is string | null => x === null || cocok(RE_KODE)(x)),
    };
  }

  /** Semua sesi task menurut urutan mulai (semua putaran). */
  sesiTask(t: string): SesiTercatat[] {
    if (typeof t !== "string" || !/^[TP]-[1-9][0-9]{0,8}$/.test(t)) throw tidakValid();
    return (
      this.db
        .prepare("SELECT * FROM sesi WHERE task = ? ORDER BY mulai_ms, rowid")
        .all(t) as Baris[]
    ).map((b) => this.sesiDari(b));
  }

  /** Satu sesi menurut id (`null` = tak tercatat; mis. sesi probe atau sisa sebelum status dibuat). */
  sesiDenganId(sesi: string): SesiTercatat | null {
    if (!RE_SESI.test(sesi)) throw tidakValid();
    const b = this.db.prepare("SELECT * FROM sesi WHERE sesi = ?").get(sesi) as Baris | undefined;
    return b ? this.sesiDari(b) : null;
  }

  /** Z14: SEMUA sesi pekerja task itu (semua putaran perbaikan): reviewer wajib bukan salah satunya. */
  sesiPenulis(t: string): string[] {
    return this.sesiTask(task(t))
      .filter((s) => s.jenis === "pekerja")
      .map((s) => s.sesi);
  }

  /** Sesi yang belum ditandai selesai (bahan `berjalan[]` penjadwal dan pemulihan M5a3). */
  sesiBerjalan(): SesiTercatat[] {
    return (
      this.db
        .prepare("SELECT * FROM sesi WHERE selesai_ms IS NULL ORDER BY mulai_ms, rowid")
        .all() as Baris[]
    ).map((b) => this.sesiDari(b));
  }

  // ── Alur task (mesin status §3, `fase.ts`) ────────────────────────────────────────────────────────

  private alurDari(b: Baris): AlurTercatat {
    const kodeAtauNull = (x: unknown): x is string | null => x === null || cocok(RE_KODE)(x);
    return {
      task: kolom(b, "task", cocok(RE_TASK_GERBANG)),
      repo: kolom(b, "repo", cocok(RE_REPO)),
      fase: kolom(b, "fase", (x): x is FaseAlur => (FASE_ALUR as readonly unknown[]).includes(x)),
      putaran: kolom(b, "putaran", (x): x is number => nomor(x) && x <= MAKS_PUTARAN_ALUR),
      head: kolom(b, "head", (x): x is string | null => x === null || cocok(RE_SHA_GERBANG)(x)),
      pr: kolom(b, "pr", (x): x is number | null => x === null || nomorPositif(x)),
      kode: kolom(b, "kode", kodeAtauNull),
      coba: kolom(b, "coba", nomor),
      urutan: kolom(b, "urutan", nomor),
      masukMs: kolom(b, "masuk_ms", nomor),
      diperbaruiMs: kolom(b, "diperbarui_ms", nomor),
    };
  }

  /**
   * Daftarkan task baru di fase `pekerja` putaran 0 (idempoten: yang sudah ada tak diubah). Task sudah
   * terdaftar untuk repo LAIN → `STATUS_KONFLIK` (#89 C1, sama dengan `catatPr`).
   */
  mulaiAlur(t: string, repo: string): boolean {
    task(t);
    if (!RE_REPO.test(repo)) throw tidakValid();
    const kini = this.jam();
    return this.transaksi(() => {
      const r = this.db
        .prepare(
          "INSERT OR IGNORE INTO alur (task, repo, fase, putaran, head, pr, kode, coba, urutan, masuk_ms, diperbarui_ms) VALUES (?, ?, 'pekerja', 0, NULL, NULL, NULL, 0, (SELECT coalesce(max(urutan), 0) + 1 FROM alur), ?, ?)",
        )
        .run(t, repo, kini, kini);
      if (r.changes === 1) return true;
      if (this.alur(t)?.repo !== repo)
        throw new GalatStatus("STATUS_KONFLIK", "task sudah terdaftar untuk repo lain");
      return false;
    });
  }

  alur(t: string): AlurTercatat | null {
    const b = this.db.prepare("SELECT * FROM alur WHERE task = ?").get(task(t)) as
      | Baris
      | undefined;
    return b ? this.alurDari(b) : null;
  }

  /** Semua alur (opsional per fase), urut masuk. */
  daftarAlur(fase?: FaseAlur): AlurTercatat[] {
    if (fase !== undefined && !(FASE_ALUR as readonly unknown[]).includes(fase)) throw tidakValid();
    const rows = (
      fase === undefined
        ? this.db.prepare("SELECT * FROM alur ORDER BY urutan").all()
        : this.db.prepare("SELECT * FROM alur WHERE fase = ? ORDER BY urutan").all(fase)
    ) as Baris[];
    return rows.map((b) => this.alurDari(b));
  }

  /**
   * Terapkan SATU peristiwa ke alur task (review #89 W1): baris dibaca, transisi dihitung di sini dengan
   * `transisiAlur` (satu-satunya sumber transisi sah: terminal tak bergerak, putaran tak mundur, PR tak
   * berganti diam-diam), lalu ditulis dengan compare-and-swap SEMUA kolom lama di dalam satu transaksi.
   * Kembalian `{lama, baru}`, atau `null` bila peristiwa tak berlaku di fase itu (status tak berubah).
   * Alur tak ada / berubah di sela → `STATUS_KONFLIK`; hasil berbentuk tak sah → `STATUS_MASUKAN_TIDAK_VALID`.
   */
  terapkanAlur(t: string, p: PeristiwaAlur): { lama: Alur; baru: Alur } | null {
    task(t);
    return this.transaksi(() => {
      const ada = this.alur(t);
      if (!ada) throw new GalatStatus("STATUS_KONFLIK", "alur tak ada");
      const { urutan: _u, masukMs: _m, ...lama } = ada;
      const baru = transisiAlur(lama, p);
      if (!baru) return null;
      if (!alurSah(baru) || baru.task !== lama.task || baru.repo !== lama.repo) throw tidakValid();
      const r = this.db
        .prepare(
          "UPDATE alur SET fase = ?, putaran = ?, head = ?, pr = ?, kode = ?, coba = ?, diperbarui_ms = ? WHERE task = ? AND fase = ? AND putaran = ? AND coba = ? AND head IS ? AND pr IS ? AND kode IS ?",
        )
        .run(
          baru.fase,
          baru.putaran,
          baru.head,
          baru.pr,
          baru.kode,
          baru.coba,
          this.jam(),
          lama.task,
          lama.fase,
          lama.putaran,
          lama.coba,
          lama.head,
          lama.pr,
          lama.kode,
        );
      if (r.changes !== 1) throw new GalatStatus("STATUS_KONFLIK", "alur berubah di sela langkah");
      return { lama, baru };
    });
  }

  // ── Permintaan perencanaan + ID per epoch (H4, review #70 C2) ────────────────────────────────────

  /**
   * Permintaan baru dari pemilik; kembalian `P-n`. Teks disimpan hanya di daemon (data, bukan instruksi).
   * `kunci` (opsional, PWA v3): idempoten. Kunci yang sudah ada dengan repo/project/teks SAMA → `P-n` yang
   * sama (tanpa baris baru); dengan isi lain → `STATUS_KUNCI_BENTROK`. Sudah `MAKS_PERMINTAAN_BARU`
   * permintaan `baru` untuk repo itu → `STATUS_ANTREAN_PENUH` (tak ada baris baru). Satu transaksi
   * `BEGIN IMMEDIATE`: pemeriksaan kunci, hitungan, dan INSERT atomik.
   */
  buatPermintaan(x: { repo: string; project: string; teks: string; kunci?: string }): string {
    if (
      !RE_REPO.test(x?.repo) ||
      typeof x.project !== "string" ||
      !RE_PROJECT_PERMINTAAN.test(x.project) ||
      typeof x.teks !== "string" ||
      x.teks.trim() === "" ||
      x.teks.length > MAKS_TEKS_PERMINTAAN ||
      (x.kunci !== undefined && (typeof x.kunci !== "string" || !RE_KUNCI_PERMINTAAN.test(x.kunci)))
    )
      throw tidakValid();
    const { repo, project, teks } = x;
    const kunci = x.kunci ?? null;
    return this.transaksi(() => {
      if (kunci !== null) {
        const ada = this.db
          .prepare("SELECT id, repo, project, teks FROM permintaan WHERE kunci = ?")
          .get(kunci) as Baris | undefined;
        if (ada) {
          const id = kolom(ada, "id", nomorPositif);
          if (ada.repo !== repo || ada.project !== project || ada.teks !== teks)
            throw new GalatStatus("STATUS_KUNCI_BENTROK", "kunci permintaan dipakai isi lain");
          return `P-${id}`;
        }
      }
      const tertunda = this.db
        .prepare("SELECT count(*) AS n FROM permintaan WHERE repo = ? AND status = 'baru'")
        .get(repo) as Baris;
      if (kolom(tertunda, "n", nomor) >= MAKS_PERMINTAAN_BARU)
        throw new GalatStatus("STATUS_ANTREAN_PENUH", "permintaan baru repo ini sudah penuh");
      const kini = this.jam();
      const r = this.db
        .prepare(
          "INSERT INTO permintaan (repo, project, teks, status, dibuat_ms, diperbarui_ms, kunci) VALUES (?, ?, ?, 'baru', ?, ?, ?)",
        )
        .run(repo, project, teks, kini, kini, kunci);
      return `P-${r.lastInsertRowid}`;
    });
  }

  /**
   * Ringkasan permintaan TERBARU repo itu (PWA v3 `arahan_daftar`), TANPA teks: id, status, kode, waktu
   * dibuat, dan task induk Cairn epoch berjalan HANYA bila `diterapkan` (ID `induk` di `epoch_id`).
   */
  daftarPermintaan(repo: string, batas: number): RingkasanPermintaan[] {
    if (!RE_REPO.test(repo) || !bulat(batas, 1) || batas > 1000) throw tidakValid();
    const rows = this.db
      .prepare(
        "SELECT id, status, kode, epoch, dibuat_ms FROM permintaan WHERE repo = ? ORDER BY id DESC LIMIT ?",
      )
      .all(repo, batas) as Baris[];
    return rows.map((b) => {
      const id = `P-${kolom(b, "id", nomorPositif)}`;
      const status = kolom(b, "status", (x): x is StatusPermintaan =>
        (STATUS_PERMINTAAN as readonly unknown[]).includes(x),
      );
      const epoch = kolom(b, "epoch", nomor);
      return {
        id,
        status,
        kode: kolom(b, "kode", (x): x is string | null => x === null || cocok(RE_KODE)(x)),
        dibuatMs: kolom(b, "dibuat_ms", nomor),
        induk: status === "diterapkan" ? (this.idEpoch(id, epoch).induk ?? null) : null,
      };
    });
  }

  private nomorP(id: string): number {
    const m = /^P-([1-9][0-9]{0,8})$/.exec(id);
    if (!m) throw tidakValid();
    return Number(m[1]);
  }

  permintaan(id: string): Permintaan | null {
    const b = this.db.prepare("SELECT * FROM permintaan WHERE id = ?").get(this.nomorP(id)) as
      | Baris
      | undefined;
    if (!b) return null;
    return {
      id,
      repo: kolom(b, "repo", cocok(RE_REPO)),
      project: kolom(b, "project", (x): x is string => typeof x === "string"),
      teks: kolom(b, "teks", (x): x is string => typeof x === "string"),
      status: kolom(b, "status", (x): x is StatusPermintaan =>
        (STATUS_PERMINTAAN as readonly unknown[]).includes(x),
      ),
      kode: kolom(b, "kode", (x): x is string | null => x === null || cocok(RE_KODE)(x)),
      epoch: kolom(b, "epoch", nomor),
      dibuatMs: kolom(b, "dibuat_ms", nomor),
    };
  }

  /** Permintaan yang masih `baru` (menunggu perencana), urut masuk. */
  permintaanBaru(): string[] {
    return (
      this.db
        .prepare("SELECT id FROM permintaan WHERE status = 'baru' ORDER BY id")
        .all() as Baris[]
    ).map((b) => `P-${kolom(b, "id", nomorPositif)}`);
  }

  /** Status akhir permintaan (`kode` tetap, mis. rencana tak sah → dilaporkan ke pemilik, tak diulang). */
  /** Hanya `baru` → status akhir (#75 S6); permintaan tak ada / sudah akhir → `STATUS_KONFLIK`. */
  /**
   * `epoch` (opsional, catatan review #86): hanya bila epoch permintaan masih = `epoch` (mis. `diterapkan`
   * untuk penerapan epoch yang baru selesai; epoch baru di sela → `STATUS_KONFLIK`).
   */
  tandaiPermintaan(
    id: string,
    status: StatusPermintaan,
    kode: string | null = null,
    epoch?: number,
  ): void {
    if (
      !STATUS_AKHIR.includes(status) ||
      (kode !== null && !RE_KODE.test(kode)) ||
      (epoch !== undefined && !bulat(epoch))
    )
      throw tidakValid();
    const r = this.db
      .prepare(
        "UPDATE permintaan SET status = ?, kode = ?, diperbarui_ms = ? WHERE id = ? AND status = 'baru' AND (? IS NULL OR epoch = ?)",
      )
      .run(status, kode, this.jam(), this.nomorP(id), epoch ?? null, epoch ?? null);
    if (r.changes !== 1)
      throw new GalatStatus("STATUS_KONFLIK", "permintaan tak ada atau sudah berstatus akhir");
  }

  /**
   * Epoch baru untuk permintaan (penerapan baru, mis. sesudah rencana ditolak pemilik). Kembalian: nomor
   * epoch baru dan ID Cairn epoch-epoch lama (untuk dibatalkan pemanggil, review #70 C1).
   */
  epochBaru(id: string): { epoch: number; lama: Record<string, string>[] } {
    const n = this.nomorP(id);
    return this.transaksi(() => {
      const p = this.permintaan(id);
      if (!p) throw new GalatStatus("STATUS_KONFLIK", "permintaan tak ada");
      const lama = Array.from({ length: p.epoch + 1 }, (_, e) => this.idEpoch(id, e)).filter(
        (x) => Object.keys(x).length > 0,
      );
      const epoch = p.epoch + 1;
      this.db
        .prepare(
          "UPDATE permintaan SET epoch = ?, status = 'baru', kode = NULL, diperbarui_ms = ? WHERE id = ?",
        )
        .run(epoch, this.jam(), n);
      return { epoch, lama };
    });
  }

  /**
   * Catat ID Cairn hasil satu langkah penerapan (`induk`, `anak:<i>`, `spec`, `kontrak`) SEBELUM langkah
   * berikutnya: penerapan yang terputus lebih lama dari retensi Idempotency-Key Cairn (30 hari) tetap
   * bisa dilanjutkan tanpa task ganda. Immutable: ID lain untuk bagian yang sama → `STATUS_KONFLIK`.
   */
  catatIdEpoch(id: string, epoch: number, bagian: string, idCairn: string): void {
    const n = this.nomorP(id);
    if (!bulat(epoch) || !RE_BAGIAN.test(bagian) || !RE_ID_CAIRN.test(idCairn)) throw tidakValid();
    const jenisId = bagian === "spec" || bagian === "kontrak" ? "APR-" : "T-";
    if (!idCairn.startsWith(jenisId)) throw tidakValid();
    this.transaksi(() => {
      // #75 S1: hanya epoch BERJALAN (= epoch permintaan saat ini) yang menerima ID baru, dan hanya
      // selama permintaan masih `baru` (#80 catatan: permintaan berstatus akhir tak menerima ID lagi).
      const p = this.permintaan(id);
      if (!p || p.epoch !== epoch || p.status !== "baru")
        throw new GalatStatus(
          "STATUS_KONFLIK",
          "permintaan tak ada atau epoch bukan yang berjalan",
        );
      const ada = this.db
        .prepare("SELECT id FROM epoch_id WHERE permintaan = ? AND epoch = ? AND bagian = ?")
        .get(n, epoch, bagian) as Baris | undefined;
      if (ada && ada.id !== idCairn)
        throw new GalatStatus("STATUS_KONFLIK", "ID epoch sudah tercatat berbeda");
      if (!ada)
        this.db
          .prepare("INSERT INTO epoch_id (permintaan, epoch, bagian, id) VALUES (?, ?, ?, ?)")
          .run(n, epoch, bagian, idCairn);
    });
  }

  /**
   * #70 C2: rencana sah + buktinya untuk epoch BERJALAN, disimpan SEBELUM diterapkan, agar penerapan yang
   * terputus dilanjutkan dengan rencana yang sama (bukan merencanakan ulang). Immutable per epoch: isi lain
   * → `STATUS_KONFLIK`. Isi divalidasi ulang oleh `terapkanRencana` saat dipakai.
   */
  simpanRencana(id: string, epoch: number, rencana: unknown, bukti: unknown): void {
    const n = this.nomorP(id);
    if (!bulat(epoch)) throw tidakValid();
    let r: string;
    let b: string;
    try {
      r = JSON.stringify(rencana);
      b = JSON.stringify(bukti);
    } catch {
      throw tidakValid();
    }
    if (
      typeof r !== "string" ||
      typeof b !== "string" ||
      r.length > 256 * 1024 ||
      b.length > 16 * 1024
    )
      throw tidakValid();
    this.transaksi(() => {
      const p = this.permintaan(id);
      // Catatan review #86: seperti `catatIdEpoch`, hanya selama permintaan masih `baru`.
      if (!p || p.epoch !== epoch || p.status !== "baru")
        throw new GalatStatus(
          "STATUS_KONFLIK",
          "permintaan tak ada, bukan baru, atau epoch bukan yang berjalan",
        );
      const ada = this.db
        .prepare("SELECT rencana, bukti FROM rencana WHERE permintaan = ? AND epoch = ?")
        .get(n, epoch) as Baris | undefined;
      if (ada && (ada.rencana !== r || ada.bukti !== b))
        throw new GalatStatus("STATUS_KONFLIK", "rencana epoch sudah tercatat berbeda");
      if (!ada)
        this.db
          .prepare("INSERT INTO rencana (permintaan, epoch, rencana, bukti) VALUES (?, ?, ?, ?)")
          .run(n, epoch, r, b);
    });
  }

  /** Rencana tersimpan untuk epoch (`null` = belum). JSON rusak → `STATUS_RUSAK`. */
  rencana(id: string, epoch: number): { rencana: unknown; bukti: unknown } | null {
    if (!bulat(epoch)) throw tidakValid();
    const b = this.db
      .prepare("SELECT rencana, bukti FROM rencana WHERE permintaan = ? AND epoch = ?")
      .get(this.nomorP(id), epoch) as Baris | undefined;
    if (!b) return null;
    try {
      return {
        rencana: JSON.parse(kolom(b, "rencana", (x): x is string => typeof x === "string")),
        bukti: JSON.parse(kolom(b, "bukti", (x): x is string => typeof x === "string")),
      };
    } catch {
      throw rusak();
    }
  }

  /** Peta bagian → ID Cairn untuk satu epoch. */
  idEpoch(id: string, epoch: number): Record<string, string> {
    if (!bulat(epoch)) throw tidakValid();
    const r: Record<string, string> = {};
    for (const b of this.db
      .prepare("SELECT bagian, id FROM epoch_id WHERE permintaan = ? AND epoch = ? ORDER BY bagian")
      .all(this.nomorP(id), epoch) as Baris[]) {
      r[kolom(b, "bagian", cocok(RE_BAGIAN))] = kolom(b, "id", cocok(RE_ID_CAIRN));
    }
    return r;
  }

  // ── Ambang kuota mingguan runtime + audit (append-only) ────────────────────────────────────────

  /** Ambang tersimpan (persen 1..100); belum pernah diatur → `AMBANG_KUOTA_AWAL` (60). Baris rusak → `STATUS_RUSAK`. */
  ambangKuota(): number {
    const b = this.db.prepare("SELECT nilai FROM kuota_konfig WHERE kunci = 'ambang'").get() as
      | Baris
      | undefined;
    if (!b) return AMBANG_KUOTA_AWAL;
    return kolom(b, "nilai", (x): x is number => typeof x === "number" && bulat(x, 1) && x <= 100);
  }

  /**
   * Atur ambang tersimpan: bilangan bulat 1..`plafon` (plafon = root, `SENESCHAL_AMBANG_MINGGUAN_MAKS`), selain
   * itu `STATUS_MASUKAN_TIDAK_VALID` tanpa menulis. Satu transaksi: nilai + baris audit `ambang_diubah`
   * (lama, baru, uid peer) sekaligus; nilai sama = tak ada perubahan, tak ada audit.
   */
  aturAmbangKuota(x: { baru: number; plafon: number; peerUid: number | null }): {
    lama: number;
    baru: number;
  } {
    if (
      !bulat(x?.plafon, 1) ||
      x.plafon > 100 ||
      !bulat(x.baru, 1) ||
      x.baru > x.plafon ||
      (x.peerUid !== null && !bulat(x.peerUid))
    )
      throw tidakValid();
    const { baru, peerUid } = x;
    return this.transaksi(() => {
      const lama = this.ambangKuota();
      if (lama === baru) return { lama, baru };
      const kini = this.jam();
      this.db
        .prepare(
          "INSERT INTO kuota_konfig (kunci, nilai, diubah_ms) VALUES ('ambang', ?, ?) ON CONFLICT(kunci) DO UPDATE SET nilai = excluded.nilai, diubah_ms = excluded.diubah_ms",
        )
        .run(baru, kini);
      this.db
        .prepare(
          "INSERT INTO audit_kuota (waktu_ms, kejadian, lama, baru, peer_uid) VALUES (?, 'ambang_diubah', ?, ?, ?)",
        )
        .run(kini, lama, baru, peerUid);
      return { lama, baru };
    });
  }

  /** Tambah satu baris audit kuota (hanya-tambah). Nilai di luar bentuk → `STATUS_MASUKAN_TIDAK_VALID`. */
  catatAuditKuota(x: {
    kejadian: KejadianAuditKuota;
    lama?: number;
    baru?: number;
    utilisasi?: number;
    jumlah?: number;
    /** `henti_plafon`: unit yang GAGAL dihentikan (`jumlah` = yang berhasil). */
    gagal?: number;
    sebab?: string;
    peerUid?: number;
  }): void {
    const angka = (v: unknown) => v === undefined || (typeof v === "number" && Number.isFinite(v));
    if (
      !(KEJADIAN_AUDIT_KUOTA as readonly unknown[]).includes(x?.kejadian) ||
      !angka(x.lama) ||
      !angka(x.baru) ||
      !angka(x.utilisasi) ||
      !(x.jumlah === undefined || bulat(x.jumlah)) ||
      !(x.gagal === undefined || bulat(x.gagal)) ||
      !(x.peerUid === undefined || bulat(x.peerUid)) ||
      !(
        x.sebab === undefined ||
        (typeof x.sebab === "string" && /^[A-Za-z0-9_.:-]{1,64}$/.test(x.sebab))
      )
    )
      throw tidakValid();
    this.db
      .prepare(
        "INSERT INTO audit_kuota (waktu_ms, kejadian, lama, baru, utilisasi, jumlah, gagal, peer_uid, sebab) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        this.jam(),
        x.kejadian,
        x.lama ?? null,
        x.baru ?? null,
        x.utilisasi ?? null,
        x.jumlah ?? null,
        x.gagal ?? null,
        x.peerUid ?? null,
        x.sebab ?? null,
      );
  }

  /**
   * Jeda ambang yang tersimpan (bertahan lintas restart), atau `null`. Memuat BACAAN saat masuk/jendela terakhir
   * (utilisasi persen + `dibaca` ms jam egress) agar tampilan tetap sah walau `7d.json` hilang (`/run` tmpfs: reboot).
   * Baris rusak → `STATUS_RUSAK`.
   */
  jedaAmbangKuota(): {
    resetsAtS: number;
    ambangMasuk: number;
    utilisasi: number;
    dibacaMs: number;
  } | null {
    const b = this.db
      .prepare(
        "SELECT resets_at_s, ambang_masuk, utilisasi, dibaca_ms FROM kuota_jeda WHERE id = 1",
      )
      .get() as Baris | undefined;
    if (!b) return null;
    return {
      resetsAtS: kolom(b, "resets_at_s", nomorPositif),
      ambangMasuk: kolom(
        b,
        "ambang_masuk",
        (x): x is number => typeof x === "number" && bulat(x, 1) && x <= 100,
      ),
      utilisasi: kolom(
        b,
        "utilisasi",
        (x): x is number => typeof x === "number" && x >= 0 && x <= 150,
      ),
      dibacaMs: kolom(b, "dibaca_ms", nomorPositif),
    };
  }

  private jedaSah(x: {
    resetsAtS: number;
    ambangMasuk: number;
    utilisasi: number;
    dibacaMs: number;
  }): boolean {
    return (
      bulat(x?.resetsAtS, 1) &&
      bulat(x.ambangMasuk, 1) &&
      x.ambangMasuk <= 100 &&
      Number.isFinite(x.utilisasi) &&
      x.utilisasi >= 0 &&
      x.utilisasi <= 150 &&
      bulat(x.dibacaMs, 1)
    );
  }

  /**
   * Masuk jeda ambang: baris jeda (+ bacaan saat masuk) + audit `masuk_ambang` dalam SATU transaksi (tak ada jeda
   * tanpa audit, tak ada audit ganda sesudah restart karena keadaan dimuat dari sini).
   */
  masukJedaAmbangKuota(x: {
    resetsAtS: number;
    ambangMasuk: number;
    utilisasi: number;
    dibacaMs: number;
  }): void {
    if (!this.jedaSah(x)) throw tidakValid();
    this.transaksi(() => {
      const kini = this.jam();
      this.db
        .prepare(
          "INSERT INTO kuota_jeda (id, resets_at_s, ambang_masuk, utilisasi, dibaca_ms, sejak_ms) VALUES (1, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET resets_at_s = excluded.resets_at_s, ambang_masuk = excluded.ambang_masuk, utilisasi = excluded.utilisasi, dibaca_ms = excluded.dibaca_ms, sejak_ms = excluded.sejak_ms",
        )
        .run(x.resetsAtS, x.ambangMasuk, x.utilisasi, x.dibacaMs, kini);
      this.db
        .prepare(
          "INSERT INTO audit_kuota (waktu_ms, kejadian, baru, utilisasi) VALUES (?, 'masuk_ambang', ?, ?)",
        )
        .run(kini, x.ambangMasuk, x.utilisasi);
    });
  }

  /** Jendela baru sesudah reset (bacaan masih ≥ ambang): perbarui jeda + bacaan, tanpa audit. */
  perbaruiJedaAmbangKuota(x: {
    resetsAtS: number;
    ambangMasuk: number;
    utilisasi: number;
    dibacaMs: number;
  }): void {
    if (!this.jedaSah(x)) throw tidakValid();
    this.db
      .prepare(
        "UPDATE kuota_jeda SET resets_at_s = ?, ambang_masuk = ?, utilisasi = ?, dibaca_ms = ? WHERE id = 1",
      )
      .run(x.resetsAtS, x.ambangMasuk, x.utilisasi, x.dibacaMs);
  }

  /** Keluar jeda ambang: hapus baris + audit `keluar_ambang` dalam SATU transaksi. */
  keluarJedaAmbangKuota(x: { utilisasi: number; ambang: number; sebab: string }): void {
    if (
      !Number.isFinite(x?.utilisasi) ||
      !bulat(x.ambang, 1) ||
      !/^[A-Za-z0-9_.:-]{1,64}$/.test(x.sebab)
    )
      throw tidakValid();
    this.transaksi(() => {
      this.db.prepare("DELETE FROM kuota_jeda WHERE id = 1").run();
      this.db
        .prepare(
          "INSERT INTO audit_kuota (waktu_ms, kejadian, baru, utilisasi, sebab) VALUES (?, 'keluar_ambang', ?, ?, ?)",
        )
        .run(this.jam(), x.ambang, x.utilisasi, x.sebab);
    });
  }

  /** Status `tak_terbaca` yang SUDAH diaudit (bertahan lintas restart, agar tak diaudit ulang tiap restart). */
  takTerbacaKuota(): boolean {
    return (
      this.db.prepare("SELECT 1 AS a FROM kuota_konfig WHERE kunci = 'tak_terbaca'").get() !==
      undefined
    );
  }

  /** Catat peralihan tak_terbaca: penanda + audit `tak_terbaca_masuk`/`keluar` dalam SATU transaksi. */
  aturTakTerbacaKuota(x: { nilai: boolean; sebab: string }): void {
    if (typeof x?.nilai !== "boolean" || !/^[A-Za-z0-9_.:-]{1,64}$/.test(x.sebab))
      throw tidakValid();
    this.transaksi(() => {
      const kini = this.jam();
      if (x.nilai)
        this.db
          .prepare(
            "INSERT INTO kuota_konfig (kunci, nilai, diubah_ms) VALUES ('tak_terbaca', 1, ?) ON CONFLICT(kunci) DO UPDATE SET diubah_ms = excluded.diubah_ms",
          )
          .run(kini);
      else this.db.prepare("DELETE FROM kuota_konfig WHERE kunci = 'tak_terbaca'").run();
      this.db
        .prepare("INSERT INTO audit_kuota (waktu_ms, kejadian, sebab) VALUES (?, ?, ?)")
        .run(kini, x.nilai ? "tak_terbaca_masuk" : "tak_terbaca_keluar", x.sebab);
    });
  }

  /** Baris audit kuota TERBARU dulu (≤ `batas`, 1..1000). */
  daftarAuditKuota(batas: number): {
    id: number;
    waktuMs: number;
    kejadian: KejadianAuditKuota;
    lama: number | null;
    baru: number | null;
    utilisasi: number | null;
    jumlah: number | null;
    gagal: number | null;
    peerUid: number | null;
    sebab: string | null;
  }[] {
    if (!bulat(batas, 1) || batas > 1000) throw tidakValid();
    const lebihNull = (x: unknown): x is number | null => x === null || typeof x === "number";
    return (
      this.db.prepare("SELECT * FROM audit_kuota ORDER BY id DESC LIMIT ?").all(batas) as Baris[]
    ).map((b) => ({
      id: kolom(b, "id", nomorPositif),
      waktuMs: kolom(b, "waktu_ms", nomor),
      kejadian: kolom(b, "kejadian", (x): x is KejadianAuditKuota =>
        (KEJADIAN_AUDIT_KUOTA as readonly unknown[]).includes(x),
      ),
      lama: kolom(b, "lama", lebihNull),
      baru: kolom(b, "baru", lebihNull),
      utilisasi: kolom(b, "utilisasi", lebihNull),
      jumlah: kolom(b, "jumlah", lebihNull),
      gagal: kolom(b, "gagal", lebihNull),
      peerUid: kolom(b, "peer_uid", lebihNull),
      sebab: kolom(b, "sebab", (x): x is string | null => x === null || typeof x === "string"),
    }));
  }
}
