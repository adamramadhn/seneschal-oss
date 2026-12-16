import type { ItemAntrean } from "../antrean/cairn.js";
import type { Alarm } from "../antrean/proses.js";
import { GalatPenjadwal } from "../penjadwal/galat.js";
import type { PenghitungHarian } from "../penjadwal/harian.js";
import type { KendaliJeda } from "../penjadwal/jeda.js";
import {
  JENIS_SLOT,
  type PenghentiSesi,
  parseNamaUnit,
  rekonstruksiSlot,
  SLOT,
  type Slot,
  type SumberUnit,
} from "../penjadwal/slot.js";
import {
  type ArahanPwa,
  type ArgArahan,
  BATAS_KONTRAK,
  GalatOpPwa,
  type HasilArahanPwa,
  type KuotaPwa,
  RE_REPO_PWA,
  type StatusPwa,
  type TargetHenti,
  type TugasPwa,
} from "../pwa/kontrak.js";
import type { PenyediaPwa } from "../pwa/server.js";
import { type FaseAlur, MAKS_PUTARAN_ALUR, RE_KODE_STATUS } from "./fase.js";
import type { RingkasanKuota } from "./gerbang-kuota.js";
import { GalatStatus, STATUS_PERMINTAAN, type StatusDaemon } from "./status.js";

const RE_TASK = /^T-[1-9][0-9]{0,8}$/;
const RE_SHA = /^[0-9a-f]{40}$/;
const prSah = (x: unknown): number | null =>
  typeof x === "number" && Number.isSafeInteger(x) && x > 0 ? x : null;
const iso = (ms: number): string | null => {
  const d = new Date(ms);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
};

/** Sumber daftar tugas untuk PWA (catatan antrean daemon + Cairn). Keluaran divalidasi server. */
export interface SumberTugas {
  tugas(): Promise<TugasPwa[]>;
}

/** Sumber op v3 `arahan`/`arahan_daftar` (status lokal daemon). Keluaran divalidasi server. */
export interface SumberArahan {
  buat(a: ArgArahan): HasilArahanPwa;
  daftar(): ArahanPwa[];
}

/** Sumber op v4 `kuota`/`atur_ambang` (`GerbangKuota`). */
export interface SumberKuota {
  readonly plafon: number;
  ringkasan(): RingkasanKuota;
  aturAmbang(baru: number, peerUid: number | null): Promise<RingkasanKuota>;
}

export interface OpsiPenyediaPwa {
  /** v4: kuota mingguan runtime. Tanpa = op `kuota`/`atur_ambang` → `GAGAL_INTERNAL`. */
  kuota?: SumberKuota;
  kendali: KendaliJeda;
  harian: PenghitungHarian;
  unit: SumberUnit;
  /** Produksi: `PenghentiSesiSystemd` (stop unit = cgroup, P5). */
  penghenti: PenghentiSesi;
  tugas: SumberTugas;
  /** v3: permintaan perencanaan dari PWA (`sumberArahanDaemon`). Tanpa = op `arahan*` → `GAGAL_INTERNAL`. */
  arahan?: SumberArahan;
  /**
   * M5b-5 PR-3: batalkan sesi PROSES INI di slot target (`SiklusDaemon.batalkanSesi`): sesi yang belum
   * menyalakan unit tak pernah dimulai, yang sudah menyala dihentikan peluncurnya. Dipanggil SESUDAH jeda
   * tercatat (task yang dibatalkan tak dijadwalkan ulang dan tak memakai jatah harian lagi).
   */
  batalkan?: (target: TargetHenti) => number;
  jam?: () => Date;
}

/**
 * Adaptor `PenyediaPwa` (A5, §6.1) di atas kendali M5a1: jeda/lanjut = `KendaliJeda` (tulis atomik, lalu
 * DIBACA ULANG: bila status sesudahnya tak sesuai → melempar, server menjawab `GAGAL_INTERNAL`, tak pernah
 * melaporkan jeda yang tak terjadi), reset harian = `PenghitungHarian.reset`, slot = `rekonstruksiSlot`
 * (unit systemd = sumber kebenaran, §6.2), henti paksa = `PenghentiSesi` (stop unit). Galat apa pun
 * dilempar (bukan dilonggarkan); `status` tak pernah menyegel berkas harian (`intip`).
 */
export class PenyediaPwaDaemon implements PenyediaPwa {
  constructor(private readonly o: OpsiPenyediaPwa) {}

  async status(): Promise<StatusPwa> {
    const j = this.o.kendali.baca();
    const h = this.o.harian.intip();
    const { tabel, anomali } = await rekonstruksiSlot(this.o.unit);
    const waktu = iso((this.o.jam?.() ?? new Date()).getTime());
    if (!waktu) throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "jam tidak valid");
    return {
      jeda: j.terjeda ? { terjeda: true, sebab: j.sebab } : { terjeda: false, sebab: null },
      harian: h.boleh
        ? { maks: this.o.harian.maks, sisa: Math.min(h.sisa, this.o.harian.maks), alasan: null }
        : { maks: this.o.harian.maks, sisa: 0, alasan: h.alasan },
      slot: SLOT.map((slot) => ({
        slot,
        jenis: JENIS_SLOT[slot],
        sesi: tabel.pemegang(slot) ?? null,
      })),
      anomaliSlot: anomali,
      waktu,
    };
  }

  /** v4: ringkasan kuota + jeda manual (independen: tak pernah diubah kuota). */
  async kuota(): Promise<KuotaPwa> {
    if (!this.o.kuota) throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "kuota tak dikonfigurasi");
    return this.kuotaPwa(this.o.kuota.ringkasan());
  }

  /** v4: di atas plafon root → `AMBANG_DI_ATAS_PLAFON` (tak ada yang ditulis); selain itu audit di `GerbangKuota`. */
  async aturAmbang(ambang: number, peer: { uid: number }): Promise<KuotaPwa> {
    const k = this.o.kuota;
    if (!k) throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "kuota tak dikonfigurasi");
    if (!Number.isSafeInteger(ambang) || ambang < 1)
      throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "ambang tidak valid");
    if (ambang > k.plafon) throw new GalatOpPwa("AMBANG_DI_ATAS_PLAFON");
    return this.kuotaPwa(await k.aturAmbang(ambang, peer.uid >= 0 ? peer.uid : null));
  }

  private kuotaPwa(r: RingkasanKuota): KuotaPwa {
    return { ...r, jedaManual: this.o.kendali.baca().terjeda };
  }

  async tugas(): Promise<{ tugas: TugasPwa[] }> {
    const t = await this.o.tugas.tugas();
    return { tugas: t.slice(0, BATAS_KONTRAK.tugas) };
  }

  /**
   * v3: TIDAK memeriksa jeda/batas harian: permintaan hanya dicatat `baru`; penjadwal baru memulai sesi
   * perencana sesudah `lanjut` dan bila jatah harian/slot `plan`/sumber daya mengizinkan (sama dengan sesi lain).
   */
  async arahan(a: ArgArahan): Promise<HasilArahanPwa> {
    if (!this.o.arahan) throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "arahan tak dikonfigurasi");
    return this.o.arahan.buat(a);
  }

  async arahanDaftar(): Promise<{ arahan: ArahanPwa[] }> {
    if (!this.o.arahan) throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "arahan tak dikonfigurasi");
    return { arahan: this.o.arahan.daftar().slice(0, BATAS_KONTRAK.arahan) };
  }

  /** Wajib melempar bila jeda tidak tercatat (#67/#72): `semua` hanya menghentikan sesi SESUDAH ini. */
  async jeda(): Promise<StatusPwa> {
    this.jedaTercatat();
    return this.status();
  }

  private jedaTercatat(): void {
    this.o.kendali.jeda();
    if (this.o.kendali.baca().terjeda !== true)
      throw new GalatPenjadwal("TULIS_STATUS_GAGAL", "jeda tidak tercatat");
  }

  async lanjut(): Promise<StatusPwa> {
    this.o.kendali.lanjut();
    if (this.o.kendali.baca().terjeda !== false)
      throw new GalatPenjadwal("TULIS_STATUS_GAGAL", "lanjut tidak tercatat");
    return this.status();
  }

  async resetHarian(): Promise<StatusPwa> {
    this.o.harian.reset();
    return this.status();
  }

  /**
   * M5b-5 PR-3: henti paksa SELALU menjeda lebih dulu (juga per slot): tanpa jeda, task yang sesinya dihentikan
   * langsung dijadwalkan ulang siklus berikut dan memakai jatah harian lagi. Jeda tak tercatat → melempar,
   * tak ada yang dihentikan. Lalu `batalkan` (sesi proses ini: sebelum unit menyala = tak dimulai), lalu
   * stop SEMUA unit sesi di slot target (`semua` = semua slot). Daftar diambil dari
   * unit mentah (`parseNamaUnit`), bukan tabel slot: dua unit di satu slot atau satu id di dua slot (anomali)
   * ikut dihentikan (review #83 W1). Stop paralel (`allSettled`, S1): waktu tak dijumlah per unit. Galat
   * stop pertama dilempar; sesudahnya unit dibaca ulang dan bila masih ada unit di slot target (atau nama
   * berawalan sesi yang tak terurai) → `SLOT_ANOMALI` (server menjawab `GAGAL_INTERNAL`, bukan ok palsu).
   */
  async hentiPaksa(target: TargetHenti): Promise<StatusPwa> {
    const slot: readonly Slot[] = target === "semua" ? SLOT : [target];
    if (!slot.every((s) => (SLOT as readonly string[]).includes(s)))
      throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "slot tidak valid");
    this.jedaTercatat();
    this.o.batalkan?.(target);
    const unitTarget = async () => {
      let mentah: unknown[];
      try {
        const u: unknown = await this.o.unit.daftarUnitAktif();
        if (!Array.isArray(u)) throw 0;
        mentah = Array.from(u);
      } catch {
        throw new GalatPenjadwal("UNIT_TAK_TERBACA", "daftar unit tidak terbaca");
      }
      const kena: { slot: Slot; id: string }[] = [];
      let takTerurai = false;
      for (const n of mentah) {
        if (typeof n !== "string" || !n.startsWith("seneschal-sesi-")) continue;
        const u = parseNamaUnit(n);
        if (!u) takTerurai = true;
        else if (slot.includes(u.slot)) kena.push(u);
      }
      return { kena, takTerurai };
    };
    const { kena } = await unitTarget();
    const hasil = await Promise.allSettled(
      kena.map((u) => this.o.penghenti.hentikan(u.slot, u.id, true)),
    );
    const gagal = hasil.find((h): h is PromiseRejectedResult => h.status === "rejected");
    if (gagal) throw gagal.reason;
    const sisa = await unitTarget();
    if (sisa.kena.length > 0 || sisa.takTerurai)
      throw new GalatPenjadwal(
        "SLOT_ANOMALI",
        "unit sesi masih ada / tak terurai sesudah henti paksa",
      );
    return this.status();
  }
}

/** Sesi berjalan menurut status daemon (`StatusDaemon.sesiBerjalan`). */
interface SesiBerjalan {
  sesi: string;
  task: string;
  slot: string;
  mulaiMs: number;
  putaran?: number;
}

/** Alur task menurut status daemon (`StatusDaemon.daftarAlur`, mesin status §3 `fase.ts`). */
export interface AlurPwa {
  task: string;
  repo: string;
  fase: FaseAlur;
  putaran: number;
  head: string | null;
  pr: number | null;
  kode: string | null;
  diperbaruiMs: number;
}

const STATUS_ANTREAN: Readonly<Record<ItemAntrean["status"], TugasPwa["status"]>> = {
  waiting: "antre",
  ready: "di_antrean_merge",
  ci: "di_antrean_merge",
  merged: "selesai",
  halted: "berhenti",
};

/**
 * Fase alur → status PWA. `pekerja` tanpa sesi berjalan = `antre` (menunggu slot/jatah/jeda); `pemilik` =
 * menunggu kartu sensitif di `/ledger` (atau langkah pasca-review berikutnya). Sesi berjalan → `berjalan`.
 */
const STATUS_FASE: Readonly<Record<FaseAlur, TugasPwa["status"]>> = {
  pekerja: "antre",
  ci: "menunggu_ci",
  review: "menunggu_review",
  pemilik: "menunggu_pemilik",
  antre: "di_antrean_merge",
  selesai: "selesai",
  berhenti: "berhenti",
};
const TERMINAL: readonly TugasPwa["status"][] = ["selesai", "berhenti"];
const putaranSah = (x: unknown): number | null =>
  Number.isSafeInteger(x) && (x as number) >= 0 && (x as number) <= MAKS_PUTARAN_ALUR
    ? (x as number)
    : null;
const kodeSah = (x: unknown): string | null =>
  typeof x === "string" && RE_KODE_STATUS.test(x) ? x : null;
const repoSah = (x: unknown): string | null =>
  typeof x === "string" && RE_REPO_PWA.test(x) ? x : null;

/**
 * Daftar tugas PWA (kontrak v2). Sumber, dari yang paling dipercaya:
 * 1. alur daemon (`alur`, tabel status SQLite): fase → status, PR, head, putaran, kode terakhir, repo;
 * 2. item antrean Cairn: task tanpa alur, dan status `merged`/`halted` untuk alur yang masih `antre`
 *    (alur tersangkut sampai siklus berikut mencocokkannya); PR/head Cairn hanya mengisi yang kosong
 *    (Cairn hanya mengirim `pr`/`head_sha` bila MC2 aktif);
 * 3. `pr(task)` (tabel `pr` daemon) bila PR masih kosong;
 * 4. sesi berjalan: status `berjalan` + slot (task `T-n` saja).
 * Cairn tak terjangkau → hanya bila ada sumber alur, daftar dibangun tanpa item Cairn (tak melempar).
 * Tanpa teks bebas (A6): hanya id, enum, angka, SHA, waktu. Entri tak sah dilewati / nilai tak sah → null
 * (server tetap memvalidasi ulang). Urut: berjalan, lalu yang belum selesai, lalu selesai/berhenti; dalam
 * kelompok terbaru dulu; ≤ batas kontrak (yang dipotong hanya task terminal lama, #83 C2).
 */
export function sumberTugasDaemon(o: {
  antrean: () => Promise<readonly ItemAntrean[]>;
  sesiBerjalan: () => readonly SesiBerjalan[];
  alur?: () => readonly AlurPwa[];
  pr?: (task: string) => number | null;
}): SumberTugas {
  return {
    async tugas() {
      const per = new Map<string, TugasPwa & { ms: number }>();
      // #83 C1: hasil `o.pr` divalidasi seperti `i.pr` (0/NaN/pecahan → null, tak menolak seluruh jawaban).
      const prDari = (task: string) => {
        try {
          return prSah(o.pr?.(task));
        } catch {
          return null;
        }
      };
      const cairn = new Map<
        string,
        { urutan: number; status: TugasPwa["status"]; repo: string | null }
      >();
      // Alur daemon (lokal) ada → Cairn tak terjangkau tidak menggagalkan seluruh daftar: task beralur tetap
      // tampil (status menurut daemon). Tanpa sumber alur, galat Cairn tetap dilempar (`GAGAL_INTERNAL`).
      let antrean: readonly ItemAntrean[];
      if (o.alur)
        try {
          antrean = await o.antrean();
        } catch {
          antrean = [];
        }
      else antrean = await o.antrean();
      const daftar: readonly ItemAntrean[] = Array.isArray(antrean) ? antrean : [];
      for (const i of daftar) {
        if (typeof i !== "object" || i === null) continue;
        const ms = typeof i.diperbarui === "string" ? Date.parse(i.diperbarui) : Number.NaN;
        const diperbarui = iso(ms);
        // #83 S2: hanya kunci milik peta (`constructor`/`toString`/`__proto__` lewat prototipe tak lolos);
        // status tak dikenal = entri itu saja dibuang.
        const status =
          typeof i.status === "string" && Object.hasOwn(STATUS_ANTREAN, i.status)
            ? STATUS_ANTREAN[i.status]
            : undefined;
        if (typeof i.task !== "string" || !RE_TASK.test(i.task) || !diperbarui || !status) continue;
        // Beberapa item per task (antre ulang sesudah halted): yang `urutan`-nya terbesar menang.
        const urutan = Number.isSafeInteger(i.urutan) ? i.urutan : -1;
        // Review #127: kunci task + repo (ID task bisa sama antar repo; item repo lain tak menimpa).
        const kc = `${i.task} ${repoSah(i.repo) ?? ""}`;
        const lama = cairn.get(kc);
        if (lama && lama.urutan > urutan) continue;
        cairn.set(kc, { urutan, status, repo: repoSah(i.repo) });
        const head = typeof i.head_sha === "string" && RE_SHA.test(i.head_sha) ? i.head_sha : null;
        per.set(i.task, {
          task: i.task,
          status,
          slot: null,
          pr: prSah(i.pr),
          head,
          diperbarui,
          repo: repoSah(i.repo),
          putaran: null,
          kode: null,
          ms,
        });
      }
      for (const a of o.alur?.() ?? []) {
        if (typeof a !== "object" || a === null) continue;
        const diperbarui = iso(a.diperbaruiMs);
        const status =
          typeof a.fase === "string" && Object.hasOwn(STATUS_FASE, a.fase)
            ? STATUS_FASE[a.fase]
            : undefined;
        if (typeof a.task !== "string" || !RE_TASK.test(a.task) || !diperbarui || !status) continue;
        const lama = per.get(a.task);
        const c = cairn.get(`${a.task} ${repoSah(a.repo) ?? ""}`) ?? cairn.get(`${a.task} `);
        // Alur `antre` sementara Cairn sudah merged/halted: Cairn lebih baru (alur menyusul siklus berikut).
        // Review #127: item Cairn hanya untuk repo alur yang sama (ID task bisa sama antar repo).
        const pakaiCairn = a.fase === "antre" && c !== undefined && TERMINAL.includes(c.status);
        per.set(a.task, {
          task: a.task,
          status: pakaiCairn && c ? c.status : status,
          slot: null,
          pr: prSah(a.pr) ?? lama?.pr ?? null,
          head:
            (typeof a.head === "string" && RE_SHA.test(a.head) ? a.head : null) ??
            lama?.head ??
            null,
          diperbarui,
          repo: repoSah(a.repo) ?? lama?.repo ?? null,
          putaran: putaranSah(a.putaran),
          kode: pakaiCairn ? null : kodeSah(a.kode),
          ms: a.diperbaruiMs,
        });
      }
      for (const t of per.values()) if (t.pr === null) t.pr = prDari(t.task);
      for (const s of o.sesiBerjalan()) {
        const diperbarui = iso(s.mulaiMs);
        if (!RE_TASK.test(s.task) || !diperbarui || !(SLOT as readonly string[]).includes(s.slot))
          continue;
        const lama = per.get(s.task);
        per.set(s.task, {
          task: s.task,
          status: "berjalan",
          slot: s.slot as Slot,
          pr: lama?.pr ?? prDari(s.task),
          head: lama?.head ?? null,
          diperbarui,
          repo: lama?.repo ?? null,
          putaran: lama?.putaran ?? putaranSah(s.putaran),
          // Kode terakhir tetap ditampilkan: sebab putaran perbaikan yang sedang dikerjakan.
          kode: lama?.kode ?? null,
          ms: s.mulaiMs,
        });
      }
      // #83 C2: sesi berjalan didahulukan, lalu yang masih aktif, agar batas 200 entri hanya membuang
      // task terminal lama.
      const urut = (t: TugasPwa) =>
        t.status === "berjalan" ? 0 : TERMINAL.includes(t.status) ? 2 : 1;
      return [...per.values()]
        .sort((a, b) => urut(a) - urut(b) || b.ms - a.ms || (a.task < b.task ? -1 : 1))
        .slice(0, BATAS_KONTRAK.tugas)
        .map(({ ms: _ms, ...t }) => t);
    },
  };
}

/**
 * Op v3 di atas `StatusDaemon`: repo dan project = KONFIG daemon (`SENESCHAL_REPO`/`SENESCHAL_PROJECT`, yang
 * juga dipakai penjadwal: hanya permintaan repo daemon yang dijadwalkan), tak pernah dari klien.
 * `buat`: `buatPermintaan` dengan kunci (idempoten); `STATUS_KUNCI_BENTROK` → `GalatOpPwa("KUNCI_BENTROK")`,
 * `STATUS_ANTREAN_PENUH` → `GalatOpPwa("ANTREAN_ARAHAN_PENUH")`;
 * status yang dikembalikan = status permintaan saat ini. `daftar`: ≤ 50 terbaru, tanpa teks.
 */
export function sumberArahanDaemon(o: {
  status: Pick<StatusDaemon, "buatPermintaan" | "permintaan" | "daftarPermintaan">;
  repo: string;
  project: string;
}): SumberArahan {
  return {
    buat(a) {
      let id: string;
      try {
        id = o.status.buatPermintaan({
          repo: o.repo,
          project: o.project,
          teks: a.teks,
          kunci: a.kunci,
        });
      } catch (e) {
        if (e instanceof GalatStatus && e.kode === "STATUS_KUNCI_BENTROK")
          throw new GalatOpPwa("KUNCI_BENTROK");
        if (e instanceof GalatStatus && e.kode === "STATUS_ANTREAN_PENUH")
          throw new GalatOpPwa("ANTREAN_ARAHAN_PENUH");
        throw e;
      }
      const p = o.status.permintaan(id);
      if (!p) throw new GalatStatus("STATUS_RUSAK", "permintaan baru tak terbaca");
      return { permintaan: id, status: p.status };
    },
    daftar() {
      const hasil: ArahanPwa[] = [];
      for (const r of o.status.daftarPermintaan(o.repo, BATAS_KONTRAK.arahan)) {
        const dibuat = iso(r.dibuatMs);
        if (!/^P-[1-9][0-9]{0,8}$/.test(r.id) || !dibuat) continue;
        if (!(STATUS_PERMINTAAN as readonly string[]).includes(r.status)) continue;
        hasil.push({
          id: r.id,
          status: r.status,
          kode: kodeSah(r.kode),
          dibuat,
          task:
            r.status === "diterapkan" && typeof r.induk === "string" && RE_TASK.test(r.induk)
              ? r.induk
              : null,
        });
      }
      return hasil;
    },
  };
}

const teksSah = (x: unknown, re: RegExp): x is string => typeof x === "string" && re.test(x);
const RE_KODE_ALARM = /^[A-Za-z0-9_:.-]{1,128}$/;
const RE_REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;

/**
 * `Alarm` (W3) ke journal daemon: satu kejadian terstruktur tanpa teks bebas (repo, task, kode tetap,
 * `pascaMerge`). Kanal push/chat ke PWA = versi kontrak berikutnya (A6, M6). Nilai tak sah diganti
 * penanda tetap, bukan diteruskan. Tak pernah melempar (galat alarm ditelan proses antrean).
 */
export function alarmJournal(catat: (k: Record<string, unknown>) => void): Alarm {
  return {
    async kirim(a) {
      try {
        catat({
          kejadian: "alarm",
          // #83 S3: hanya string asli (objek ber-`toString` tak lolos lewat koersi `RegExp.test`).
          repo: teksSah(a?.repo, RE_REPO) ? a.repo : "?",
          ...(a?.repoAlur !== undefined && {
            repoAlur: teksSah(a.repoAlur, RE_REPO) ? a.repoAlur : "?",
          }),
          task: teksSah(a?.task, RE_TASK) ? a.task : "?",
          kode: teksSah(a?.kode, RE_KODE_ALARM) ? a.kode : "KODE_TIDAK_VALID",
          pascaMerge: a?.pascaMerge === true,
        });
      } catch {}
    },
  };
}
