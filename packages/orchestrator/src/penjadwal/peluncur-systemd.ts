import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { constants as konstantaOs } from "node:os";
import { isAbsolute, join } from "node:path";
import { EFFORT, RE_UUID } from "../argumen.js";
import type { HasilProses, Peluncur, SpesifikasiProses } from "../peluncur.js";
import {
  daftarkanPeluncurSandbox,
  type PeluncurSandbox,
  type SlotSandbox,
} from "../reviewer/sandbox.js";
import { GalatPenjadwal } from "./galat.js";
import { JENIS_SLOT, rekonstruksiSlot, SLOT, type Slot } from "./slot.js";
import {
  BATAS_SYSTEMCTL_JOB_MS,
  namaUnitSesi,
  type PelaksanaSystemctl,
  pelaksanaSystemctl,
  SumberUnitSystemd,
} from "./systemd.js";

/** Jalur host (MS1a, `deploy/lib/sesi-lib.mjs` `JALUR`). */
export const JALUR_SPOOL_BAWAAN = "/var/spool/seneschal";
export const JALUR_LOG_SESI_BAWAAN = "/var/log/seneschal/sesi";
/** Batas salinan stream satu giliran ke berkas runner (stream > ini = terpotong, giliran tak sah). */
export const MAKS_STREAM_GILIRAN = 64 * 1024 * 1024;
const MAKS_STATUS = 64 * 1024;
/** Batas prompt wrapper sesi (`MAKS.prompt`, 1 MiB): ditolak di sini dengan galat jelas, bukan gagal di unit. */
export const MAKS_PROMPT_GILIRAN = 1024 * 1024;
/** Peta nomor giliran per sesi dibatasi (entri tertua dibuang; wrapper hanya membedakan 1 vs > 1). */
const MAKS_PETA_GILIRAN = 1024;
/** Slot yang sedang menjalankan giliran di proses ini, lintas instans peluncur (mutex per slot). */
const slotSibuk = new Set<Slot>();
/** Slot sandbox yang sudah didaftarkan di proses ini (sekali per slot per proses). */
const sandboxTerdaftar = new Set<SlotSandbox>();
const RE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,63}$/;

export interface KonfigPeluncurSystemd {
  slot: Slot;
  spool?: string;
  logSesi?: string;
  /** Untuk tes: dipakai untuk SEMUA verb. Bawaan: kueri 30 dtk, `start`/`stop` `BATAS_SYSTEMCTL_JOB_MS`. */
  systemctl?: PelaksanaSystemctl;
  /** Interval polling status unit (bawaan 500 ms). */
  pollMs?: number;
  /** Jam (ms) untuk batas waktu; disuntik tes. */
  jam?: () => number;
  /**
   * Peluncur PROBE kuota (hanya slot `plan`): parameter.json berjenis `probe` dengan model/effort/giliran terkunci
   * (`MODEL_PROBE`/`EFFORT_PROBE`), prompt wajib persis `PROMPT_PROBE`, dan sesudah giliran pohon sesi diakhiri
   * (`masuk/akhir` + start sekali lagi). Daemon tak menentukan prompt/model/flag; yang berlaku = wrapper root.
   */
  probe?: true;
}

/** Model/effort/prompt probe kuota. HARUS sama dengan `deploy/lib/sesi-lib.mjs` (dijaga tes); wrapper root menegakkan. */
export const MODEL_PROBE = "haiku";
export const EFFORT_PROBE = "low";
export const PROMPT_PROBE = "Reply with the single word: ok";
/** Jenis berkas parameter untuk probe (bukan `JenisSlot`: tak pernah dijadwalkan sebagai sesi kerja). */
export const JENIS_PROBE = "probe";

interface ParameterGiliran {
  model: string;
  effort: string;
  sesi: string;
  baru: boolean;
  skema?: unknown;
}

/** Ambil nilai flag dari argv `bangunArgumen` (flag tetap, nilai tervalidasi ulang di sini dan di wrapper). */
function urai(argv: readonly string[]): ParameterGiliran {
  const nilai = (f: string) => {
    const i = argv.indexOf(f);
    return i >= 0 && argv.indexOf(f, i + 1) < 0 ? argv[i + 1] : undefined;
  };
  const model = nilai("--model");
  const effort = nilai("--effort");
  const baru = nilai("--session-id");
  const lanjut = nilai("--resume");
  const sesi = baru ?? lanjut;
  const skemaTeks = nilai("--json-schema");
  const sah =
    typeof model === "string" &&
    RE_MODEL.test(model) &&
    (EFFORT as readonly unknown[]).includes(effort) &&
    (baru === undefined) !== (lanjut === undefined) &&
    typeof sesi === "string" &&
    RE_UUID.test(sesi);
  if (!sah) throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "argv giliran tidak valid");
  let skema: unknown;
  if (skemaTeks !== undefined) {
    try {
      skema = JSON.parse(skemaTeks);
    } catch {
      throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "skema tidak valid");
    }
  }
  return { model, effort: effort as string, sesi, baru: baru !== undefined, skema };
}

/** argv probe: hanya `--session-id <uuid>`; model/effort/flag lain tetap (`MODEL_PROBE`, wrapper root). */
function uraiProbe(argv: readonly string[]): ParameterGiliran {
  const sesi = argv.length === 2 && argv[0] === "--session-id" ? argv[1] : undefined;
  if (typeof sesi !== "string" || !RE_UUID.test(sesi))
    throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "argv probe tidak valid");
  return { model: MODEL_PROBE, effort: EFFORT_PROBE, sesi, baru: true };
}

/**
 * Tulis atomik berkas milik daemon (0640, grup slot dibaca pra lewat chown): tmp `O_EXCL` bersufiks acak →
 * rename. Galat (mis. ENOSPC kuota) → tmp dihapus, sehingga tak ada sisa yang membuat giliran berikutnya gagal.
 */
function tulis(dir: string, nama: string, isi: string): void {
  const tmp = join(dir, `.${nama}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
  const fd = openSync(
    tmp,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o640,
  );
  try {
    try {
      const buf = Buffer.from(isi, "utf8");
      for (let o = 0; o < buf.length; ) o += writeSync(fd, buf, o);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, join(dir, nama));
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {}
    throw e;
  }
}

const ukuran = (path: string): number => {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      return st.isFile() ? st.size : 0;
    } finally {
      closeSync(fd);
    }
  } catch {
    return 0;
  }
};

/** Baca `[dari, dari + maks)` berkas (O_NOFOLLOW, berkas biasa); `null` bila tak terbaca. */
function bacaRentang(path: string, dari: number, maks: number): Buffer | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile()) return null;
    // Alokasi sebesar yang ada (bukan selalu `maks`): giliran biasa jauh di bawah 64 MiB.
    const ada = Math.max(0, Math.min(maks, st.size - dari));
    const buf = Buffer.alloc(ada);
    let n = 0;
    for (let r = 1; r > 0 && n < ada; n += r) r = readSync(fd, buf, n, ada - n, dari + n);
    return buf.subarray(0, n);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Nomor sinyal → nama (`SIGKILL`), untuk `ExecMainStatus` unit yang mati oleh sinyal. */
const NAMA_SINYAL = new Map<string, string>();
// Nama pertama per nomor menang (urutan os.constants: SIGABRT sebelum SIGIOT, SIGIO sebelum SIGPOLL).
for (const [nama, no] of Object.entries(konstantaOs.signals))
  if (!NAMA_SINYAL.has(String(no))) NAMA_SINYAL.set(String(no), nama);
/** Angka kanonik tanpa nol di depan (review #123: "00" tak boleh lolos sebagai 0). */
const ANGKA = /^(0|[1-9][0-9]{0,2})$/;

/**
 * Status giliran dari baris `<id>.status.jsonl` yang ditulis pasca (sumber tepercaya, deploy/README §pasca
 * butir 1, `barisStatus` deploy/lib/sesi-lib.mjs). Format NYATA (pilot M7: pembaca lama mengharapkan
 * `kotak.kode = "exited"` + status angka, sehingga setiap giliran sukses terbaca KELUAR_NON_NOL):
 * - tingkat atas = unit LUAR: `hasil` `$SERVICE_RESULT`, `kode` `$EXIT_CODE` (`exited`/`killed`/…), `status`
 *   `$EXIT_STATUS` (string; hanya kode `systemctl start --wait` kotak, 0/1);
 * - `kotak` = `systemctl show` unit kotak: `hasil` `Result`, `kode` `ExecMainCode` (si_code ANGKA sebagai
 *   string: 1 CLD_EXITED, 2 CLD_KILLED, 3 CLD_DUMPED; "0" = unit sudah di-GC / tak pernah jalan → nilai
 *   bawaan), `status` `ExecMainStatus` (kode keluar atau nomor sinyal, string angka).
 * Keluar 0 HANYA bila unit luar sukses (`success`/`exited`/`0`, artinya pra lolos dan `start --wait` kotak
 * keluar 0) DAN kotak `success` dengan status "0" (kode "1", atau "0" untuk kotak sukses yang sudah di-GC).
 * Selain itu gagal-tertutup (kode 255 bila tak dikenal).
 * Ketergantungan (review #123): kode "0" (kotak sudah di-GC) hanya aman karena unit kotak TANPA
 * `SuccessExitStatus=` dan `ExecStart` lewat tini (PID 1 sesi; sinyal "bersih" → keluar 128+n, bukan
 * success) — dijaga tes deploy-unit; dan unit luar sukses menjamin pra lolos + `start --wait` kotak 0.
 */
function hasilDariStatus(baris: string): HasilProses {
  let o: {
    hasil?: unknown;
    kode?: unknown;
    status?: unknown;
    kotak?: { hasil?: unknown; kode?: unknown; status?: unknown };
  } | null = null;
  try {
    o = JSON.parse(baris);
  } catch {}
  const k = o?.kotak;
  const tak = { jenis: "keluar", kode: 255, sinyal: null, penulisTersisa: false } as const;
  if (!k || typeof k !== "object") return tak;
  if (k.hasil === "timeout") return { jenis: "batas_waktu", penulisTersisa: false };
  const kode = typeof k.kode === "string" && ANGKA.test(k.kode) ? k.kode : null;
  const status = typeof k.status === "string" && ANGKA.test(k.status) ? k.status : null;
  if (kode === null || status === null) return tak;
  if (kode === "2" || kode === "3")
    return {
      jenis: "keluar",
      kode: null,
      sinyal: NAMA_SINYAL.get(status) ?? "SIGKILL",
      penulisTersisa: false,
    };
  const luarSukses = o?.hasil === "success" && o?.kode === "exited" && o?.status === "0";
  if ((kode === "1" || kode === "0") && k.hasil === "success" && status === "0")
    return luarSukses ? { jenis: "keluar", kode: 0, sinyal: null, penulisTersisa: false } : tak;
  if (kode === "1" && status !== "0")
    return { jenis: "keluar", kode: Number(status), sinyal: null, penulisTersisa: false };
  return tak;
}

/**
 * Peluncur produksi (§4.2, MS1a/MS1b): satu giliran = unit `seneschal-sesi-<slot>@<sesi>.service`. Daemon
 * menulis `masuk/parameter.json` (`{versi:1, jenis, model, effort, giliran, sesi, skema?}`, jenis = milik
 * slot) dan `masuk/prompt.txt` (helper pra menyalinnya ke `siap/`, L6/S17), `systemctl start` (polkit R1),
 * lalu menunggu unit selesai (`is-active` bukan active/activating/deactivating). Stream dibaca dari
 * `/var/log/seneschal/sesi/<sesi>.stream.jsonl` mulai offset SEBELUM start dan DISALIN ke berkas runner
 * (≤ 64 MiB; runner tetap memvalidasi isinya); hasil dari baris baru `<sesi>.status.jsonl` (pasca).
 * argv runner TIDAK dipakai wrapper (wrapper membangun argv sendiri dari parameter yang divalidasi); di
 * sini hanya diambil model/effort/sesi/skema. Batas waktu/abort → `systemctl stop` (cgroup, P5).
 * Konfigurasi ditangkap dalam closure saat dibuat (review #60), bukan dibaca dari objek saat dipakai.
 *
 * Review #87: satu giliran per slot per proses (mutex), dan sebelum `start` slot wajib kosong menurut systemd
 * (`rekonstruksiSlot`): `start` pada unit aktif = no-op exit 0, jadi giliran lama akan dilaporkan sebagai baru.
 * Unit di slot / anomali → `SLOT_AKTIF`, daftar tak terbaca → `UNIT_TAK_TERBACA`, keduanya tanpa `start`.
 * Abort (`sinyal`/`sinyalPaksa`) didengar SEBELUM `start`. Unit yang masih hidup setelah stop + tenggang →
 * `penulisTersisa: true` (runner: `PENULIS_TERSISA`, penjadwal menandai slot anomali).
 */
export function buatPeluncurSystemd(k: KonfigPeluncurSystemd): Peluncur {
  const slot = k.slot;
  if (!(SLOT as readonly unknown[]).includes(slot))
    throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "slot tidak valid");
  const spool = k.spool ?? JALUR_SPOOL_BAWAAN;
  const logSesi = k.logSesi ?? JALUR_LOG_SESI_BAWAAN;
  if (!isAbsolute(spool) || !isAbsolute(logSesi))
    throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "jalur tidak absolut");
  const kueri = k.systemctl ?? pelaksanaSystemctl();
  const job = k.systemctl ?? pelaksanaSystemctl(undefined, BATAS_SYSTEMCTL_JOB_MS);
  const sumberUnit = new SumberUnitSystemd(kueri);
  const pollMs = k.pollMs ?? 500;
  const jam = k.jam ?? Date.now;
  const probe = k.probe === true;
  if (probe && slot !== "plan")
    throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "probe hanya di slot plan");
  const jenis: string = probe ? JENIS_PROBE : JENIS_SLOT[slot];
  /** Giliran per sesi (wrapper hanya membedakan 1 = baru, > 1 = resume). */
  const giliran = new Map<string, number>();
  const catatGiliran = (sesi: string, n: number) => {
    giliran.delete(sesi);
    giliran.set(sesi, n);
    if (giliran.size > MAKS_PETA_GILIRAN) giliran.delete(giliran.keys().next().value as string);
  };

  const aktif = async (unit: string): Promise<boolean> => {
    const r = await kueri(["is-active", "--", unit]);
    const s = r.stdout.trim();
    // Gagal membaca = anggap masih aktif (tak pernah membaca stream yang belum selesai).
    return (
      r.kode === null ||
      s === "active" ||
      s === "activating" ||
      s === "deactivating" ||
      s === "reloading"
    );
  };
  const henti = async (unit: string) => {
    await job(["--no-ask-password", "stop", "--", unit]).catch(() => {});
  };
  /** Stop lalu tunggu unit tak aktif (maks `tenggangMs` + 200 dtk); `true` = unit MASIH hidup. */
  const hentiDanTunggu = async (unit: string, tenggangMs: number): Promise<boolean> => {
    await henti(unit);
    const akhir = jam() + tenggangMs + 200_000;
    while (jam() < akhir) {
      if (!(await aktif(unit))) return false;
      await tidur(pollMs);
    }
    return aktif(unit);
  };

  /**
   * Akhiri pohon sesi probe (README: "daemon mengakhiri sesi dengan menulis `masuk/akhir` lalu `start` sekali
   * lagi": wrapper keluar 0, pasca menghapus pohon). Best effort: gagal tak mengubah hasil probe (sisa pohon
   * disapu rekonsiliasi M5a3, dan kuota slot membatasinya).
   */
  const akhiriPohon = async (unit: string, masuk: string, tenggangMs: number) => {
    try {
      tulis(masuk, "akhir", "");
      const r = await job(["--no-ask-password", "start", "--", unit]);
      if (r.kode === null) return void (await hentiDanTunggu(unit, tenggangMs));
      const akhir = jam() + 60_000;
      while ((await aktif(unit)) && jam() < akhir) await tidur(pollMs);
    } catch {}
  };

  /**
   * Bersihkan sisa probe di jalur mana pun: sebelum pra mengunci pohon, daemon masih bisa menghapus `sesi/<id>`
   * miliknya sendiri; sesudahnya (milik root) lewat `masuk/akhir` + start (`akhiriPohon`). Best effort.
   */
  const bersihkanProbe = async (
    unit: string,
    sesi: string,
    tenggangMs: number,
    sudahJalan = false,
  ) => {
    const dir = join(spool, "sesi", sesi);
    if (!sudahJalan) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
      if (!existsSync(dir)) return;
    }
    await akhiriPohon(unit, join(dir, "masuk"), tenggangMs);
  };

  async function jalankan(s: SpesifikasiProses): Promise<HasilProses> {
    let p: ParameterGiliran;
    let unit: string;
    try {
      p = probe ? uraiProbe(s.argumen) : urai(s.argumen);
      unit = namaUnitSesi(slot, p.sesi);
      if (jenis === "pekerja" && p.skema !== undefined) throw new Error("skema pekerja");
      if (probe && s.stdin !== PROMPT_PROBE) throw new Error("prompt probe");
    } catch {
      return { jenis: "spawn_gagal", alasan: "ARGUMEN_TIDAK_VALID" };
    }
    if (s.sinyal?.aborted || s.sinyalPaksa?.aborted) return { jenis: "dibatalkan" };
    if (Buffer.byteLength(s.stdin, "utf8") > MAKS_PROMPT_GILIRAN)
      return { jenis: "spawn_gagal", alasan: "PROMPT_TERLALU_BESAR" };
    // Mutex per slot (lintas instans di proses ini): dua giliran paralel tak pernah memulai dua unit.
    if (slotSibuk.has(slot)) return { jenis: "spawn_gagal", alasan: "SLOT_AKTIF" };
    slotSibuk.add(slot);
    try {
      return await giliranTerkunci(s, p, unit);
    } finally {
      slotSibuk.delete(slot);
    }
  }

  async function giliranTerkunci(
    s: SpesifikasiProses,
    p: ParameterGiliran,
    unit: string,
  ): Promise<HasilProses> {
    // Slot wajib kosong menurut systemd: unit sisa (giliran lama, sesi lain, crash) → jangan start.
    try {
      const r = await rekonstruksiSlot(sumberUnit);
      if (r.anomali || r.tabel.pemegang(slot) !== undefined)
        return { jenis: "spawn_gagal", alasan: "SLOT_AKTIF" };
    } catch {
      return { jenis: "spawn_gagal", alasan: "UNIT_TAK_TERBACA" };
    }
    const n = p.baru ? 1 : Math.max(2, (giliran.get(p.sesi) ?? 1) + 1);
    const stream = join(logSesi, `${p.sesi}.stream.jsonl`);
    const statusPath = join(logSesi, `${p.sesi}.status.jsonl`);
    try {
      const masuk = join(spool, "sesi", p.sesi, "masuk");
      mkdirSync(masuk, { recursive: true, mode: 0o750 });
      const param = { versi: 1, jenis, model: p.model, effort: p.effort, giliran: n, sesi: p.sesi };
      tulis(
        masuk,
        "parameter.json",
        JSON.stringify(p.skema === undefined ? param : { ...param, skema: p.skema }),
      );
      tulis(masuk, "prompt.txt", s.stdin);
    } catch {
      if (probe) await bersihkanProbe(unit, p.sesi, s.tenggangMs);
      return { jenis: "spawn_gagal", alasan: "MASUK_GAGAL" };
    }
    // Pendengar abort dipasang SEBELUM start (abort selama `systemctl start` tak boleh hilang).
    let sebab: "batas_waktu" | "dibatalkan" | undefined;
    const batal = () => {
      sebab ??= "dibatalkan";
    };
    s.sinyal?.addEventListener("abort", batal, { once: true });
    s.sinyalPaksa?.addEventListener("abort", batal, { once: true });
    if (s.sinyal?.aborted || s.sinyalPaksa?.aborted) batal();
    try {
      if (sebab) {
        if (probe) await bersihkanProbe(unit, p.sesi, s.tenggangMs);
        return { jenis: "dibatalkan" };
      }
      const offStream = ukuran(stream);
      const offStatus = ukuran(statusPath);
      const r = await job(["--no-ask-password", "start", "--", unit]);
      if (r.kode === null) {
        // Klien dibunuh/timeout: job start mungkin tetap jalan → unit hidup tanpa pengawas. Stop dulu.
        await hentiDanTunggu(unit, s.tenggangMs);
        if (probe) await bersihkanProbe(unit, p.sesi, s.tenggangMs);
        return { jenis: "spawn_gagal", alasan: "SYSTEMCTL_GAGAL" };
      }
      if (r.kode !== 0) {
        if (probe) await bersihkanProbe(unit, p.sesi, s.tenggangMs);
        return { jenis: "spawn_gagal", alasan: "SYSTEMCTL_GAGAL" };
      }
      catatGiliran(p.sesi, n);
      const batas = jam() + s.batasWaktuMs;
      while (await aktif(unit)) {
        if (!sebab && jam() >= batas) sebab = "batas_waktu";
        if (sebab) break;
        await tidur(pollMs);
      }
      const tersisa = sebab ? await hentiDanTunggu(unit, s.tenggangMs) : false;
      // Salin stream giliran ini ke berkas runner (fd milik daemon).
      const isi = bacaRentang(stream, offStream, MAKS_STREAM_GILIRAN + 1) ?? Buffer.alloc(0);
      const salin = isi.subarray(0, MAKS_STREAM_GILIRAN);
      for (let o = 0; o < salin.length; ) o += writeSync(s.stdout.fd, salin, o);
      const ukuranStreamSaatKeluar = fstatSync(s.stdout.fd).size;
      // Probe: pohon diakhiri di SEMUA jalur (timeout/batal juga), bukan hanya sukses. Untuk sukses, baris status
      // giliran dibaca LEBIH DULU (start akhir menambah baris status lain).
      if (sebab) {
        if (probe && !tersisa) await bersihkanProbe(unit, p.sesi, s.tenggangMs, true);
        return { jenis: sebab, ukuranStreamSaatKeluar, penulisTersisa: tersisa };
      }
      const st = bacaRentang(statusPath, offStatus, MAKS_STATUS)?.toString("utf8") ?? "";
      const baris = st.split("\n").filter((l) => l.trim() !== "");
      // Tepat satu baris status baru per giliran; tak ada/lebih = gagal-tertutup.
      const h = baris.length === 1 ? hasilDariStatus(baris[0] as string) : hasilDariStatus("");
      if (probe && !tersisa) await bersihkanProbe(unit, p.sesi, s.tenggangMs, true);
      return isi.length > MAKS_STREAM_GILIRAN
        ? {
            jenis: "keluar",
            kode: 255,
            sinyal: null,
            ukuranStreamSaatKeluar,
            penulisTersisa: false,
          }
        : ({ ...h, ukuranStreamSaatKeluar } as HasilProses);
    } finally {
      s.sinyal?.removeEventListener("abort", batal);
      s.sinyalPaksa?.removeEventListener("abort", batal);
    }
  }

  return { jalankan };
}

const tidur = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Peluncur sandbox `rev`/`plan` (Z19, H2): `buatPeluncurSystemd` untuk slot itu dengan konfigurasi PRODUKSI
 * (jalur dan `systemctl` bawaan, tanpa suntikan: review #87, Z19/#60), DIDAFTARKAN lewat
 * `daftarkanPeluncurSandbox` (modul ini satu-satunya pemanggilnya). Slot `plan` terikat unit
 * `seneschal-sesi-plan@` (User=`seneschal-agent-plan`) dan tak bisa dipakai reviewer, dan sebaliknya
 * (#68/#69). Sekali per slot per proses: pendaftaran kedua melempar `KONFIG_TIDAK_VALID`.
 */
export function daftarkanPeluncurSystemd<S extends SlotSandbox>(
  slot: S,
  /** S3 #111: spool produksi yang sama dengan perakitan (hanya jalur; `systemctl` tetap bawaan, Z19). */
  o: { spool?: string } = {},
): PeluncurSandbox<S> {
  if (slot !== "rev" && slot !== "plan")
    throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "slot sandbox tidak valid");
  if (sandboxTerdaftar.has(slot))
    throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "peluncur sandbox slot ini sudah didaftarkan");
  const { jalankan } = buatPeluncurSystemd({
    slot,
    ...(o.spool !== undefined && { spool: o.spool }),
  });
  const terdaftar = daftarkanPeluncurSandbox({ sandbox: slot, jalankan });
  sandboxTerdaftar.add(slot);
  return terdaftar;
}

/** Berkas `masuk/` yang membuat pra bekerja berat (salin bundle, bangun deps); tak perlu untuk akhir sesi. */
const BERKAS_MASUK_BERAT = ["deps.json", "basis.bundle", "review.bundle"] as const;

/** Slot yang kini dipegang giliran/akhir pohon di proses ini (untuk penjadwal/probe agar tak memakai slot itu). */
export const slotSedangDipegang = (): ReadonlySet<Slot> => new Set(slotSibuk);

/** Batas tunggu pohon hilang sesudah `start` akhir (pasca menghapus pohon; `start` sendiri sudah menunggu job). */
const TUNGGU_AKHIR_MS = 60_000;

export interface OpsiAkhiriPohonSesi {
  slot: Slot;
  /** UUID huruf kecil sesi yang pohonnya diakhiri. */
  sesi: string;
  spool?: string;
  /** Untuk tes: dipakai untuk SEMUA verb (bawaan: kueri 30 dtk, `start` `BATAS_SYSTEMCTL_JOB_MS`). */
  systemctl?: PelaksanaSystemctl;
  pollMs?: number;
  jam?: () => number;
}

/**
 * Hasil `akhiriPohonSesi`:
 * - `diakhiri`: pohon `sesi/<id>` sudah hilang;
 * - `tidak_ada`: tak ada pohon (tak ada yang dikerjakan);
 * - `slot_sibuk`: slot dipakai (giliran di proses ini, unit aktif/anomali di systemd): TIDAK ada yang ditulis/di-start;
 * - `gagal`: daftar unit tak terbaca, penulisan `akhir`/`start` gagal, atau pohon belum hilang setelah tunggu.
 */
export type HasilAkhiriPohon = "diakhiri" | "tidak_ada" | "slot_sibuk" | "gagal";

/**
 * Akhiri pohon sesi yang SUDAH selesai (README: "daemon mengakhiri sesi dengan menulis `masuk/akhir` lalu
 * `start` sekali lagi": wrapper keluar 0, pasca menghapus pohon dan `akar/<slot>/<id>`). Memakai mutex slot
 * yang sama dengan giliran (`slotSibuk`) dan syarat yang sama dengan `start` giliran: slot kosong menurut
 * systemd (`rekonstruksiSlot`), karena `start` pada slot yang dipegang sesi lain akan menumpuk unit.
 * Pemanggil wajib sudah memastikan sesi tak akan dilanjutkan (`--resume`) dan keluarannya sudah diambil.
 * Tak pernah melempar; gagal = `gagal`/`slot_sibuk` (pohon tertinggal, disapu rekonsiliasi daemon).
 */
export async function akhiriPohonSesi(o: OpsiAkhiriPohonSesi): Promise<HasilAkhiriPohon> {
  try {
    if (!(SLOT as readonly unknown[]).includes(o.slot) || !RE_UUID.test(o.sesi)) return "gagal";
    const spool = o.spool ?? JALUR_SPOOL_BAWAAN;
    if (!isAbsolute(spool)) return "gagal";
    const dir = join(spool, "sesi", o.sesi);
    if (!existsSync(dir)) return "tidak_ada";
    if (slotSibuk.has(o.slot)) return "slot_sibuk";
    slotSibuk.add(o.slot);
    try {
      // Tak pernah dikunci pra (tak ada `akar/<slot apa pun>/<id>`) DAN pohon milik uid daemon: pra penuh
      // (salin bundle/clone/deps) hanya untuk menghapus tak perlu; hapus langsung di bawah mutex slot.
      // Ada akar di slot mana pun, atau pohon bukan milik daemon → lewat `masuk/akhir` + start / lewati.
      const adaAkar = (SLOT as readonly string[]).some((sl) =>
        existsSync(join(spool, "akar", sl, o.sesi)),
      );
      if (!adaAkar) {
        const uid = process.getuid?.();
        let milikDaemon = false;
        try {
          const st = lstatSync(dir);
          milikDaemon = st.isDirectory() && uid !== undefined && st.uid === uid;
        } catch {}
        if (!milikDaemon) return "gagal";
        rmSync(dir, { recursive: true, force: true });
        return existsSync(dir) ? "gagal" : "diakhiri";
      }
      const kueri = o.systemctl ?? pelaksanaSystemctl();
      const job = o.systemctl ?? pelaksanaSystemctl(undefined, BATAS_SYSTEMCTL_JOB_MS);
      const jam = o.jam ?? Date.now;
      const pollMs = o.pollMs ?? 500;
      const r = await rekonstruksiSlot(new SumberUnitSystemd(kueri));
      if (r.anomali || r.tabel.pemegang(o.slot) !== undefined) return "slot_sibuk";
      const unit = namaUnitSesi(o.slot, o.sesi);
      // Pra menyalin bundle dan membangun deps dari `masuk/` bila ada (helper menoleransi yang hilang): buang
      // dulu milik daemon itu agar akhir tak memicu kerja berat.
      for (const nama of BERKAS_MASUK_BERAT)
        try {
          unlinkSync(join(dir, "masuk", nama));
        } catch {}
      tulis(join(dir, "masuk"), "akhir", "");
      const s = await job(["--no-ask-password", "start", "--", unit]);
      if (s.kode !== 0) {
        // Klien dibunuh/timeout: job mungkin tetap jalan → hentikan agar tak ada unit tanpa pengawas.
        if (s.kode === null) await job(["--no-ask-password", "stop", "--", unit]).catch(() => {});
        // Pasca bisa sudah menghapus pohon walau `start` melapor gagal: periksa sebelum menyebut gagal.
        return existsSync(dir) ? "gagal" : "diakhiri";
      }
      const akhir = jam() + TUNGGU_AKHIR_MS;
      for (;;) {
        const a = await kueri(["is-active", "--", unit]);
        const st = a.stdout.trim();
        const hidup =
          a.kode === null ||
          st === "active" ||
          st === "activating" ||
          st === "deactivating" ||
          st === "reloading";
        if (!hidup || jam() >= akhir) break;
        await tidur(pollMs);
      }
      return existsSync(dir) ? "gagal" : "diakhiri";
    } finally {
      slotSibuk.delete(o.slot);
    }
  } catch {
    return "gagal";
  }
}
