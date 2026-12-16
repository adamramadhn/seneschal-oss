import { randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { KlienCairnHttp } from "../antrean/cairn.js";
import { checkWajibBawaan } from "../antrean/ci.js";
import { mirrorGit } from "../antrean/mirror.js";
import { RE_UUID } from "../argumen.js";
import { konfigGit } from "../git/jalankan.js";
import { siapkanMirror } from "../git/mirror.js";
import { KlienGh } from "../github/klien.js";
import { klienLedgerCairn } from "../jembatan/ledger.js";
import { type PemeriksaPeer, PemeriksaPeerHelper } from "../jembatan/peer.js";
import type { Peluncur } from "../peluncur.js";
import { PenghitungHarian, SESI_PER_HARI_BAWAAN } from "../penjadwal/harian.js";
import { KendaliJeda } from "../penjadwal/jeda.js";
import {
  type BacaanKuota,
  BERKAS_KUOTA_BAWAAN,
  bacaBerkasKuota,
  PLAFON_KUOTA_BAWAAN,
} from "../penjadwal/kuota.js";
import {
  akhiriPohonSesi,
  buatPeluncurSystemd,
  daftarkanPeluncurSystemd,
  JALUR_SPOOL_BAWAAN,
  slotSedangDipegang,
} from "../penjadwal/peluncur-systemd.js";
import { PenghitungProbe, PROBE_PER_HARI_BAWAAN } from "../penjadwal/probe.js";
import { type PenghentiSesi, parseNamaUnit, SLOT, type Slot } from "../penjadwal/slot.js";
import { gerbangSumberDaya, sumberSumberDayaLokal } from "../penjadwal/sumberdaya.js";
import {
  type PelaksanaSystemctl,
  PenghentiSesiSystemd,
  SumberUnitSystemd,
} from "../penjadwal/systemd.js";
import { ServerPwa } from "../pwa/server.js";
import type { SlotSandbox } from "../reviewer/sandbox.js";
import { GerbangKuota } from "./gerbang-kuota.js";
import { JALUR_JEMBATAN_BAWAAN, JembatanSlot } from "./jembatan.js";
import { envGhDaemon, GalatDaemon, type SiapkanPerakitan } from "./masuk.js";
import { akhiriPohonSetelahSesi, INTERVAL_SAPU_POHON_MS, sapuPohonSesi } from "./pohon.js";
import { pelaksanaProbe } from "./probe.js";
import { alarmJournal, PenyediaPwaDaemon, sumberArahanDaemon, sumberTugasDaemon } from "./pwa.js";
import { type GiliranJenis, type KonfigSiklus, type RuangSesi, SiklusDaemon } from "./siklus.js";

/**
 * Perakitan PRODUKSI daemon (M5b-5, PR-1 tumpukan): `SiklusDaemon` dengan peluncur systemd per slot (unit luar
 * `seneschal-sesi-<slot>@` + kotak `seneschal-kotak-<slot>@` yang dipasang MS2), ruang spool produksi (Z18:
 * jalur sesi ≠ jalur host), klien GitHub (`gh`, token credential lewat env PROSES ANAK `gh` saja) dan Cairn
 * (token `system`), mirror di direktori status, batas harian, jeda, gerbang sumber daya. Rahasia tak pernah
 * masuk env proses daemon, argv, atau journal; daemon tak membaca `/etc/seneschal-sesi` (token OAuth sesi
 * hanya dipegang egress). Jembatan MCP per slot (PR-2): `JembatanSlot` (token `cairn-agent-token`), kapabilitas
 * pekerja p1/p2 diterbitkan di peluncur. Server PWA + `henti_paksa` (PR-3) menyusul.
 */

/** Interval pemantau kuota mandiri (sama dengan masa cache bacaan). */
export const PANTAU_KUOTA_MS = 60_000;

/** Direktori socket API PWA (A2, `tmpfiles.d/seneschal-pwa.conf`): `<dir>/pwa.sock`. */
export const JALUR_PWA_BAWAAN = "/run/seneschal/pwa";

/** Berkas credential git daemon di bawah direktori status (`git/kredensial`, 0600). */
export const BERKAS_KREDENSIAL_GIT = join("git", "kredensial");

/**
 * W1 #111: credential git HTTPS ke `github.com` (`KlienGh.push`, fetch mirror). Token ditulis
 * atomik ke `<status>/git/kredensial` (0600, direktori 0700, `O_EXCL|O_NOFOLLOW` lalu rename). Helper yang
 * dikembalikan (dipasang `opsiKonfigGit` sebagai `credential.https://github.com.helper`) adalah potongan
 * shell yang HANYA memakai builtin `sh` (`test`, `read`, `printf`): token dibaca dari berkas saat git meminta,
 * jadi tak pernah ada di argv proses mana pun (`-c` hanya memuat jalur berkas), di env, atau di log.
 */
export function kredensialGitDaemon(statusDir: string, token: string): string {
  if (!/^\/[A-Za-z0-9._/-]{1,512}$/.test(statusDir))
    throw new GalatDaemon("KONFIG_DAEMON_TIDAK_VALID", "direktori status tak bisa dikutip");
  if (!/^[A-Za-z0-9._~+/=:-]{8,2048}$/.test(token))
    throw new GalatDaemon("KREDENSIAL_TIDAK_VALID", "credential github-token berbentuk salah");
  const dir = join(statusDir, "git");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const berkas = join(statusDir, BERKAS_KREDENSIAL_GIT);
  const tmp = join(dir, `.kredensial.${randomBytes(8).toString("hex")}`);
  const fd = openSync(
    tmp,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    writeSync(fd, `${token}\n`);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, berkas);
  return `!f() { test "$1" = get || exit 0; IFS= read -r t < '${berkas}' || exit 1; printf 'username=x-access-token\\npassword=%s\\n' "$t"; }; f`;
}

/** Unit systemd yang wajib terpasang per slot (MS2). */
export const unitWajib = (slot: Slot) => [
  `seneschal-sesi-${slot}@.service`,
  `seneschal-kotak-${slot}@.service`,
];

export interface OpsiPerakitan {
  /** Spool sesi (bawaan `/var/spool/seneschal`). */
  spool?: string;
  /** Direktori unit systemd yang diperiksa (bawaan `/etc/systemd/system`). */
  dirUnit?: string;
  /** Direktori socket jembatan per slot (bawaan `/run/seneschal/jembatan`). */
  dirJembatan?: string;
  /** Berkas passwd untuk uid `seneschal-agent-<slot>` (bawaan `/etc/passwd`). */
  passwd?: string;
  /** Direktori socket PWA (bawaan `/run/seneschal/pwa`); tak ada → server PWA tak dipasang. */
  dirPwa?: string;
  /** Tes: amati `JembatanSlot` hasil perakitan (mis. menguji `setelahSesi` → `cabut`). */
  amatiJembatan?: (j: JembatanSlot) => void;
  /** Tes: pemeriksa peer jembatan dan PWA (bawaan `PemeriksaPeerHelper`). */
  peer?: PemeriksaPeer;
  /** Tes: peluncur per slot pengganti (bawaan: systemd; rev/plan didaftarkan sebagai sandbox). */
  peluncurSlot?: (slot: Slot) => Peluncur;
  /** Tes: pabrik peluncur produksi (mis. `buatPeluncurSystemd` dengan `systemctl` palsu). */
  pabrikPeluncur?: PabrikPeluncur;
  /**
   * Tes: `systemctl` pengganti untuk mengakhiri/menyapu pohon sesi (`masuk/akhir` + start). Tanpa ini, pohon
   * HANYA diakhiri/disapu bila peluncur produksi dipakai (tanpa `peluncurSlot`/`pabrikPeluncur` suntikan),
   * agar tes yang menyuntikkan peluncur tak menyentuh `systemctl` host.
   */
  systemctlPohon?: PelaksanaSystemctl;
  /** Tes: interval sapuan pohon sesi (bawaan `INTERVAL_SAPU_POHON_MS`). */
  intervalSapuPohonMs?: number;
  /** Tes: penimpa konfigurasi siklus akhir (mis. sumber unit, Cairn palsu). */
  timpa?: Partial<KonfigSiklus>;
  /** Berkas bacaan kuota egress (bawaan `/run/seneschal/kuota/7d.json`). */
  berkasKuota?: string;
  /** Tes: uid `seneschal-egress` pengganti (bawaan: dari passwd; user wajib ada). */
  uidEgress?: number;
  /** Tes: pembaca bacaan kuota pengganti (bawaan: `bacaBerkasKuota` atas `berkasKuota`). */
  bacaKuota?: (sekarangMs: number) => BacaanKuota;
  /** Tes: peluncur probe pengganti (bawaan: `buatPeluncurSystemd({slot: "plan", probe: true})`). */
  peluncurProbe?: Peluncur;
  /** Tes: penghenti unit pengganti (bawaan: `PenghentiSesiSystemd`, `systemctl stop`). */
  penghenti?: PenghentiSesi;
}

export interface KonfigPerakitan {
  /** Login GitHub token daemon (K5): satu-satunya `mergedBy` yang diterima rekonsiliasi/antrean. */
  akunGithub: string;
  /** Cairn produksi mendukung MC2 (`pr`/`head_sha`/`merge_sha`, MC-D). */
  cairnMc2: boolean;
  /** Maks sesi per hari (semua jenis), dicatat `harian-maks.json` saat start. */
  sesiPerHari: number;
  /** Nama berkas workflow CI repo (opsional, `gh run list --workflow`). */
  workflowCI?: string;
  /** User service PWA (`hermes-client`, R6); grup pribadinya pemilik `/run/seneschal/pwa` (tmpfiles A2). */
  pwaUser: string;
  /** Opsional: jalur cgroup v2 persis unit PWA (A3), mis. `/system.slice/hermes-client.service`. */
  pwaCgroup?: string;
  /** Plafon kuota mingguan (persen, 1..100): ≥ ini semua sesi dihentikan paksa; batas atas ambang UI. */
  ambangMaks: number;
  /** Anggaran probe kuota per hari (0..1000), terpisah dari `sesiPerHari`. */
  probePerHari: number;
  /** Tafsiran: ambang dinaikkan di atas utilisasi segar melepas jeda ambang (bawaan false). */
  lepasBilaAmbangDinaikkan: boolean;
}

/**
 * Konfigurasi non-rahasia khusus perakitan (env drop-in root): `SENESCHAL_AKUN_GITHUB` (wajib),
 * `SENESCHAL_CAIRN_MC2` (`0`/`1`, bawaan 0), `SENESCHAL_SESI_PER_HARI` (0–10000, bawaan 20),
 * `SENESCHAL_WORKFLOW_CI` (opsional), `SENESCHAL_PWA_USER` (bawaan `hermes-pwa`), `SENESCHAL_PWA_CGROUP`
 * (opsional), `SENESCHAL_AMBANG_MINGGUAN_MAKS` (plafon kuota mingguan, bulat 1..100, bawaan 80),
 * `SENESCHAL_PROBE_PER_HARI` (anggaran probe, bulat 0..1000, bawaan 24; tak bisa diatur dari UI),
 * `SENESCHAL_LEPAS_BILA_AMBANG_DINAIKKAN` (`0`/`1`, bawaan 0).
 * Salah → `KONFIG_DAEMON_TIDAK_VALID`.
 */
export function uraiKonfigPerakitan(
  env: Readonly<Record<string, string | undefined>>,
): KonfigPerakitan {
  const salah = (p: string) => new GalatDaemon("KONFIG_DAEMON_TIDAK_VALID", p);
  const akunGithub = env.SENESCHAL_AKUN_GITHUB ?? "";
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?(\[bot\])?$/.test(akunGithub))
    throw salah("SENESCHAL_AKUN_GITHUB wajib login GitHub");
  const mc2 = env.SENESCHAL_CAIRN_MC2 ?? "0";
  if (mc2 !== "0" && mc2 !== "1") throw salah("SENESCHAL_CAIRN_MC2 hanya 0/1");
  const s = env.SENESCHAL_SESI_PER_HARI;
  const sesiPerHari = s === undefined ? SESI_PER_HARI_BAWAAN : Number(s);
  if (!/^(0|[1-9][0-9]{0,4})$/.test(s ?? "0") || sesiPerHari > 10_000)
    throw salah("SENESCHAL_SESI_PER_HARI di luar 0..10000");
  const w = env.SENESCHAL_WORKFLOW_CI;
  if (w !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(w))
    throw salah("SENESCHAL_WORKFLOW_CI tidak valid");
  const pwaUser = env.SENESCHAL_PWA_USER ?? "hermes-pwa";
  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(pwaUser)) throw salah("SENESCHAL_PWA_USER tidak valid");
  const cg = env.SENESCHAL_PWA_CGROUP;
  if (
    cg !== undefined &&
    (!/^\/[A-Za-z0-9@._/-]{1,512}$/.test(cg) || cg.split("/").some((c) => c === "." || c === ".."))
  )
    throw salah("SENESCHAL_PWA_CGROUP tidak valid");
  const am = env.SENESCHAL_AMBANG_MINGGUAN_MAKS;
  const ambangMaks = am === undefined ? PLAFON_KUOTA_BAWAAN : Number(am);
  if (am !== undefined && !(/^[1-9][0-9]{0,2}$/.test(am) && ambangMaks <= 100))
    throw salah("SENESCHAL_AMBANG_MINGGUAN_MAKS di luar 1..100");
  const pp = env.SENESCHAL_PROBE_PER_HARI;
  const probePerHari = pp === undefined ? PROBE_PER_HARI_BAWAAN : Number(pp);
  if (pp !== undefined && !(/^(0|[1-9][0-9]{0,3})$/.test(pp) && probePerHari <= 1000))
    throw salah("SENESCHAL_PROBE_PER_HARI di luar 0..1000");
  const lp = env.SENESCHAL_LEPAS_BILA_AMBANG_DINAIKKAN ?? "0";
  if (lp !== "0" && lp !== "1") throw salah("SENESCHAL_LEPAS_BILA_AMBANG_DINAIKKAN hanya 0/1");
  return {
    akunGithub,
    cairnMc2: mc2 === "1",
    sesiPerHari,
    ambangMaks,
    probePerHari,
    lepasBilaAmbangDinaikkan: lp === "1",
    ...(w && { workflowCI: w }),
    pwaUser,
    ...(cg !== undefined && { pwaCgroup: cg }),
  };
}

/**
 * Ruang spool PRODUKSI satu sesi (Z18). Jalur SESI (dilihat claude di namespace kotak) = `pohonSesi`
 * (`<spool>/sesi/<id>/{siap,kerja,keluar}`); jalur HOST yang dibaca daemon: `masuk` = `<spool>/sesi/<id>/masuk`
 * (dibuat daemon, 0750), `keluar` = `<spool>/akar/<slot>/<id>/keluar` (dibuka pasca untuk grup seneschal),
 * `headPasca` = `<spool>/akar/<slot>/<id>/klon.head` (HEAD clone rev/plan yang dicatat helper pasca, milik
 * root; daemon tak menjalankan git pada clone milik slot, W2 #111).
 * `cloneSesi`: jalur `clone` belum ada di host sebelum unit start, jadi runner memeriksa bentuknya saja
 * (helper pra menolak `sesi/<id>` yang berisi selain `masuk/`, jadi daemon tak boleh membuatnya).
 */
export function ruangSpool(spool: string = JALUR_SPOOL_BAWAAN): KonfigSiklus["ruang"] {
  return (jenis, slot, sesi): RuangSesi => {
    if (!(SLOT as readonly string[]).includes(slot) || !RE_UUID.test(sesi))
      throw new GalatDaemon("KONFIG_DAEMON_TIDAK_VALID", "slot/sesi ruang tidak valid");
    const sesiDir = join(spool, "sesi", sesi);
    const masuk = join(sesiDir, "masuk");
    mkdirSync(masuk, { recursive: true, mode: 0o750 });
    const akar = join(spool, "akar", slot, sesi);
    const kerjaSesi = join(sesiDir, "kerja");
    return {
      masuk,
      keluar: join(akar, "keluar"),
      jalurSesi: {
        bundle: join(sesiDir, "siap", "basis.bundle"),
        kerja: kerjaSesi,
        keluar: join(sesiDir, "keluar"),
        // Bind read-only opsional dari cache deps root (pra slot pekerja; deploy/README "Dependensi offline").
        ...(jenis === "pekerja" ? { deps: join(sesiDir, "deps") } : {}),
      },
      clone: kerjaSesi,
      cloneSesi: true,
      headPasca: { berkas: join(akar, "klon.head"), uidPemilik: 0 },
    };
  };
}

const adaDir = (p: string) => {
  try {
    return lstatSync(p).isDirectory();
  } catch {
    return false;
  }
};
const adaBerkas = (p: string) => {
  try {
    return lstatSync(p).isFile();
  } catch {
    return false;
  }
};

/**
 * Pemeriksaan gagal-tertutup SEBELUM kunci/status diambil: spool (`sesi/`, `karantina/`, `akar/<slot>` untuk
 * keempat slot), direktori socket jembatan per slot (J4), dan unit systemd sesi + kotak per slot terpasang. Kurang → `PERAKITAN_TIDAK_LENGKAP` dengan
 * daftar yang hilang (jalur saja, tanpa isi).
 */
export function periksaPerakitan(
  spool: string,
  dirUnit: string,
  dirJembatan: string = JALUR_JEMBATAN_BAWAAN,
): void {
  const hilang: string[] = [];
  for (const d of [spool, join(spool, "sesi"), join(spool, "karantina"), join(spool, "akar")])
    if (!adaDir(d)) hilang.push(d);
  for (const slot of SLOT) {
    if (!adaDir(join(spool, "akar", slot))) hilang.push(join(spool, "akar", slot));
    if (!adaDir(join(dirJembatan, slot))) hilang.push(join(dirJembatan, slot));
    for (const u of unitWajib(slot))
      if (!adaBerkas(join(dirUnit, u))) hilang.push(join(dirUnit, u));
  }
  if (hilang.length > 0)
    throw new GalatDaemon(
      "PERAKITAN_TIDAK_LENGKAP",
      `perakitan tidak lengkap: ${hilang.join(",")}`,
    );
}

/**
 * uid `seneschal-agent-<slot>` dari passwd (kapabilitas jembatan terikat uid slot, R2). User tak ada / uid 0
 * atau ganda → `PERAKITAN_TIDAK_LENGKAP`. Hanya passwd yang dibaca, tak pernah `/etc/seneschal-sesi`.
 */
function petaUid(isi: string): Map<string, number> {
  const uid = new Map<string, number>();
  for (const b of isi.split("\n")) {
    const [nama, , u] = b.split(":");
    // S7 #112: uid 1..2^32−2 (batas `RegistriKapabilitas`), divalidasi saat perakitan, bukan saat sesi.
    if (nama && u && /^[1-9][0-9]{0,9}$/.test(u) && Number(u) <= 4_294_967_294)
      uid.set(nama, Number(u));
  }
  return uid;
}

/**
 * uid user PWA dari passwd: wajib ada, bukan root, bukan uid daemon, bukan uid slot sesi (R6) →
 * selainnya `PERAKITAN_TIDAK_LENGKAP`.
 */
export function uidPwaDariPasswd(isi: string, nama: string, terlarang: readonly number[]): number {
  const u = petaUid(isi).get(nama);
  if (u === undefined || terlarang.includes(u) || u === process.getuid?.())
    throw new GalatDaemon("PERAKITAN_TIDAK_LENGKAP", `user PWA tidak valid: ${nama}`);
  return u;
}

export function uidSlotDariPasswd(isi: string): Record<Slot, number> {
  const uid = petaUid(isi);
  const hasil = {} as Record<Slot, number>;
  const hilang: string[] = [];
  for (const slot of SLOT) {
    const u = uid.get(`seneschal-agent-${slot}`);
    if (u === undefined || Object.values(hasil).includes(u)) hilang.push(`seneschal-agent-${slot}`);
    else hasil[slot] = u;
  }
  if (hilang.length > 0)
    throw new GalatDaemon("PERAKITAN_TIDAK_LENGKAP", `user slot tidak valid: ${hilang.join(",")}`);
  return hasil;
}

/**
 * Task pekerja pemegang `sesi` di `slot` (kapabilitas jembatan dicakup ke task ini): slot, sesi, DAN jenis
 * `pekerja` wajib cocok; selainnya `undefined` (peluncur: `spawn_gagal KAP_TIDAK_VALID`).
 */
export function taskSesiDari(
  berjalan: readonly { kunci: string; slot: Slot; jenis: string; sesi: string }[],
  slot: Slot,
  sesi: string,
): string | undefined {
  return berjalan.find((x) => x.slot === slot && x.sesi === sesi && x.jenis === "pekerja")?.kunci;
}

/** Pembuat peluncur produksi (titik injeksi tes untuk pemetaan slot → unit). */
export interface PabrikPeluncur {
  /** p1/p2: unit `seneschal-sesi-<slot>@` slot itu sendiri. */
  sistem: (k: { slot: Slot; spool: string }) => Peluncur;
  /** rev/plan: peluncur sandbox TERDAFTAR untuk slot itu (sekali per proses). */
  sandbox: (slot: SlotSandbox, spool: string) => Peluncur;
}

export const PABRIK_PELUNCUR_PRODUKSI: PabrikPeluncur = {
  sistem: (k) => buatPeluncurSystemd(k),
  sandbox: (slot, spool) => daftarkanPeluncurSystemd(slot, { spool }),
};

/**
 * Pemetaan slot → peluncur produksi (W3 #111): p1/p2 = unit sesi slot itu sendiri, rev/plan = sandbox
 * terdaftar slot itu (registri sandbox menolak peluncur slot lain, #68). Spool yang sama untuk semua (S3).
 */
export function peluncurProduksi(
  slot: Slot,
  spool: string,
  pabrik: PabrikPeluncur = PABRIK_PELUNCUR_PRODUKSI,
): Peluncur {
  return slot === "rev" || slot === "plan"
    ? pabrik.sandbox(slot, spool)
    : pabrik.sistem({ slot, spool });
}

/** Model/effort/batas waktu sesi produksi per jenis (pekerja: model dari `MODEL_PEKERJA`, #92). */
const SESI_PRODUKSI: Readonly<
  Record<
    "pekerja" | "reviewer" | "perencana",
    Pick<GiliranJenis, "model" | "effort" | "batasWaktuDetik">
  >
> = {
  pekerja: { model: "sonnet", effort: "high", batasWaktuDetik: 3600 },
  reviewer: { model: "opus", effort: "high", batasWaktuDetik: 3600 },
  perencana: { model: "opus", effort: "high", batasWaktuDetik: 1800 },
};

/**
 * `SiapkanPerakitan` produksi untuk `seneschal daemon`. Bagian sinkron (dipanggil SEBELUM kunci instans):
 * konfigurasi perakitan + `periksaPerakitan`. `rakit(status)`: direktori kerja daemon di bawah direktori status
 * (`log/`, `netral/`, `mirror/`), komponen, peluncur per slot (rev/plan didaftarkan sekali sebagai sandbox).
 */
export function perakitanProduksi(o: OpsiPerakitan = {}): SiapkanPerakitan {
  return (k, kred, alat) => {
    const kp = uraiKonfigPerakitan(alat?.env ?? {});
    const spool = o.spool ?? JALUR_SPOOL_BAWAAN;
    periksaPerakitan(spool, o.dirUnit ?? "/etc/systemd/system", o.dirJembatan);
    let passwd: string;
    try {
      passwd = readFileSync(o.passwd ?? "/etc/passwd", "utf8");
    } catch {
      throw new GalatDaemon("PERAKITAN_TIDAK_LENGKAP", "passwd tak terbaca");
    }
    const uidSlot = uidSlotDariPasswd(passwd);
    // Penulis bacaan kuota yang dipercaya = user `seneschal-egress` (pemilik berkas 7d.json, diperiksa pembaca).
    const uidEgress = o.uidEgress ?? petaUid(passwd).get("seneschal-egress");
    if (uidEgress === undefined)
      throw new GalatDaemon("PERAKITAN_TIDAK_LENGKAP", "user seneschal-egress tidak valid");
    // PWA (PR-3): dipasang hanya bila `/run/seneschal/pwa` ada (tmpfiles A2 dipasang setelah grup PWA ada,
    // prosedur m3); bila ada, user PWA WAJIB valid. Tanpa direktori: tanpa server PWA (daemon tetap terjeda).
    const dirPwa = o.dirPwa ?? JALUR_PWA_BAWAAN;
    const uidPwa = adaDir(dirPwa)
      ? uidPwaDariPasswd(passwd, kp.pwaUser, Object.values(uidSlot))
      : undefined;
    const wajib = checkWajibBawaan(k.repo);
    if (!wajib) throw new GalatDaemon("PERAKITAN_TIDAK_LENGKAP", "job CI wajib repo tak dikenal");
    const catat = (x: Record<string, unknown>) => {
      try {
        alat?.catat?.(x);
      } catch {}
    };
    return async (status) => {
      const dirLog = join(k.statusDir, "log");
      const cwdNetral = join(k.statusDir, "netral");
      for (const d of [dirLog, cwdNetral, join(k.statusDir, "mirror")])
        mkdirSync(d, { recursive: true, mode: 0o700 });
      // W1 #111: push cabang dan fetch mirror ke github.com butuh credential (repo publik: baca anonim, tulis perlu token). Hanya klien
      // GitHub + mirror yang memakai helper; git siklus (bundle/karantina, data sesi) tanpa credential.
      const git = konfigGit({ batasWaktuMs: 120_000 });
      const gitGithub = konfigGit({
        batasWaktuMs: 120_000,
        helperKredensial: kredensialGitDaemon(k.statusDir, kred.github),
      });
      const mirrorPath = join(k.statusDir, "mirror", `${k.repo.replace("/", "__")}.git`);
      await siapkanMirror(gitGithub, mirrorPath);
      const asal = `https://github.com/${k.repo}.git`;
      const mirror = mirrorGit(gitGithub, mirrorPath, asal);
      // Token GitHub hanya ke env proses ANAK `gh` (titik injeksi KlienGh), tak pernah ke process.env.
      const github = new KlienGh({
        repo: k.repo,
        git: gitGithub,
        mirror: mirrorPath,
        envTambahan: envGhDaemon(k.statusDir, kred.github),
        ...(kp.workflowCI && { workflowCI: kp.workflowCI }),
      });
      const cairn = new KlienCairnHttp({
        url: k.cairnUrl,
        token: kred.cairnSystem,
        mc2: kp.cairnMc2,
      });
      const alarm = alarmJournal(catat);
      // Jembatan MCP: tool sesi memakai token AGENT (tanpa decide/transisi antrean, kontrak v2 §3.7).
      const cairnAgent = new KlienCairnHttp({
        url: k.cairnUrl,
        token: kred.cairnAgent,
        mc2: kp.cairnMc2,
      });
      let siklus: SiklusDaemon | undefined;
      const jembatan = new JembatanSlot({
        spool,
        project: k.project,
        uidSlot,
        taskSesi: (slot, sesi) => taskSesiDari(siklus?.berjalan() ?? [], slot, sesi),
        ledger: klienLedgerCairn((m, j, b, i) => cairnAgent.kirimApi(m, j, b, i)),
        ...(o.dirJembatan && { dir: o.dirJembatan }),
        ...(o.peer && { peer: o.peer }),
        catat: (x) => catat({ ...x, sumber: "jembatan" }),
      });
      o.amatiJembatan?.(jembatan);
      const peluncur = new Map<Slot, Peluncur>();
      const peluncurSlot = (slot: Slot): Peluncur => {
        let p = peluncur.get(slot);
        if (!p) {
          p = jembatan.bungkus(
            slot,
            o.peluncurSlot?.(slot) ?? peluncurProduksi(slot, spool, o.pabrikPeluncur),
          );
          peluncur.set(slot, p);
        }
        return p;
      };
      // Daftarkan rev/plan SEKALI saat rakit (pendaftaran kedua di proses yang sama melempar).
      for (const s of SLOT) peluncurSlot(s);
      const giliran = (j: keyof typeof SESI_PRODUKSI, slot: Slot): GiliranJenis => ({
        peluncur: peluncurSlot(slot),
        cwdNetral,
        dirLog,
        ...SESI_PRODUKSI[j],
        biner: "claude", // diabaikan peluncur systemd (wrapper milik root memakai biner terpasang MS2)
        envSumber: { PATH: "/usr/bin:/bin" },
      });
      const kendali = new KendaliJeda(k.statusDir);
      const harian = new PenghitungHarian(k.statusDir, kp.sesiPerHari);
      const unit = new SumberUnitSystemd();
      const penghenti = o.penghenti ?? new PenghentiSesiSystemd();
      // Gerbang kuota mingguan (ambang runtime + plafon root + probe). Bacaan = berkas egress (tepercaya).
      const berkasKuota = o.berkasKuota ?? BERKAS_KUOTA_BAWAAN;
      const baca =
        o.bacaKuota ??
        ((sekarangMs: number) =>
          bacaBerkasKuota(berkasKuota, {
            uidEgress,
            gidDaemon: process.getgid?.() ?? -1,
            sekarangMs,
          }));
      const peluncurProbe =
        o.peluncurProbe ?? buatPeluncurSystemd({ slot: "plan", spool, probe: true });
      const unitGerbang = o.timpa?.unit ?? unit;
      // Id sesi probe (acak, dibuat di sini): sesi probe boleh dihentikan tetapi tak dihitung di audit `henti_plafon`.
      const idProbe = new Set<string>();
      // Id sesi yang pohonnya sedang diakhiri (unit `masuk/akhir`): bukan sesi kerja, tak dihitung di audit plafon.
      const idAkhir = new Set<string>();
      const jumlahBerjalan = async () => {
        const id = new Set((siklus?.berjalan() ?? []).map((p) => p.sesi));
        try {
          for (const n of await unitGerbang.daftarUnitAktif()) {
            const u = parseNamaUnit(n);
            // Probe bukan sesi kerja: tak dihitung (jalur plafon tak menulis audit `jumlah: 0` selama probe).
            if (u && !idProbe.has(u.id) && !idAkhir.has(u.id)) id.add(u.id);
          }
        } catch {
          // Daftar unit gagal dibaca (mis. sesudah restart: `berjalan()` kosong, sesi nyata hanya ada sebagai
          // unit): gagal-tertutup, anggap ada ≥ 1 sesi supaya jalur plafon tetap mencoba henti paksa + audit.
          return Math.max(id.size, 1);
        }
        return id.size;
      };
      // Henti paksa tanpa menyentuh jeda manual (kuota tak pernah menyetel/menghapusnya): batalkan sesi proses
      // ini lalu stop semua unit sesi (cgroup, P5). Penahan sesi baru = jeda ambang (`GerbangKuota`).
      const hentikanSemua = async () => {
        const dibatalkan = siklus?.batalkanSesi("semua") ?? 0;
        // Daftar unit gagal dibaca: tetap kembalikan hasil (sesi proses ini sudah dibatalkan) + penanda galat,
        // supaya audit `henti_plafon` tetap ditulis dengan kegagalan tercatat.
        let kena: { slot: Slot; id: string }[];
        try {
          kena = (await unitGerbang.daftarUnitAktif()).flatMap((n) => parseNamaUnit(n) ?? []);
        } catch {
          return { dihentikan: dibatalkan, gagal: 0, galatDaftar: true };
        }
        const hasil = await Promise.allSettled(
          kena.map((u) => penghenti.hentikan(u.slot, u.id, true)),
        );
        // Probe tetap dihentikan di atas, tetapi tak masuk hitungan audit (bukan sesi kerja).
        const dihitung = hasil.filter((_, i) => {
          const id = (kena[i] as { id: string }).id;
          return !idProbe.has(id) && !idAkhir.has(id);
        });
        const gagal = dihitung.filter((h) => h.status === "rejected").length;
        return { dihentikan: Math.max(dibatalkan, dihitung.length - gagal), gagal };
      };
      // Slot `plan` bebas untuk probe: tak ada perencana berjalan (proses ini) dan tak ada unit di slot itu.
      const slotProbeBebas = async () => {
        if ((siklus?.berjalan() ?? []).some((p) => p.slot === "plan")) return false;
        if (slotSedangDipegang().has("plan")) return false; // akhir pohon sedang memegang slot plan
        try {
          return !(await unitGerbang.daftarUnitAktif()).some(
            (n) => parseNamaUnit(n)?.slot === "plan",
          );
        } catch {
          return false;
        }
      };
      // Probe berjalan di slot `plan` tanpa terdaftar di siklus: sapuan pohon melewati slot itu selama probe.
      let probeBerjalan = false;
      const probeDicatat = (f: () => Promise<void>) => async () => {
        probeBerjalan = true;
        try {
          await f();
        } finally {
          probeBerjalan = false;
        }
      };
      const gerbangKuota = new GerbangKuota({
        baca,
        jam: () => Date.now(),
        plafon: kp.ambangMaks,
        lepasBilaAmbangDinaikkan: kp.lepasBilaAmbangDinaikkan,
        slotProbeBebas,
        status,
        anggaran: new PenghitungProbe(k.statusDir, kp.probePerHari),
        probe: probeDicatat(
          pelaksanaProbe({
            peluncur: peluncurProbe,
            dirLog,
            cwd: cwdNetral,
            idSesi: () => {
              const id = randomUUID();
              idProbe.add(id);
              return id;
            },
            catat,
          }),
        ),
        jumlahBerjalan,
        hentikanSemua,
        catat,
      });
      // Pohon sesi (`sesi/<id>`) diakhiri sesudah sesi selesai dan disapu berkala (`pohon.ts`).
      const pohonAktif =
        o.systemctlPohon !== undefined ||
        (o.peluncurSlot === undefined && o.pabrikPeluncur === undefined);
      const konfigPohon = {
        spool,
        status,
        akhiri: async (slot: Slot, sesi: string) => {
          idAkhir.add(sesi);
          try {
            return await akhiriPohonSesi({
              slot,
              sesi,
              spool,
              ...(o.systemctlPohon && { systemctl: o.systemctlPohon, pollMs: 10 }),
            });
          } finally {
            idAkhir.delete(sesi);
          }
        },
        catat,
      };
      const konfig: KonfigSiklus = {
        repo: k.repo,
        project: k.project,
        status,
        kendali,
        harian,
        sumberDaya: () =>
          gerbangSumberDaya(sumberSumberDayaLokal, { dirSpool: spool, dirStatus: k.statusDir }),
        unit,
        kirimCairn: (m, j, b, i) => cairn.kirimApi(m, j, b, i),
        antrean: cairn,
        github,
        mirror,
        git,
        mirrorPath,
        dirKarantina: join(spool, "karantina"),
        wajib,
        alarm,
        holder: "seneschal-daemon",
        akunDaemon: kp.akunGithub,
        batasTungguMs: 3_600_000,
        ruang: ruangSpool(spool),
        sesi: {
          pekerja: giliran("pekerja", "p1"),
          reviewer: giliran("reviewer", "rev"),
          perencana: giliran("perencana", "plan"),
        },
        peluncurSlot,
        kuota: gerbangKuota,
        idSesi: () => randomUUID(),
        setelahSesi: (slot, sesi) => jembatan.cabut(slot, sesi),
        // Slot yang dipegang akhir pohon dilihat penjadwal sebagai terisi (tak memakai jatah harian untuk SLOT_AKTIF).
        slotDipegang: slotSedangDipegang,
        ...(pohonAktif && {
          akhiriPohon: (slot, sesi) => akhiriPohonSetelahSesi(konfigPohon, slot, sesi),
        }),
        catat,
        ...o.timpa,
      };
      const s = new SiklusDaemon(konfig);
      siklus = s;
      const pwa =
        uidPwa === undefined
          ? undefined
          : new ServerPwa({
              socketPath: join(dirPwa, "pwa.sock"),
              modeSocket: 0o660,
              uidPwa,
              ...(kp.pwaCgroup && { cgroupPwa: kp.pwaCgroup }),
              peer: o.peer ?? new PemeriksaPeerHelper(),
              penyedia: new PenyediaPwaDaemon({
                kendali: konfig.kendali,
                harian: konfig.harian,
                unit: konfig.unit ?? unit,
                penghenti,
                kuota: gerbangKuota,
                // Alur daemon = sumber PR/head/putaran/kode (Cairn hanya punya `pr`/`head_sha` bila MC2
                // aktif; tanpa ini task selesai tampil tanpa PR di PWA).
                tugas: sumberTugasDaemon({
                  antrean: () => cairn.daftar(),
                  sesiBerjalan: () => status.sesiBerjalan(),
                  alur: () => status.daftarAlur(),
                  pr: (t) => status.prTask(t)?.pr ?? null,
                }),
                // Jeda dulu (di penyedia), lalu batalkan sesi proses ini, lalu stop unit.
                batalkan: (t) => s.batalkanSesi(t),
                // v3 arahan: repo/project = konfigurasi daemon yang sama dengan penjadwal perencana.
                arahan: sumberArahanDaemon({ status, repo: k.repo, project: k.project }),
              }),
              catat: (x) => catat({ ...x, sumber: "pwa" }),
            });
      if (!pwa) catat({ kejadian: "pwa_tak_dipasang", dir: dirPwa });
      return {
        siklus: s,
        mulaiServer: async () => {
          const hentiJembatan = await jembatan.mulai();
          if (pwa)
            try {
              await pwa.mulai();
            } catch (e) {
              await hentiJembatan();
              throw e;
            }
          // Pemantau kuota SENDIRI (~60 dtk), terpisah dari interval siklus dan langkah lambat (Cairn/GitHub/probe):
          // plafon tetap ditegakkan tepat waktu. Galat dicatat; tak pernah menjatuhkan daemon.
          let pantauJalan = false;
          const pemantau = setInterval(() => {
            if (pantauJalan) return;
            pantauJalan = true;
            gerbangKuota
              .pantau(true)
              .catch(() => catat({ kejadian: "kuota_pantau_galat" }))
              .finally(() => {
                pantauJalan = false;
              });
          }, PANTAU_KUOTA_MS);
          pemantau.unref();
          // Sapuan pohon sesi yang tak diakhiri alur biasa (daemon crash, akhir gagal): sekali saat start
          // (latar, tak menahan start) lalu berkala. Galat tak pernah menjatuhkan daemon.
          let sapuJalan = false;
          const gagalSampai = new Map<string, { n: number; sampaiMs: number }>();
          const sapuPohon = () => {
            if (!pohonAktif || sapuJalan) return;
            sapuJalan = true;
            sapuPohonSesi({
              ...konfigPohon,
              gagalSampai,
              hidup: () => new Set(s.berjalan().map((b) => b.sesi)),
              slotHidup: () =>
                new Set<string>([
                  ...s.berjalan().map((b) => b.slot),
                  ...(probeBerjalan ? ["plan"] : []),
                ]),
              unitAktif: () => new SumberUnitSystemd(o.systemctlPohon).daftarUnitAktif(),
            })
              .catch(() => catat({ kejadian: "pohon_sesi_sapuan_galat" }))
              .finally(() => {
                sapuJalan = false;
              });
          };
          const penyapu = setInterval(sapuPohon, o.intervalSapuPohonMs ?? INTERVAL_SAPU_POHON_MS);
          penyapu.unref();
          sapuPohon();
          return async () => {
            clearInterval(pemantau);
            clearInterval(penyapu);
            await Promise.allSettled([pwa?.henti(), hentiJembatan()]);
          };
        },
        rekonsiliasi: [
          {
            repo: k.repo,
            holder: konfig.holder,
            cairn,
            github,
            mirror,
            alarm,
            harapan: status,
            catatan: status,
            akunDaemon: kp.akunGithub,
          },
        ],
      };
    };
  };
}
