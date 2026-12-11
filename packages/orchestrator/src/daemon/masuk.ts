import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { Alarm } from "../antrean/proses.js";
import {
  type HasilRekonsiliasi,
  type KonfigRekonsiliasi,
  rekonsiliasiAntrean,
} from "../antrean/rekonsiliasi.js";
import { repoDikenal } from "../gerbang/sensitif.js";
import { type KunciInstans, kunciInstansDaemon } from "../pemulihan/instans.js";
import {
  alarmStatusBaru,
  bukaStatusDaemon,
  type HasilRekonsiliasiStart,
  type KonfigRekonsiliasiStart,
  rekonsiliasiStart,
} from "../pemulihan/start.js";
import { alarmJournal } from "./pwa.js";
import type { StatusDaemon } from "./status.js";

/**
 * Titik masuk daemon `seneschal daemon --status-dir <dir>` (M5a2 → M5b; unit `deploy/systemd/seneschal.service`).
 * Modul ini: konfigurasi non-rahasia (argv + `Environment=` drop-in root), kredensial HANYA dari
 * `$CREDENTIALS_DIRECTORY` (LoadCredential), dan siklus hidup daemon dengan urutan start #98 (`mulaiDaemon`).
 * Perakitan komponen produksi (`SiklusDaemon`, server PWA/jembatan) disuntik lewat `rakit`.
 */

export type KodeGalatDaemon =
  | "KONFIG_DAEMON_TIDAK_VALID"
  | "KREDENSIAL_TIDAK_VALID"
  /** Variabel rahasia/penagihan ada di env proses daemon: tolak start (rahasia HANYA lewat credential). */
  | "RAHASIA_DI_ENV"
  /** Perakitan produksi belum tersedia (ruang spool produksi rev/plan, Z18): daemon tak menyala. */
  | "PERAKITAN_BELUM_ADA"
  /** Spool/unit systemd per slot tak lengkap (M5b-5): daemon tak menyala setengah jadi. */
  | "PERAKITAN_TIDAK_LENGKAP"
  /** Sinyal henti datang selama start: yang sudah diambil dilepas, tanpa server/timer (keluar 0). */
  | "DAEMON_DIHENTIKAN_SAAT_START";

export class GalatDaemon extends Error {
  constructor(
    readonly kode: KodeGalatDaemon,
    pesan: string,
  ) {
    super(pesan);
    this.name = "GalatDaemon";
  }
}

/** Nama credential unit `seneschal.service` (#101): `LoadCredential=<nama>:/etc/seneschal/<nama>`. */
export const NAMA_KREDENSIAL = ["github-token", "cairn-agent-token", "cairn-system-token"] as const;
export type NamaKredensial = (typeof NAMA_KREDENSIAL)[number];
const MAKS_KREDENSIAL = 4096;
/** `$CREDENTIALS_DIRECTORY` systemd (`LoadCredential=`): `/run/credentials/<unit>`. */
export const AWALAN_KREDENSIAL = "/run/credentials/";
const RE_TOKEN = /^[A-Za-z0-9._~+/=:-]{8,2048}$/;

/**
 * Baca SATU credential dari `$CREDENTIALS_DIRECTORY/<nama>`: direktori absolut, berkas biasa (tanpa
 * symlink, `O_NOFOLLOW`), ≤ 4 KiB, satu baris karakter token aman (newline akhir dibuang). Tak pernah dari
 * env/argv; isi tak pernah masuk pesan galat.
 */
export function bacaKredensial(
  env: Readonly<Record<string, string | undefined>>,
  nama: NamaKredensial,
  /** Awalan wajib `CREDENTIALS_DIRECTORY` (systemd: `/run/credentials/<unit>`); tes menggantinya. */
  awalan = AWALAN_KREDENSIAL,
  uidProses: number | undefined = process.getuid?.(),
): string {
  const dir = env.CREDENTIALS_DIRECTORY;
  if (!(NAMA_KREDENSIAL as readonly string[]).includes(nama))
    throw new GalatDaemon("KREDENSIAL_TIDAK_VALID", "nama credential tidak dikenal");
  if (typeof dir !== "string" || !isAbsolute(dir) || !dir.startsWith(awalan))
    throw new GalatDaemon(
      "KREDENSIAL_TIDAK_VALID",
      "CREDENTIALS_DIRECTORY tidak ada/tidak absolut/bukan milik systemd",
    );
  let fd: number;
  try {
    fd = openSync(join(dir, nama), constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new GalatDaemon("KREDENSIAL_TIDAK_VALID", `credential ${nama} tak terbaca`);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size < 1 || st.size > MAKS_KREDENSIAL)
      throw new GalatDaemon("KREDENSIAL_TIDAK_VALID", `credential ${nama} bukan berkas token`);
    // Pemilik root (systemd) atau uid daemon; tanpa akses "lain" (bentuk nyata di VPS dicatat M5b-3).
    if ((st.uid !== 0 && st.uid !== uidProses) || (st.mode & 0o007) !== 0)
      throw new GalatDaemon("KREDENSIAL_TIDAK_VALID", `credential ${nama} pemilik/izin salah`);
    const buf = Buffer.alloc(st.size);
    let n = 0;
    while (n < buf.length) {
      const r = readSync(fd, buf, n, buf.length - n, n);
      if (r === 0) break;
      n += r;
    }
    const isi = buf
      .subarray(0, n)
      .toString("utf8")
      .replace(/\r?\n$/, "");
    if (!RE_TOKEN.test(isi))
      throw new GalatDaemon("KREDENSIAL_TIDAK_VALID", `credential ${nama} berbentuk salah`);
    return isi;
  } finally {
    closeSync(fd);
  }
}

/**
 * Variabel yang TAK boleh ada di env daemon (rahasia lewat env, atau pemindah autentikasi/tagihan ke API
 * berbayar). Unit sudah `UnsetEnvironment=` sebagian; daemon menolak start bila tetap ada (lapis kedua).
 */
export const ENV_TERLARANG = Object.freeze([
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "CAIRN_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
] as const);

/** Awalan terlarang (selaras README penagihan): semua `ANTHROPIC_*` dan `CLAUDE_CODE_*`. */
export const AWALAN_ENV_TERLARANG = Object.freeze(["ANTHROPIC_", "CLAUDE_CODE_"] as const);

export function periksaEnvDaemon(env: Readonly<Record<string, string | undefined>>): void {
  const ada = Object.keys(env)
    .filter(
      (k) =>
        env[k] !== undefined &&
        ((ENV_TERLARANG as readonly string[]).includes(k) ||
          AWALAN_ENV_TERLARANG.some((a) => k.startsWith(a))),
    )
    .sort();
  if (ada.length > 0)
    throw new GalatDaemon("RAHASIA_DI_ENV", `variabel terlarang di env daemon: ${ada.join(",")}`);
}

export interface KonfigDaemon {
  /** Direktori status (§6.2): `daemon.lock`, SQLite, `jeda.json`, `harian*.json`, `gh/`, `xdg/`. */
  statusDir: string;
  /** Repo yang dikelola (satu repo per instans siklus kini; K5 = repo terdaftar `repoDikenal`). */
  repo: string;
  /** Proyek Cairn `PRJ-n` repo itu. */
  project: string;
  /** URL Cairn: hanya `http://127.0.0.1:<port>`. */
  cairnUrl: string;
  /** Jeda antar `langkah()` (ms) sesudah langkah sebelumnya SELESAI. */
  intervalMs: number;
  /** Batas tunggu langkah yang sedang berjalan saat henti (< `TimeoutStopSec` 600 dtk unit). */
  batasHentiMs: number;
}

const RE_PROJECT = /^PRJ-[1-9][0-9]{0,8}$/;
/** Hanya `127.0.0.1` (bukan `localhost`: resolusi nama bisa ke ::1 atau berubah lewat /etc/hosts). */
const RE_CAIRN = /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/;
const bulatDalam = (s: string | undefined, min: number, maks: number, bawaan: number) => {
  if (s === undefined) return bawaan;
  if (!/^[1-9][0-9]{0,6}$/.test(s)) return Number.NaN;
  const n = Number(s);
  return n >= min && n <= maks ? n : Number.NaN;
};

/**
 * Konfigurasi non-rahasia: `--status-dir <dir>` (argv, satu-satunya opsi) + env drop-in root
 * (`SENESCHAL_REPO`, `SENESCHAL_PROJECT`, `SENESCHAL_CAIRN_URL` bawaan `http://127.0.0.1:7420`,
 * `SENESCHAL_INTERVAL_DETIK` bawaan 30 [5..3600], `SENESCHAL_HENTI_DETIK` bawaan 540 [1..590]).
 * Tak sah → `KONFIG_DAEMON_TIDAK_VALID` (tak ditebak).
 */
export function uraiKonfigDaemon(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): KonfigDaemon {
  const salah = (pesan: string) => new GalatDaemon("KONFIG_DAEMON_TIDAK_VALID", pesan);
  if (argv.length !== 2 || argv[0] !== "--status-dir")
    throw salah("pemakaian: daemon --status-dir <dir>");
  const statusDir = argv[1] as string;
  if (!isAbsolute(statusDir) || statusDir.includes("\0")) throw salah("--status-dir wajib absolut");
  const repo = env.SENESCHAL_REPO ?? "";
  if (!repoDikenal(repo)) throw salah("SENESCHAL_REPO bukan repo terdaftar");
  const project = env.SENESCHAL_PROJECT ?? "";
  if (!RE_PROJECT.test(project)) throw salah("SENESCHAL_PROJECT bukan PRJ-n");
  const cairnUrl = env.SENESCHAL_CAIRN_URL ?? "http://127.0.0.1:7420";
  if (!RE_CAIRN.test(cairnUrl)) throw salah("SENESCHAL_CAIRN_URL hanya loopback http");
  const intervalMs = bulatDalam(env.SENESCHAL_INTERVAL_DETIK, 5, 3600, 30) * 1000;
  const batasHentiMs = bulatDalam(env.SENESCHAL_HENTI_DETIK, 1, 590, 540) * 1000;
  if (!Number.isSafeInteger(intervalMs) || !Number.isSafeInteger(batasHentiMs))
    throw salah("SENESCHAL_INTERVAL_DETIK/SENESCHAL_HENTI_DETIK di luar rentang");
  return { statusDir, repo, project, cairnUrl, intervalMs, batasHentiMs };
}

/**
 * Env tambahan proses `gh` (unit: HOME `/nonexistent`, `ProtectHome=yes`; `KlienGh` membangun env dari
 * nol): token dari credential + konfigurasi/cache di bawah direktori status (deploy README "gh/git tanpa HOME").
 */
export function envGhDaemon(statusDir: string, tokenGithub: string): Record<string, string> {
  return {
    GH_TOKEN: tokenGithub,
    GH_CONFIG_DIR: join(statusDir, "gh"),
    XDG_CONFIG_HOME: join(statusDir, "xdg", "config"),
    XDG_CACHE_HOME: join(statusDir, "xdg", "cache"),
  };
}

/** Siklus yang dijalankan timer (`SiklusDaemon`): `langkah()` tak pernah tumpang tindih (#90 W1). */
export interface SiklusTimer {
  langkah(): Promise<void>;
}

export interface Rakitan {
  siklus: SiklusTimer;
  /** Satu konfigurasi rekonsiliasi per repo yang dikelola (langkah 4 dan 6). */
  rekonsiliasi: readonly KonfigRekonsiliasi[];
  /** Langkah 5: nyalakan server PWA/jembatan; kembalian = penghenti. */
  mulaiServer?: () => Promise<() => Promise<void>>;
}

export interface OpsiDaemon {
  dir: string;
  repo: readonly string[];
  alarm: Alarm;
  intervalMs: number;
  /** Anggaran TOTAL henti (langkah berjalan + rekonsiliasi latar + server), di bawah `TimeoutStopSec` 600. */
  batasHentiMs: number;
  /** Perakitan komponen sesudah status terbuka (status dipakai siklus, harapan/catatan antrean). */
  rakit(status: StatusDaemon): Promise<Rakitan>;
  catat?: (k: Record<string, unknown>) => void;
  /**
   * Sinyal henti (SIGTERM/SIGINT/SIGHUP) yang datang SELAMA start: diperiksa sesudah tiap langkah 1–4; abort
   * → yang sudah diambil dilepas, `GalatDaemon` `DAEMON_DIHENTIKAN_SAAT_START`, tanpa server/timer.
   */
  sinyal?: AbortSignal;
  /** Galat yang tak bisa dipulihkan di jalan timer (mis. penjadwal timer melempar): pemanggil keluar non-nol. */
  padaGalatFatal?: (e: unknown) => void;
  /** Titik injeksi tes (bawaan: implementasi produksi). */
  kunci?: (dir: string) => KunciInstans;
  bukaStatus?: (dir: string) => Promise<StatusDaemon>;
  rekonsiliasiSekali?: (k: KonfigRekonsiliasi) => Promise<HasilRekonsiliasi[]>;
  rekonsiliasiLatar?: (k: KonfigRekonsiliasiStart) => Promise<HasilRekonsiliasiStart>;
  jadwal?: (f: () => void, ms: number) => { batal(): void };
}

export interface DaemonBerjalan {
  /**
   * Henti (SIGTERM): timer berhenti, rekonsiliasi latar di-abort, lalu langkah berjalan + latar + server
   * ditunggu dalam SATU anggaran `batasHentiMs`. `bersih: true` → status ditutup dan kunci instans dilepas.
   * `bersih: false` (anggaran habis) → status/kunci TIDAK dilepas selagi kerja mungkin masih berjalan: proses
   * wajib keluar (non-nol) dan kernel melepas kunci saat proses mati (#98 satu-instans). Idempoten.
   */
  henti(): Promise<{ bersih: boolean }>;
  /** Rekonsiliasi start di latar (langkah 6); selesai/galat sudah dicatat. */
  latar: Promise<void>;
}

const jadwalBawaan = (f: () => void, ms: number) => {
  const t = setTimeout(f, ms);
  return { batal: () => clearTimeout(t) };
};

/** Tidur yang batal (melempar) saat `sinyal` abort: rekonsiliasi latar berhenti di jeda berikutnya. */
const tidurBatal =
  (sinyal: AbortSignal, jadwal: NonNullable<OpsiDaemon["jadwal"]>) =>
  (ms: number): Promise<void> =>
    new Promise((ok, gagal) => {
      if (sinyal.aborted) return gagal(new GalatDaemon("DAEMON_DIHENTIKAN_SAAT_START", "henti"));
      const t = jadwal(() => {
        sinyal.removeEventListener("abort", batal);
        ok();
      }, ms);
      const batal = () => {
        t.batal();
        gagal(new GalatDaemon("DAEMON_DIHENTIKAN_SAAT_START", "henti"));
      };
      sinyal.addEventListener("abort", batal, { once: true });
    });

/**
 * Siklus hidup daemon dengan urutan start WAJIB #98 (`pemulihan/start.ts`):
 * 1. `kunciInstansDaemon` (DAEMON_SUDAH_BERJALAN → lempar, tak ada yang disentuh);
 * 2. `bukaStatusDaemon` (backoff saat SQLite sibuk);
 * 3. `alarmStatusBaru` (instalasi pertama / status hilang);
 * 4. SATU putaran `rekonsiliasiAntrean` per repo, di-await. **Keputusan**: galatnya DITELAN (dicatat
 *    `rekonsiliasi_start_galat`), bukan keluar: langkah 6 mengulang rekonsiliasi yang sama sampai tuntas atau
 *    batas lease, lalu alarm; daemon yang keluar di sini hanya akan di-restart systemd dengan galat sama;
 * 5. server (PWA/jembatan) lalu timer: `langkah()` pertama segera, berikutnya `intervalMs` SESUDAH langkah
 *    sebelumnya selesai (satu langkah pada satu waktu); galat langkah (juga lemparan sinkron) dicatat, timer
 *    jalan terus; penjadwal timer yang melempar = fatal (`padaGalatFatal`);
 * 6. `rekonsiliasiStart` di LATAR (tak di-await sebelum 5; abort saat henti); `tuntas: false` → alarm.
 * Jeda: daemon tak mengubah `jeda.json`; tanpa berkas itu (instalasi baru) penjadwal TERJEDA (§6.2) sampai
 * pemilik `lanjut`. Galat/sinyal di langkah 1–5 → semua yang sudah diambil dilepas lalu galat dilempar.
 */
export async function mulaiDaemon(o: OpsiDaemon): Promise<DaemonBerjalan> {
  const catat = (k: Record<string, unknown>) => {
    try {
      o.catat?.(k);
    } catch {}
  };
  const jadwal = o.jadwal ?? jadwalBawaan;
  const cekSinyal = () => {
    if (o.sinyal?.aborted)
      throw new GalatDaemon("DAEMON_DIHENTIKAN_SAAT_START", "sinyal henti selama start");
  };
  cekSinyal();
  const kunci = (o.kunci ?? kunciInstansDaemon)(o.dir);
  let status: StatusDaemon | undefined;
  let hentiServer: (() => Promise<void>) | undefined;
  try {
    status = await (o.bukaStatus ?? ((dir) => bukaStatusDaemon({ dir })))(o.dir);
    cekSinyal();
    const a = await alarmStatusBaru(status, o.dir, o.repo, o.alarm);
    if (a.perlu) catat({ kejadian: "status_baru", ...a });
    cekSinyal();
    const r = await o.rakit(status);
    // Susulan #107 S2: sinyal selama rakit → server tak sempat menyala (juga bila tanpa rekonsiliasi).
    cekSinyal();
    for (const k of r.rekonsiliasi) {
      try {
        const h = await (o.rekonsiliasiSekali ?? rekonsiliasiAntrean)(k);
        catat({ kejadian: "rekonsiliasi_start", repo: k.repo, hasil: h.length });
      } catch (e) {
        catat({ kejadian: "rekonsiliasi_start_galat", repo: k.repo, kode: kodeDari(e) });
      }
      cekSinyal();
    }
    if (r.mulaiServer) hentiServer = await r.mulaiServer();
    cekSinyal();
    // Langkah 5: timer satu-langkah-pada-satu-waktu.
    let berhenti = false;
    let berjalan: Promise<void> | undefined;
    let timer: { batal(): void } | undefined;
    const jadwalkan = (ms: number) => {
      try {
        timer = jadwal(putar, ms);
      } catch (e) {
        // Tanpa timer daemon hidup tapi tak bekerja: fatal, bukan diam.
        catat({ kejadian: "timer_galat", kode: kodeDari(e) });
        o.padaGalatFatal?.(e);
      }
    };
    const putar = () => {
      timer = undefined;
      if (berhenti) return;
      berjalan = Promise.resolve()
        .then(() => r.siklus.langkah()) // lemparan sinkron ikut jadi penolakan
        .catch((e) => catat({ kejadian: "langkah_galat", kode: kodeDari(e) }))
        .finally(() => {
          berjalan = undefined;
          if (!berhenti) jadwalkan(o.intervalMs);
        });
    };
    jadwalkan(0);
    // Langkah 6: rekonsiliasi start di latar (abort saat henti: berhenti di jeda berikutnya).
    const latarBatal = new AbortController();
    const latar = (async () => {
      for (const k of r.rekonsiliasi) {
        if (latarBatal.signal.aborted) return;
        try {
          const h = await (o.rekonsiliasiLatar ?? rekonsiliasiStart)({
            ...k,
            tidur: tidurBatal(latarBatal.signal, jadwal),
          });
          if (!h.tuntas) {
            catat({ kejadian: "rekonsiliasi_latar_belum_tuntas", repo: k.repo });
            await o.alarm
              .kirim({ repo: k.repo, task: "-", kode: "REKONSILIASI_START", pascaMerge: false })
              .catch(() => {});
          }
        } catch (e) {
          catat({ kejadian: "rekonsiliasi_latar_galat", repo: k.repo, kode: kodeDari(e) });
        }
      }
    })();
    const st = status;
    let henti: Promise<{ bersih: boolean }> | undefined;
    return {
      latar,
      henti() {
        henti ??= (async () => {
          berhenti = true;
          timer?.batal();
          latarBatal.abort();
          // SATU anggaran untuk semuanya (langkah, latar, server): total < TimeoutStopSec.
          let habis = false;
          const anggaran = new Promise<"habis">((ok) => {
            jadwal(() => {
              habis = true;
              ok("habis");
            }, o.batasHentiMs);
          });
          const tunggu = async (p: Promise<unknown> | undefined) => {
            if (!p || habis) return;
            await Promise.race([
              p.then(
                () => undefined,
                () => undefined,
              ),
              anggaran,
            ]);
          };
          await tunggu(berjalan);
          await tunggu(latar);
          await tunggu(hentiServer?.());
          if (habis) {
            // Kerja mungkin masih berjalan: JANGAN tutup status/lepas kunci; pemanggil keluar non-nol dan
            // kernel melepas kunci saat proses mati (tak ada jendela dua instans).
            catat({ kejadian: "henti_tidak_bersih" });
            return { bersih: false };
          }
          try {
            st.tutup();
          } catch {}
          kunci.lepas();
          catat({ kejadian: "daemon_berhenti" });
          return { bersih: true };
        })();
        return henti;
      },
    };
  } catch (e) {
    await hentiServer?.().catch(() => {});
    try {
      status?.tutup();
    } catch {}
    kunci.lepas();
    throw e;
  }
}

const kodeDari = (e: unknown) =>
  typeof (e as { kode?: unknown })?.kode === "string" ? (e as { kode: string }).kode : "GALAT";

/** Token daemon dari credential (tak pernah dicatat). */
export interface KredensialDaemon {
  github: string;
  cairnAgent: string;
  cairnSystem: string;
}

/**
 * Penyiap perakitan produksi: dipanggil SEBELUM kunci/status diambil, jadi konfigurasi yang belum bisa
 * dirakit gagal tanpa menyentuh apa pun. Kembalian = `rakit(status)` untuk `mulaiDaemon`.
 */
export type SiapkanPerakitan = (
  k: KonfigDaemon,
  kredensial: KredensialDaemon,
  /** Env non-rahasia (konfigurasi khusus perakitan) dan journal daemon. */
  alat?: {
    env: Readonly<Record<string, string | undefined>>;
    catat: (k: Record<string, unknown>) => void;
  },
) => (status: StatusDaemon) => Promise<Rakitan>;

/**
 * Bawaan sampai perakitan produksi ada: ruang spool produksi rev/plan butuh jalur clone host ≠ jalur sesi
 * (Z18) dan pendaftaran peluncur systemd per slot. Gagal-tertutup: daemon TIDAK menyala setengah jadi.
 */
export const perakitanBelumAda: SiapkanPerakitan = () => {
  throw new GalatDaemon(
    "PERAKITAN_BELUM_ADA",
    "perakitan produksi (ruang spool, peluncur systemd) belum tersedia",
  );
};

export interface IoDaemon {
  env: Readonly<Record<string, string | undefined>>;
  /** Journal (stderr): satu baris JSON per kejadian; rahasia tak pernah ditulis. */
  galat(teks: string): void;
  /** Sinyal pertama (SIGTERM/SIGINT/SIGHUP) → henti; juga selama start. */
  sinyal?: AbortSignal;
}

/** Permukaan `process` untuk penangan galat global (disuntik tes). */
export interface ProsesDaemon {
  on(ev: "unhandledRejection" | "uncaughtException", f: (e: unknown) => void): unknown;
  off(ev: "unhandledRejection" | "uncaughtException", f: (e: unknown) => void): unknown;
  exit(kode: number): never | undefined;
}

/** Kode keluar galat global / fatal (EX_SOFTWARE): bukan 0/1/2 biasa, mudah dibedakan di journal. */
export const KELUAR_GALAT_GLOBAL = 70;

/**
 * `seneschal daemon --status-dir <dir>`. Kode keluar: 0 henti bersih (juga sinyal selama start), 1 galat
 * start / henti tak bersih (anggaran habis), 2 konfigurasi salah pakai, 70 galat global (`unhandledRejection`/
 * `uncaughtException`, ditulis SATU baris `{kejadian:"daemon_galat_global", kode}` tanpa pesan/stack) atau
 * galat timer fatal. Susulan #107 C1: **13** = keluaran Node sendiri bila event loop kosong selagi
 * top-level await bin belum selesai, mis. `langkah()` menunggu janji yang tak pernah selesai TANPA I/O/timer
 * yang hidup (timer henti memakai `setTimeout` biasa, jadi selama henti hal ini tak terjadi); systemd
 * memperlakukannya sebagai gagal (`Restart=on-failure`). Urutan: env tanpa rahasia → konfigurasi → credential → penyiap perakitan → `mulaiDaemon`
 * (sinyal diteruskan) → tunggu sinyal/fatal → `henti()`. Bin WAJIB `process.exit` dengan kode ini.
 */
export async function jalankanDaemonCli(
  argv: readonly string[],
  io: IoDaemon,
  siapkan: SiapkanPerakitan = perakitanBelumAda,
  opsi: Partial<Pick<OpsiDaemon, "kunci" | "bukaStatus" | "jadwal">> & {
    proses?: ProsesDaemon;
    awalanKredensial?: string;
  } = {},
): Promise<number> {
  const { proses = process as unknown as ProsesDaemon, awalanKredensial, ...opsiDaemon } = opsi;
  const tulis = (k: Record<string, unknown>) =>
    io.galat(`${JSON.stringify({ waktu: new Date().toISOString(), ...k })}\n`);
  // W2: galat yang lolos dari mana pun = satu baris JSON berkode (tanpa pesan/stack) + keluar 70.
  const global = (e: unknown) => {
    try {
      tulis({ kejadian: "daemon_galat_global", kode: kodeDari(e) });
    } finally {
      proses.exit(KELUAR_GALAT_GLOBAL);
    }
  };
  proses.on("unhandledRejection", global);
  proses.on("uncaughtException", global);
  try {
    periksaEnvDaemon(io.env);
    const k = uraiKonfigDaemon(argv, io.env);
    const kredensial: KredensialDaemon = {
      github: bacaKredensial(io.env, "github-token", awalanKredensial),
      cairnAgent: bacaKredensial(io.env, "cairn-agent-token", awalanKredensial),
      cairnSystem: bacaKredensial(io.env, "cairn-system-token", awalanKredensial),
    };
    const rakit = siapkan(k, kredensial, { env: io.env, catat: tulis });
    let fatal: unknown;
    let adaFatal = false;
    let bangunkan = () => {};
    const d = await mulaiDaemon({
      dir: k.statusDir,
      repo: [k.repo],
      alarm: alarmJournal(tulis),
      intervalMs: k.intervalMs,
      batasHentiMs: k.batasHentiMs,
      rakit,
      catat: tulis,
      ...(io.sinyal && { sinyal: io.sinyal }),
      padaGalatFatal: (e) => {
        adaFatal = true;
        fatal = e;
        bangunkan();
      },
      ...opsiDaemon,
    });
    tulis({ kejadian: "daemon_mulai", repo: k.repo });
    await new Promise<void>((ok) => {
      bangunkan = ok;
      if (adaFatal || !io.sinyal || io.sinyal.aborted) return ok();
      io.sinyal.addEventListener("abort", () => ok(), { once: true });
    });
    const { bersih } = await d.henti();
    if (adaFatal) {
      tulis({ kejadian: "daemon_galat_global", kode: kodeDari(fatal) });
      return KELUAR_GALAT_GLOBAL;
    }
    return bersih ? 0 : 1;
  } catch (e) {
    const kode = kodeDari(e);
    if (kode === "DAEMON_DIHENTIKAN_SAAT_START") {
      tulis({ kejadian: "daemon_berhenti_saat_start" });
      return 0;
    }
    tulis({ kejadian: "daemon_gagal", kode_galat: kode === "GALAT" ? "GALAT_INTERNAL" : kode });
    return kode === "KONFIG_DAEMON_TIDAK_VALID" ? 2 : 1;
  } finally {
    proses.off("unhandledRejection", global);
    proses.off("uncaughtException", global);
  }
}
