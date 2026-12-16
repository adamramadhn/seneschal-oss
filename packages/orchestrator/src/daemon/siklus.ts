import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { langkahPekerja } from "../alur/pekerja.js";
import { KODE_MENUNGGU_SPEC, langkahPascaReview, langkahReview, nilaiCI } from "../alur/review.js";
import type { KlienAntrean } from "../antrean/cairn.js";
import type { MirrorAntrean } from "../antrean/mirror.js";
import { type Alarm, langkahAntrean } from "../antrean/proses.js";
import type { Effort } from "../argumen.js";
import { bacaBriefDariMirror } from "../brief.js";
import { ambilFaktaDiff } from "../gerbang/diff.js";
import { CABANG_BASE } from "../git/cabang.js";
import { gitOk, type KonfigGit } from "../git/jalankan.js";
import type { KlienGitHub, KlienGitHubAntrean } from "../github/klien.js";
import { approvalEfektif } from "../kartu/approval.js";
import { type KirimCairn, klienApproval } from "../kartu/cairn.js";
import { gerbangM3c, kriteriaEfektif } from "../kartu/gerbang.js";
import type { Peluncur } from "../peluncur.js";
import { GalatPenjadwal } from "../penjadwal/galat.js";
import { type PenghitungHarian, simpanMaksHarian } from "../penjadwal/harian.js";
import type { KendaliJeda } from "../penjadwal/jeda.js";
import { type HasilKuota, putuskan, type TaskSiap } from "../penjadwal/keputusan.js";
import {
  type JenisSlot,
  rekonstruksiSlot,
  type Slot,
  type SumberUnit,
  TabelSlot,
} from "../penjadwal/slot.js";
import type { HasilGerbang } from "../penjadwal/sumberdaya.js";
import { hapusCloneReview, siapkanCloneReview } from "../reviewer/clone.js";
import type { HeadPasca } from "../reviewer/head-pasca.js";
import { type FaseAlur, KODE_TASK_DIBATALKAN, type PeristiwaAlur } from "./fase.js";
import type { HasilGerbangKuota } from "./gerbang-kuota.js";
import { KODE_TANPA_COBA, langkahPerencanaan } from "./perencanaan.js";
import type { AlurTercatat, StatusDaemon } from "./status.js";

/** Opsi giliran per jenis sesi (peluncur produksi: systemd terdaftar; lokal: `PeluncurLokal` + `lokalDisengaja`). */
export interface GiliranJenis {
  peluncur: Peluncur;
  lokalDisengaja?: true;
  cwdNetral: string;
  dirLog: string;
  /** Model reviewer/perencana. Pekerja: DIABAIKAN, model dari `MODEL_PEKERJA` (`langkahPekerja`, #79 S3). */
  model: string;
  effort: Effort;
  batasWaktuDetik: number;
  biner?: string;
  envSumber?: Readonly<Record<string, string | undefined>>;
}

/** Ruang spool satu sesi: jalur daemon + jalur sebagaimana terlihat sesi + clone (host). */
export interface RuangSesi {
  masuk: string;
  keluar: string;
  /** `deps`: jalur `node_modules` offline read-only di sesi (hanya spool sandbox; lihat `ruangSpool`). */
  jalurSesi: { bundle: string; kerja: string; keluar: string; deps?: string };
  /** Clone yang di-`--add-dir`-kan (jalur SESI): pekerja = kerja; rev/plan = clone baca-saja. */
  clone: string;
  /**
   * Z18 (produksi, W2 #111): berkas HEAD clone rev/plan yang dicatat helper pasca (root) sesudah giliran.
   * Wajib bersama `cloneSesi` untuk reviewer/perencana; daemon tak menjalankan git pada clone milik slot.
   */
  headPasca?: HeadPasca;
  /**
   * Z18 (produksi): `clone` hanya ada di namespace kotak (helper pra) → runner memeriksa bentuk jalurnya saja
   * (`Pembatas.cloneSesi`); wrapper kotak membangun `--add-dir` sendiri dari `pohonSesi`.
   */
  cloneSesi?: boolean;
  /** Jalur lokal: siapkan clone rev/plan dari bundle (sandbox: helper pra, Z15). */
  siapkanClone?: (bundle: string, ref: string) => Promise<void>;
  /** Dipanggil sesudah sesi selesai (mis. hapus clone baca-saja lokal). */
  selesai?: () => void;
}

/** Gerbang kuota mingguan untuk siklus (`GerbangKuota`; titik injeksi tes). */
export interface KuotaSiklus {
  /** Tiap langkah: pantau bacaan (cache 60 dtk, tanpa probe), terapkan plafon/ambang. */
  pantau(): Promise<void>;
  /** Sebelum memulai sesi baru: bacaan segar (probe bila perlu) lalu ambang. */
  gerbangMulai(): Promise<HasilGerbangKuota>;
}

export interface KonfigSiklus {
  repo: string;
  /** Proyek Cairn tempat task repo ini ditemukan (`PRJ-n`). */
  project: string;
  status: StatusDaemon;
  kendali: KendaliJeda;
  harian: PenghitungHarian;
  /** `gerbangSumberDaya` (§4.5); galat = tunda (U1). */
  sumberDaya: () => Promise<HasilGerbang>;
  /** Sumber unit aktif (produksi `SumberUnitSystemd`); bawaan = sesi berjalan siklus ini (jalur lokal). */
  unit?: SumberUnit;
  /**
   * Gerbang kuota mingguan runtime. Produksi (perakitan) SELALU memasangnya; tanpa = tanpa gerbang kuota (tes
   * siklus lama). Gagal-tertutup: galat gerbang = sesi baru ditahan `KUOTA_TAK_TERBACA`.
   */
  kuota?: KuotaSiklus;
  /** Cairn token `system` (kartu, approval, task, transisi). */
  kirimCairn: KirimCairn;
  antrean: KlienAntrean;
  github: KlienGitHub & KlienGitHubAntrean;
  mirror: MirrorAntrean;
  git: KonfigGit;
  mirrorPath: string;
  dirKarantina: string;
  wajib: readonly string[];
  alarm: Alarm;
  holder: string;
  akunDaemon: string;
  batasTungguMs: number;
  ruang: (jenis: JenisSlot, slot: Slot, sesi: string, task: string) => RuangSesi;
  sesi: Readonly<Record<JenisSlot, GiliranJenis>>;
  /**
   * Produksi (M5b-5): peluncur PER SLOT (p1/p2 = unit `seneschal-sesi-<slot>@` masing-masing; rev/plan =
   * peluncur sandbox terdaftar slot itu). Menimpa `sesi[jenis].peluncur`. Tanpa = peluncur per jenis (lokal).
   */
  peluncurSlot?: (slot: Slot) => Peluncur;
  idSesi: () => string;
  aturanRepo?: string;
  maksMulai?: number;
  jam?: () => number;
  /** Sesudah tiap sesi (mis. `ServerJembatan.cabutKapabilitas`, J2). */
  setelahSesi?: (slot: Slot, sesi: string) => void;
  /**
   * Akhiri pohon sesi sesudah SELURUH alur sesi selesai (bundle/stream/status sudah diambil). Dipanggil selagi
   * sesi masih terdaftar berjalan (slot/task tak dipakai ulang di tengah akhir); tak boleh melempar, dan
   * galatnya diabaikan (sisa disapu rekonsiliasi pohon sesi).
   */
  akhiriPohon?: (slot: Slot, sesi: string) => Promise<void>;
  /** Slot yang dipegang pekerjaan di luar siklus (mis. akhir pohon dari sapuan): dianggap terisi oleh penjadwal. */
  slotDipegang?: () => ReadonlySet<Slot>;
  catat?: (k: Record<string, unknown>) => void;
}

interface Pekerjaan {
  slot: Slot;
  sesi: string;
  jenis: JenisSlot;
  janji: Promise<void>;
  /** S4: abort sesi ini (henti paksa slot): sebelum unit menyala = tak dimulai; sesudahnya = unit di-stop. */
  batal: AbortController;
}

const RE_TASK = /^T-[1-9][0-9]{0,8}$/;
const tanpaModel = <T extends { model?: unknown }>(g: T): Omit<T, "model"> => {
  const { model: _, ...sisa } = g;
  return sisa;
};
const URUT_STATUS = ["spec", "desain", "kontrak", "build"] as const;
type InfoBatasLaju = { task: string; sesi: string; resetsAtMs?: number; jenis?: string };
/** Jeda bila `rate_limit_event` tanpa `resetsAt` sah. */
export const JEDA_LAJU_BAWAAN_MS = 30 * 60 * 1000;
/** Plafon jeda (batas mingguan bisa reset beberapa hari lagi). */
export const JEDA_LAJU_MAKS_MS = 8 * 24 * 60 * 60 * 1000;
/**
 * Review #108 S2: jeda minimal BATAS_LAJU beruntun dalam satu episode = 5 menit × 2^(n-1), plafon 6 jam
 * (resetsAt lampau/salah tak menghasilkan ulang tiap menit).
 */
export const JEDA_LAJU_MIN_MS = 5 * 60 * 1000;
export const JEDA_LAJU_BACKOFF_MAKS_MS = 6 * 60 * 60 * 1000;
/** Penjelasan butir gerbang untuk brief pekerja (#90 S3); teks daemon, dikutip sebagai data. */
const PENJELASAN_GERBANG: Readonly<Record<string, string>> = {
  CAKUPAN:
    "Diff menyentuh berkas di luar cakupan kontrak atau melebihi maks_baris: kembalikan perubahan ke dalam cakupan kartu kontrak (atau minta pemilik memperluas kontrak).",
  TODO: "TODO baru wajib berbentuk TODO(PND-n) dengan pending PND-n yang masih open di Cairn: buat pending lewat jembatan MCP atau hapus TODO-nya.",
  PENERIMAAN:
    "Setiap kriteria penerimaan ke-i wajib dinamai penanda KP-<i> di tes yang DITAMBAHKAN pada berkas tes yang dijalankan CI (bukan komentar/skip/fixture); nomor yang kurang tercantum di kode.",
};
const petunjukGerbang = (kode: string): string => {
  const butir = kode.split(":")[1] ?? "";
  return JSON.stringify({
    sumber: "gerbang merge daemon (bukan reviewer)",
    kode,
    penjelasan: PENJELASAN_GERBANG[butir] ?? "Perbaiki sesuai kode gerbang di atas.",
  });
};
/**
 * Kode `langkahPekerja` yang PERMANEN (masukan daemon/Cairn tak sah: mengulang sesi tak mengubahnya) →
 * `gagal_permanen` (berhenti + lapor). Selebihnya (spawn, batas waktu, bundle/karantina, push/PR, git)
 * = `pekerja_gagal`, diulang ≤ `MAKS_COBA_ALUR`.
 */
const KODE_PEKERJA_PERMANEN: ReadonlySet<string> = new Set([
  "ARGUMEN_TIDAK_VALID",
  "BRIEF_TIDAK_VALID",
]);

/**
 * Siklus daemon M5a2 (§3, §6.1): satu `langkah()` = (1) temukan task repo yang approval spec+kontraknya
 * efektif, naikkan ke `build`, daftarkan alur; (2) langkah tanpa slot: CI head X (`nilaiCI`), pasca-review
 * (kartu sensitif → task `review` → enqueue), antrean merge (`langkahAntrean` HANYA dengan `gerbangM3c`, W4);
 * (3) penjadwal (`putuskan`) atas pekerja/reviewer/perencana: slot dialokasikan → `harian.catatMulai()`
 * (gagal/habis = tak dimulai) → sesi berjalan di latar (`tunggu()` menunggu semuanya). Sesi selesai →
 * peristiwa ke mesin status alur (`transisiAlur`, CAS); `berhenti` → alarm. Galat satu langkah tak
 * menghentikan langkah lain (dicatat).
 */
export class SiklusDaemon {
  private readonly jalan = new Map<string, Pekerjaan>();
  /** #90 W1: satu `langkah()` dalam satu waktu (pemanggil timer/PWA tak boleh tumpang tindih). */
  private sedangLangkah = false;
  /** Penjadwal ditunda sampai (ms epoch) karena rate limit langganan (`BATAS_LAJU`). */
  private jedaLajuSampai = 0;
  /** Episode batas laju: BATAS_LAJU beruntun sejak sesi terakhir yang benar-benar selesai bukan limit. */
  private lajuBeruntun = 0;
  private lajuDialarm = false;
  /** `jedaLajuSampai` yang sudah dicatat (log sekali per jeda, bukan tiap tick). */
  private jedaDicatat = 0;
  /** Task yang alurnya milik repo LAIN dan sudah dicatat+dialarm (sekali per task per proses). */
  private readonly repoLainDicatat = new Set<string>();
  private readonly jam: () => number;
  private readonly cairn;
  private readonly unit: SumberUnit;

  constructor(private readonly k: KonfigSiklus) {
    // #91 C4: maks harian daemon dicatat di direktori status saat start, agar CLI kendali dan adaptor PWA
    // memakai angka yang SAMA (`bacaMaksHarian`). Gagal tulis → melempar: daemon tak start dengan angka basi.
    simpanMaksHarian(k.harian.dir, k.harian.maks);
    this.jam = k.jam ?? Date.now;
    this.cairn = klienApproval(k.kirimCairn);
    this.unit = k.unit ?? {
      daftarUnitAktif: async () =>
        [...this.jalan.values()].map((p) => `seneschal-sesi-${p.slot}@${p.sesi}.service`),
    };
  }

  /** Sesi yang sedang berjalan (kunci = task / permintaan). */
  berjalan(): { kunci: string; slot: Slot; jenis: JenisSlot; sesi: string }[] {
    return [...this.jalan.entries()].map(([kunci, p]) => ({
      kunci,
      slot: p.slot,
      jenis: p.jenis,
      sesi: p.sesi,
    }));
  }

  /** Tunggu semua sesi latar selesai (tes, penghentian daemon). */
  async tunggu(): Promise<void> {
    while (this.jalan.size > 0) await Promise.all([...this.jalan.values()].map((p) => p.janji));
  }

  private catat(k: Record<string, unknown>) {
    try {
      this.k.catat?.(k);
    } catch {}
  }

  private async aman(nama: string, f: () => Promise<void>) {
    try {
      await f();
    } catch (e) {
      this.catat({
        kejadian: "langkah_galat",
        langkah: nama,
        kode: (e as { kode?: unknown })?.kode ?? "GALAT",
      });
    }
  }

  /**
   * Satu siklus. #90 W1: tak pernah tumpang tindih: panggilan selagi `langkah()` lain berjalan langsung
   * kembali (dicatat `langkah_tumpang`), jadi dua penjadwal tak membaca tabel slot yang sama bersamaan.
   */
  async langkah(): Promise<void> {
    if (this.sedangLangkah) {
      this.catat({ kejadian: "langkah_tumpang" });
      return;
    }
    this.sedangLangkah = true;
    try {
      await this.aman("temukan", () => this.temukan());
      await this.aman("ci", () => this.langkahCi());
      await this.aman("pemilik", () => this.langkahPemilik());
      await this.aman("antre", () => this.langkahAntre());
      await this.aman("kuota", () => this.k.kuota?.pantau() ?? Promise.resolve());
      await this.aman("jadwal", () => this.jadwalkan());
    } finally {
      this.sedangLangkah = false;
    }
  }

  /**
   * Peristiwa → transisi alur: `terapkanAlur` (#89 W1) menghitung transisi DI DALAM transaksi status dan
   * menulis dengan CAS. Tak berlaku → dicatat; berhenti → alarm.
   */
  private async pindah(task: string, p: PeristiwaAlur) {
    const h = this.k.status.alur(task) ? this.k.status.terapkanAlur(task, p) : null;
    if (!h) {
      this.catat({ kejadian: "peristiwa_tak_berlaku", task, jenis: p.jenis });
      return;
    }
    const { lama, baru } = h;
    this.catat({ kejadian: "alur", task, dari: lama.fase, ke: baru.fase, kode: baru.kode });
    // Task dibatalkan = keputusan pemilik/system di Cairn, bukan insiden: tanpa alarm.
    if (baru.fase === "berhenti" && baru.kode !== KODE_TASK_DIBATALKAN)
      await this.k.alarm
        .kirim({ repo: this.k.repo, task, kode: baru.kode ?? "BERHENTI", pascaMerge: false })
        .catch(() => {});
  }

  private async dataTask(task: string) {
    const t = (await this.cairn.task(task)) as { project?: unknown; judul?: unknown } | null;
    const project = typeof t?.project === "string" ? t.project : this.k.project;
    return { t, approvals: await this.cairn.approvals(project) };
  }

  private async temukan() {
    const tasks = (await this.k.kirimCairn(
      "GET",
      `/ledger/tasks?project=${this.k.project}`,
    )) as unknown;
    if (!Array.isArray(tasks)) return;
    const approvals = await this.cairn.approvals(this.k.project);
    for (const t of tasks as { id?: unknown; repo?: unknown; status?: unknown }[]) {
      if (typeof t?.id !== "string" || !RE_TASK.test(t.id) || t.repo !== this.k.repo) continue;
      if (t.status === "dibatalkan") {
        await this.perTask("batal", t.id, () => this.hentikanDibatalkan(t.id as string));
        continue;
      }
      if (this.k.status.alur(t.id)) continue;
      if (!approvalEfektif(t, approvals).lolos) continue;
      // Naikkan ke build satu langkah demi satu (Cairn menegakkan gerbang build sendiri).
      let s = t.status as string;
      for (let i = URUT_STATUS.indexOf(s as never); i >= 0 && i < URUT_STATUS.length - 1; i++) {
        s = URUT_STATUS[i + 1] as string;
        await this.k.kirimCairn("POST", `/ledger/tasks/${t.id}/transition`, { status: s });
      }
      if (s === "build" && this.k.status.mulaiAlur(t.id, this.k.repo))
        this.catat({ kejadian: "alur_baru", task: t.id });
    }
  }

  /**
   * Task `dibatalkan` di Cairn (status akhir): tak pernah dijadwalkan. Alur yang masih berjalan berhenti
   * (`TASK_DIBATALKAN`, tanpa alarm) dan sesi proses ini untuk task itu dibatalkan (S4: sebelum unit menyala
   * = tak dimulai; sesudahnya = unit di-stop), jadi tak ada putaran/CI/antrean lanjutan. Langkah ini jalan
   * paling awal (`temukan`), sebelum CI/pemilik/antre/jadwal pada siklus yang sama.
   */
  private async hentikanDibatalkan(task: string) {
    const a = this.k.status.alur(task);
    if (a && a.fase !== "selesai" && a.fase !== "berhenti")
      await this.pindah(task, { jenis: "dibatalkan" });
    const p = this.jalan.get(task);
    if (p && !p.batal.signal.aborted) {
      p.batal.abort();
      this.catat({ kejadian: "sesi_dibatalkan", target: task, jumlah: 1 });
    }
  }

  private waktuCi(diperbaruiMs: number) {
    return { mulaiMs: diperbaruiMs, sekarangMs: this.jam(), batasMs: this.k.batasTungguMs };
  }

  /** Catatan #90: satu lemparan tak melewatkan task lain di loop yang sama (try per task, dicatat). */
  private async perTask(langkah: string, task: string, f: () => Promise<void>) {
    try {
      await f();
    } catch (e) {
      this.catat({
        kejadian: "langkah_galat",
        langkah,
        task,
        kode: (e as { kode?: unknown })?.kode ?? "GALAT",
      });
    }
  }

  private async langkahCi() {
    for (const a of this.alurRepoIni("ci")) await this.perTask("ci", a.task, () => this.ciSatu(a));
  }

  private async ciSatu(a: AlurTercatat) {
    {
      if (!a.head || !a.pr) return;
      const r = await nilaiCI({
        repo: this.k.repo,
        task: a.task,
        pr: a.pr,
        sha: a.head,
        wajib: this.k.wajib,
        github: this.k.github,
        mirror: this.k.mirror,
        waktu: this.waktuCi(a.diperbaruiMs),
      });
      // #89 S3: hasil CI terikat head yang dinilai (hasil basi untuk head lama tak berlaku).
      const head = a.head;
      if (r.status === "hijau") await this.pindah(a.task, { jenis: "ci_hijau", head });
      else if (r.status === "gagal")
        await this.pindah(a.task, { jenis: "ci_gagal", head, kode: r.kode });
      // #81 W2: data CI tak terbaca = infrastruktur: ulang terbatas, tak menghabiskan putaran pekerja.
      else if (r.status === "galat")
        await this.pindah(a.task, { jenis: "galat_sementara", kode: `CI:${r.kode}` });
      // #90 S2: baca CI berhasil lagi → coba dari galat baca CI direset (tak menumpuk lintas pemulihan).
      else if (a.coba > 0) await this.pindah(a.task, { jenis: "pulih" });
    }
  }

  private async langkahPemilik() {
    for (const a of this.alurRepoIni("pemilik"))
      await this.perTask("pemilik", a.task, () => this.pemilikSatu(a));
  }

  private async pemilikSatu(a: AlurTercatat) {
    {
      if (!a.head || !a.pr) return;
      const catatan = await this.k.status.review(a.task, a.head);
      const ci = await nilaiCI({
        repo: this.k.repo,
        task: a.task,
        pr: a.pr,
        sha: a.head,
        wajib: this.k.wajib,
        github: this.k.github,
        mirror: this.k.mirror,
        waktu: this.waktuCi(a.diperbaruiMs),
      });
      if (ci.status === "galat") {
        await this.pindah(a.task, { jenis: "galat_sementara", kode: `CI:${ci.kode}` });
        return;
      }
      // #90 S2: baca CI berhasil → coba dari galat baca CI direset sebelum langkah berikutnya.
      if (a.coba > 0 && a.kode?.startsWith("CI:")) await this.pindah(a.task, { jenis: "pulih" });
      if (ci.status === "menunggu") return;
      if (!catatan || ci.status !== "hijau") {
        await this.pindah(a.task, {
          jenis: "pasca_gagal",
          kode: catatan ? `CI:${ci.status === "gagal" ? ci.kode : "?"}` : "REVIEW_HILANG",
        });
        return;
      }
      const fakta = await ambilFaktaDiff(this.k.git, this.k.mirrorPath, ci.ujungMain, a.head);
      // Antrean Cairn hanya menerima task `review` (aturan Cairn); tetap bila sudah.
      await this.k.kirimCairn("POST", `/ledger/tasks/${a.task}/transition`, { status: "review" });
      const r = await langkahPascaReview({
        task: a.task,
        repo: this.k.repo,
        pr: a.pr,
        sha: a.head,
        fakta,
        catatan,
        ci: ci.bukti,
        cairn: this.cairn,
        antrean: this.k.antrean,
        status: this.k.status,
      });
      if (r.aksi === "antre") await this.pindah(a.task, { jenis: "antre" });
      else if (r.aksi === "ditolak_pemilik")
        await this.pindah(a.task, { jenis: "ditolak_pemilik" });
      else if (r.aksi === "review_ulang") await this.pindah(a.task, { jenis: "review_ulang" });
      else if (r.aksi === "perbaikan")
        await this.pindah(a.task, { jenis: "pasca_perbaikan", kode: r.kode });
      // #81 S1: sementara → ulang terbatas; permanen → berhenti + alarm.
      else if (r.aksi === "gagal")
        await this.pindah(
          a.task,
          r.sementara
            ? { jenis: "galat_sementara", kode: r.kode }
            : { jenis: "pasca_gagal", kode: r.kode },
        );
    }
  }

  private async langkahAntre() {
    const antre = this.alurRepoIni("antre");
    if (antre.length === 0) return;
    // #90 S1: alur `antre` tersangkut (crash sesudah Cairn merged/halted sebelum `pindah`, pemilik meng-halt
    // lewat Cairn, rekonsiliasi start mencatat merged) dicocokkan dengan item antrean Cairn terbaru task itu.
    const item = await this.k.antrean.daftar();
    for (const a of antre)
      await this.perTask("antre", a.task, async () => {
        const terbaru = item
          .filter((x) => x.task === a.task && x.repo === this.k.repo)
          .sort((x, y) => y.urutan - x.urutan)[0];
        if (terbaru?.status === "merged") await this.pindah(a.task, { jenis: "merged" });
        else if (terbaru?.status === "halted")
          await this.pindah(a.task, { jenis: "halted", kode: "CAIRN_HALTED" });
      });
    if (this.alurRepoIni("antre").length === 0) return;
    const gerbang = gerbangM3c({
      cairn: this.cairn,
      diff: (_repo, basis, sha) => ambilFaktaDiff(this.k.git, this.k.mirrorPath, basis, sha),
      review: (task, sha) => this.k.status.review(task, sha),
    });
    const h = await langkahAntrean({
      repo: this.k.repo,
      holder: this.k.holder,
      wajib: this.k.wajib,
      batasTungguMs: this.k.batasTungguMs,
      cairn: this.k.antrean,
      github: this.k.github,
      mirror: this.k.mirror,
      alarm: this.k.alarm,
      jeda: this.k.kendali,
      harapan: this.k.status,
      catatan: this.k.status,
      akunDaemon: this.k.akunDaemon,
      gerbang, // W4: HANYA gerbang lengkap (butir 1–8), tak pernah gerbangBawaan
      jam: this.jam,
    });
    this.catat({ kejadian: "antrean", ...h });
    if (h.aksi === "merged") await this.pindah(h.task, { jenis: "merged" });
    else if (h.aksi === "halted") await this.pindah(h.task, { jenis: "halted", kode: h.kode });
  }

  /** Tabel slot (unit systemd + sesi proses ini) dan gerbang sumber daya, dibaca segar. */
  private async bacaKeadaanSlot(): Promise<{
    tabel: TabelSlot;
    anomaliSlot: boolean;
    sumberDaya: HasilGerbang;
  }> {
    let tabel = new TabelSlot();
    let anomaliSlot = false;
    try {
      ({ tabel, anomali: anomaliSlot } = await rekonstruksiSlot(this.unit));
    } catch {
      anomaliSlot = true;
    }
    // #90 W1: sesi milik proses ini yang masih berjalan memegang slotnya walau unit systemd-nya belum/tak lagi
    // terlihat (persiapan bundle/clone sebelum `start`, pascaproses sesudah unit berhenti). Bentrok dengan
    // unit lain di slot yang sama = anomali (penjadwal menunda semua).
    for (const p of this.jalan.values()) {
      try {
        tabel.alokasi(p.slot, p.sesi);
      } catch {
        anomaliSlot = true;
      }
    }
    for (const slot of this.k.slotDipegang?.() ?? []) {
      if (tabel.pemegang(slot) !== undefined) continue;
      try {
        tabel.alokasi(slot, `dipegang-${slot}`);
      } catch {
        anomaliSlot = true;
      }
    }
    let sumberDaya: HasilGerbang;
    try {
      sumberDaya = await this.k.sumberDaya();
    } catch {
      sumberDaya = { boleh: false, alasan: [] }; // galat gerbang/konfigurasi = tunda (U1)
    }
    return { tabel, anomaliSlot, sumberDaya };
  }

  /**
   * Penjaga repo: hanya alur milik repo terkonfigurasi (`k.repo`) yang diproses di SEMUA fase; sisanya
   * dilewati (tidak dihapus, daemon tak gagal). Satu kali per task: catatan jurnal + alarm, supaya pemilik
   * tahu ada baris lama (mis. repo pra-migrasi) yang tak akan pernah diproses.
   */
  private alurRepoIni(fase: FaseAlur) {
    const semua = this.k.status.daftarAlur(fase);
    for (const a of semua)
      if (a.repo !== this.k.repo && !this.repoLainDicatat.has(a.task)) {
        this.repoLainDicatat.add(a.task);
        this.catat({ kejadian: "alur_repo_lain_dilewati", task: a.task, repo: a.repo });
        void this.k.alarm
          .kirim({
            repo: this.k.repo,
            repoAlur: a.repo,
            task: a.task,
            kode: "ALUR_REPO_LAIN",
            pascaMerge: false,
          })
          .catch(() => {});
      }
    return semua.filter((a) => a.repo === this.k.repo);
  }

  private async jadwalkan() {
    // Riset ToS M5b: selama jeda batas laju tak ada sesi baru (antrean merge tetap: tanpa LLM).
    if (this.jedaLajuSampai > this.jam()) {
      if (this.jedaDicatat !== this.jedaLajuSampai) {
        this.jedaDicatat = this.jedaLajuSampai;
        this.catat({ kejadian: "jeda_batas_laju", sampai: this.jedaLajuSampai });
      }
      return;
    }
    let { tabel, anomaliSlot, sumberDaya } = await this.bacaKeadaanSlot();
    // #81 W1-lanjutan: alur pekerja/review yang spec/kontrak terakhirnya masih `waiting` tak dijadwalkan (tak
    // ada slot/jatah harian/coba terpakai); dinilai lagi tiap siklus sampai pemilik memutuskan.
    const alurSiap: TaskSiap[] = [];
    for (const [fase, jenis] of [
      ["pekerja", "pekerja"],
      ["review", "reviewer"],
    ] as const)
      for (const a of this.alurRepoIni(fase)) {
        if (!(await this.specMenunggu(a.task)))
          alurSiap.push(siap(a.task, jenis, a.urutan, a.masukMs));
      }
    const perencana: TaskSiap[] = [];
    for (const id of this.k.status.permintaanBaru()) {
      const p = this.k.status.permintaan(id);
      // #91 C4: `masukMs` WAJIB di setiap entri (aging penjadwal), termasuk permintaan perencana.
      if (p?.repo === this.k.repo)
        perencana.push(siap(id, "perencana", Number(id.slice(2)), p.dibuatMs));
    }
    const antrean: TaskSiap[] = [...alurSiap, ...perencana];
    const masukan = (kuota?: HasilKuota) => ({
      jeda: this.k.kendali.baca(),
      slotKosong: tabel.kosong(),
      anomaliSlot,
      sumberDaya,
      harian: this.k.harian.periksa(),
      ...(kuota && { kuota }),
      antrean,
      berjalan: [...this.jalan.keys()],
      maksMulai: this.k.maksMulai,
      sekarangMs: this.jam(),
    });
    let keputusan = putuskan(masukan());
    // Gerbang kuota HANYA bila ada sesi yang akan dimulai (probe tak dihabiskan percuma). Ditahan → keputusan
    // dihitung ulang dengan `kuota` (semua `tunda`), sebelum `harian.catatMulai()`: jatah harian tak terpakai.
    if (this.k.kuota && keputusan.some((kp) => kp.aksi === "mulai")) {
      let g: HasilGerbangKuota;
      try {
        g = await this.k.kuota.gerbangMulai();
      } catch {
        g = { boleh: false, sebab: "KUOTA_TAK_TERBACA" };
      }
      if (!g.boleh) {
        keputusan = putuskan(masukan({ boleh: false, alasan: g.sebab }));
        this.catatKuotaDitahan(g.sebab);
      } else {
        this.kuotaDicatat = undefined;
        // Gerbang bisa memakan waktu (probe sampai ±2 menit, siklus ini terblokir selama itu: batas `BATAS_WAKTU_PROBE_MS`):
        // tabel slot dan sumber daya dibaca ULANG dan keputusan dihitung ulang, bukan memakai yang basi.
        ({ tabel, anomaliSlot, sumberDaya } = await this.bacaKeadaanSlot());
        keputusan = putuskan(masukan({ boleh: true }));
      }
    }
    for (const kp of keputusan) {
      if (kp.aksi !== "mulai") continue;
      const sesi = this.k.idSesi();
      const slot = tabel.alokasiJenis(kp.jenis, sesi);
      if (!slot) continue;
      // U1: catatMulai SEBELUM start; galat tulis / habis = tidak dimulai.
      try {
        if (!this.k.harian.catatMulai().boleh) break;
      } catch {
        break;
      }
      this.mulai(kp.task, slot, sesi, kp.jenis);
    }
  }

  private kuotaDicatat?: string;
  /** Log sekali per perubahan sebab (bukan tiap tick). */
  private catatKuotaDitahan(sebab: string) {
    if (this.kuotaDicatat === sebab) return;
    this.kuotaDicatat = sebab;
    this.catat({ kejadian: "kuota_menahan_sesi", sebab });
  }

  private mulai(kunci: string, slot: Slot, sesi: string, jenis: JenisSlot) {
    const ruang = this.k.ruang(jenis, slot, sesi, kunci);
    const kerja =
      jenis === "pekerja"
        ? () => this.sesiPekerja(kunci, slot, sesi, ruang)
        : jenis === "reviewer"
          ? () => this.sesiReviewer(kunci, sesi, ruang)
          : () => this.sesiPerencana(kunci, sesi, ruang);
    const batal = new AbortController();
    const janji = Promise.resolve()
      .then(kerja)
      .catch((e) =>
        this.catat({
          kejadian: "sesi_galat",
          kunci,
          kode: (e as { kode?: unknown })?.kode ?? "GALAT",
        }),
      )
      .finally(async () => {
        try {
          ruang.selesai?.();
        } catch {}
        try {
          this.k.setelahSesi?.(slot, sesi);
        } catch {}
        try {
          await this.k.akhiriPohon?.(slot, sesi);
        } catch {}
        this.jalan.delete(kunci);
      });
    this.jalan.set(kunci, { slot, sesi, jenis, janji, batal });
    this.catat({ kejadian: "sesi_mulai", kunci, slot, jenis });
  }

  private giliran(jenis: JenisSlot, ruang: RuangSesi, kunci: string) {
    const g = this.k.sesi[jenis];
    const slot = this.jalan.get(kunci)?.slot;
    // S1 #111: dengan peluncur per slot, slot WAJIB diketahui; tak pernah jatuh diam-diam ke `g.peluncur`
    // (peluncur jenis, mis. p1 untuk sesi yang sebenarnya di p2).
    if (this.k.peluncurSlot && slot === undefined)
      throw new GalatPenjadwal(
        "KONFIG_TIDAK_VALID",
        "slot sesi tak dikenal untuk peluncur per slot",
      );
    return {
      ...g,
      ...(this.k.peluncurSlot && slot && { peluncur: this.k.peluncurSlot(slot) }),
      clone: ruang.clone,
      ...(ruang.cloneSesi === true && { cloneSesi: true }),
      padaBatasLaju: (i: InfoBatasLaju) => this.batasLaju(i),
      // S4: jeda pemilik diperiksa TEPAT sebelum spawn; henti paksa slot = abort sesi ini.
      bolehMulai: () => this.k.kendali.bolehMulaiSesi(),
      ...(this.jalan.get(kunci) && { sinyal: this.jalan.get(kunci)?.batal.signal }),
      catat: (k: Record<string, unknown>) => this.dariRunner(k),
    };
  }

  /**
   * S4: henti paksa per slot (`semua` = semua slot) untuk sesi PROSES INI: sesi yang belum menyalakan unit
   * tak pernah dimulai (`DIBATALKAN`), yang sudah menyala dihentikan peluncur (stop unit). Hasilnya tak
   * menghabiskan coba (`KODE_TANPA_COBA`). Pemanggil (adaptor PWA `henti_paksa`) tetap menghentikan unit
   * lewat systemd untuk sesi milik proses lain/sisa. Kembalian = jumlah sesi yang di-abort.
   */
  batalkanSesi(target: Slot | "semua"): number {
    let n = 0;
    for (const p of this.jalan.values())
      if ((target === "semua" || p.slot === target) && !p.batal.signal.aborted) {
        p.batal.abort();
        n++;
      }
    if (n > 0) this.catat({ kejadian: "sesi_dibatalkan", target, jumlah: n });
    return n;
  }

  /**
   * Review #108 S2: episode batas laju berakhir saat sebuah giliran BENAR-BENAR berjalan dan selesai bukan
   * karena limit (spawn ditolak/slot sibuk/BATAS_LAJU tak menghitung).
   */
  private dariRunner(k: Record<string, unknown>) {
    if (k.kejadian !== "giliran_selesai") return;
    const kode = k.kode;
    const berjalan =
      kode === undefined ||
      (typeof kode === "string" && !kode.startsWith("SPAWN_GAGAL") && !KODE_TANPA_COBA.has(kode));
    if (berjalan && this.lajuBeruntun > 0) {
      this.catat({ kejadian: "batas_laju_selesai", beruntun: this.lajuBeruntun });
      this.lajuBeruntun = 0;
      this.lajuDialarm = false;
    }
  }

  /**
   * Riset ToS M5b: giliran berakhir `BATAS_LAJU` (rate limit langganan) → kerja baru ditunda sampai
   * `resetsAt` (tanpa info: `JEDA_LAJU_BAWAAN_MS`; dibatasi `JEDA_LAJU_MAKS_MS`), satu alarm per jeda. Tak
   * ada ulang agresif: penjadwal tak memulai sesi apa pun selama jeda (sesi yang berjalan dibiarkan).
   */
  private batasLaju(i: InfoBatasLaju) {
    const kini = this.jam();
    this.lajuBeruntun++;
    // S2: jeda minimal berlipat per BATAS_LAJU beruntun; resetsAt lampau/kecil tak memendekkannya.
    const minimal = Math.min(
      JEDA_LAJU_BACKOFF_MAKS_MS,
      JEDA_LAJU_MIN_MS * 2 ** Math.min(this.lajuBeruntun - 1, 20),
    );
    const sampai = Math.min(
      kini + JEDA_LAJU_MAKS_MS,
      Math.max(kini + minimal, i.resetsAtMs ?? kini + JEDA_LAJU_BAWAAN_MS),
    );
    // SATU alarm per episode (sampai ada giliran yang selesai bukan limit), bukan tiap habis jeda.
    const baru = !this.lajuDialarm;
    this.lajuDialarm = true;
    if (sampai > this.jedaLajuSampai) this.jedaLajuSampai = sampai;
    this.catat({
      kejadian: "batas_laju",
      task: i.task,
      sampai: this.jedaLajuSampai,
      jenis: i.jenis,
    });
    if (baru)
      void this.k.alarm
        .kirim({ repo: this.k.repo, task: i.task, kode: "BATAS_LAJU", pascaMerge: false })
        .catch(() => {});
  }

  /** Penjadwal ditunda batas laju sampai (ms epoch); 0 = tidak. */
  jedaBatasLaju(): number {
    return this.jedaLajuSampai > this.jam() ? this.jedaLajuSampai : 0;
  }

  private async sesiPekerja(task: string, slot: Slot, sesi: string, ruang: RuangSesi) {
    const a = this.k.status.alur(task);
    if (a?.fase !== "pekerja") return;
    const { t, approvals } = await this.dataTask(task);
    const e = approvalEfektif(t, approvals);
    // Spec/kontrak baru masih `waiting`: tunggu pemilik (bukan coba). Ditolak/tak ada → permanen + lapor.
    if (!e.lolos && e.kode === KODE_MENUNGGU_SPEC) return;
    if (!e.lolos) return this.pindah(task, { jenis: "gagal_permanen", kode: e.kode });
    if (!Array.isArray(e.kriteria) || !e.kriteria.every((x) => typeof x === "string"))
      return this.pindah(task, { jenis: "gagal_permanen", kode: "KRITERIA_TIDAK_ADA" });
    // Pilot M7: basis pekerja (`bundleBasis`) dan aturan repo dibaca dari main MIRROR; tanpa segarkan dulu,
    // mirror instalasi baru kosong (BASIS_GAGAL:GIT_GAGAL) dan mirror lama memberi basis basi.
    await this.segarkanBasis(task);
    let temuan: string | undefined;
    let logCI: string | undefined;
    if (a.putaran > 0 && a.head && a.kode?.startsWith("REVIEW:")) {
      const c = await this.k.status.review(task, a.head).catch(() => null);
      if (c) temuan = JSON.stringify({ ringkasan: c.ringkasan, temuan: c.temuan });
    }
    // #90 S3: putaran perbaikan dari gerbang deterministik: kode + penjelasan gerbang masuk brief.
    if (a.putaran > 0 && a.kode?.startsWith("GERBANG:")) temuan = petunjukGerbang(a.kode);
    if (a.putaran > 0 && a.head && a.kode?.startsWith("CI:"))
      logCI = (await this.k.github.logCI(task, a.head).catch(() => null))?.teks;
    const r = await langkahPekerja({
      task,
      repo: this.k.repo,
      slot: slot as "p1" | "p2",
      putaran: a.putaran,
      sesiId: sesi,
      status: this.k.status,
      git: this.k.git,
      mirror: this.k.mirrorPath,
      dirKarantina: this.k.dirKarantina,
      masuk: ruang.masuk,
      keluar: ruang.keluar,
      jalurSesi: ruang.jalurSesi,
      github: this.k.github,
      brief: {
        judul: typeof t?.judul === "string" ? t.judul : task,
        kriteria: e.kriteria as string[],
        cakupan: e.cakupan,
        aturanRepo: await this.aturanRepo(),
        temuan,
        logCI,
      },
      // #92: alat (`ALAT_PEKERJA`), model (`MODEL_PEKERJA`, bawaan `rutin`), MCP, skema ditetapkan
      // `langkahPekerja`, bukan siklus.
      giliran: tanpaModel(this.giliran("pekerja", ruang, task)),
    });
    // #90 W1: spawn ditolak karena slot dipakai unit lain / daftar unit tak terbaca = bukan galat task ini:
    // tak menghabiskan coba (dicatat; dijadwalkan ulang siklus berikut).
    if (r.aksi === "gagal" && KODE_TANPA_COBA.has(r.kode)) {
      this.catat({
        kejadian: r.kode === "BATAS_LAJU" ? "giliran_batas_laju" : "giliran_tanpa_coba",
        task,
        kode: r.kode,
      });
      return;
    }
    await this.pindah(
      task,
      r.aksi === "pr"
        ? { jenis: "pr", pr: r.pr.nomor, head: r.head }
        : KODE_PEKERJA_PERMANEN.has(r.kode)
          ? { jenis: "gagal_permanen", kode: r.kode }
          : { jenis: "pekerja_gagal", kode: r.kode },
    );
  }

  /**
   * Z16: aturan repo untuk brief dari `main` MIRROR daemon (bukan cabang PR, bukan konfigurasi): `AGENTS.md`,
   * bila tak ada `README.md`, sebagai blob (`bacaBriefDariMirror`, ≤ 32 KiB). Konfigurasi `aturanRepo`
   * (tes/pengembangan) menimpanya. Tak terbaca → tanpa aturan repo (brief tetap sah).
   */
  private async aturanRepo(ref = `refs/heads/${CABANG_BASE}`): Promise<string | undefined> {
    if (this.k.aturanRepo !== undefined) return this.k.aturanRepo;
    for (const berkas of ["AGENTS.md", "README.md"]) {
      try {
        return await bacaBriefDariMirror({
          mirror: this.k.mirrorPath,
          ref,
          berkas,
          maksByte: 32 * 1024,
          git: this.k.git.git,
        });
      } catch {}
    }
    return undefined;
  }

  /** Spec/kontrak terakhir task masih `waiting` (`APPROVAL_MENUNGGU`); galat Cairn = bukan menunggu. */
  private async specMenunggu(task: string): Promise<boolean> {
    const ef = await kriteriaEfektif(this.cairn, task);
    return !ef.ok && ef.kode === KODE_MENUNGGU_SPEC;
  }

  private async sesiReviewer(task: string, sesi: string, ruang: RuangSesi) {
    const a = this.k.status.alur(task);
    if (a?.fase !== "review" || !a.head) return;
    const ujungMain = await this.k.mirror.segarkanMain();
    const r = await langkahReview({
      task,
      repo: this.k.repo,
      sha: a.head,
      ujungMain,
      putaran: a.putaran,
      sesiId: sesi,
      status: this.k.status,
      git: this.k.git,
      mirror: this.k.mirrorPath,
      masuk: ruang.masuk,
      // Kriteria brief dibaca `langkahReview` sendiri (`kriteriaEfektif`): sumber sama dengan gerbang.
      cairn: this.cairn,
      aturanRepo: await this.aturanRepo(ujungMain),
      giliran: {
        ...this.giliran("reviewer", ruang, task),
        ...(ruang.headPasca && { headPasca: ruang.headPasca }),
      },
      siapkanClone:
        ruang.siapkanClone &&
        ((b) =>
          (ruang.siapkanClone as NonNullable<typeof ruang.siapkanClone>)(b, a.head as string)),
    });
    // #81 W1-lanjutan: spec masih menunggu pemilik → fase tetap `review`, tanpa coba (bukan review_gagal).
    if (r.aksi === "menunggu_pemilik") return;
    // #90 W1: slot sibuk saat spawn = bukan galat task ini (tanpa coba).
    if (r.aksi === "gagal" && KODE_TANPA_COBA.has(r.kode)) {
      this.catat({
        kejadian: r.kode === "BATAS_LAJU" ? "giliran_batas_laju" : "giliran_tanpa_coba",
        task,
        kode: r.kode,
      });
      return;
    }
    await this.pindah(
      task,
      r.aksi === "putusan"
        ? { jenis: "putusan", head: r.catatan.sha, putusan: r.catatan.putusan }
        : // #81 S1: pakai field `sementara` (bukan klasifikasi ulang): permanen → berhenti + lapor.
          r.sementara
          ? { jenis: "review_gagal", kode: r.kode }
          : { jenis: "gagal_permanen", kode: r.kode },
    );
  }

  /**
   * Segarkan `main` mirror sebelum sesi yang memakai basis/aturan repo dari mirror (pekerja, perencana; reviewer
   * menyegarkan sendiri di `langkahReview`). Best effort: gagal (mis. jaringan) dicatat; mirror yang sudah
   * berisi tetap dipakai (basis lama ditangani gerbang update-merge), mirror kosong gagal di `bundleBasis`
   * dengan kode BASIS_GAGAL milik langkah itu (coba/batas berulang tetap berlaku).
   */
  private async segarkanBasis(kunci: string) {
    try {
      await this.k.mirror.segarkanMain();
    } catch (e) {
      this.catat({
        kejadian: "mirror_segar_gagal",
        kunci,
        kode: (e as { kode?: unknown })?.kode ?? "GALAT",
      });
    }
  }

  private async sesiPerencana(permintaan: string, sesi: string, ruang: RuangSesi) {
    await this.segarkanBasis(permintaan);
    const r = await langkahPerencanaan({
      permintaan,
      sesiId: sesi,
      status: this.k.status,
      git: this.k.git,
      mirror: this.k.mirrorPath,
      masuk: ruang.masuk,
      cairn: this.cairn,
      aturanRepo: await this.aturanRepo(),
      giliran: {
        ...this.giliran("perencana", ruang, permintaan),
        ...(ruang.headPasca && { headPasca: ruang.headPasca }),
      },
      siapkanClone: ruang.siapkanClone,
    });
    this.catat({ kejadian: "perencanaan", ...r, hasil: undefined });
    // H4: rencana tak sah dilaporkan ke pemilik (task belum ada: kode di permintaan).
    if (r.aksi === "ditolak")
      await this.k.alarm
        .kirim({
          repo: this.k.repo,
          task: r.permintaan,
          kode: `PERENCANAAN:${r.permintaan}:${r.kode}`.slice(0, 128),
          pascaMerge: false,
        })
        .catch(() => {});
  }
}

const siap = (id: string, jenis: JenisSlot, urutan: number, masukMs: number): TaskSiap => ({
  id,
  jenis,
  prioritas: 0,
  urutan,
  masukMs,
});

/** Fase yang memakai slot sesi (sisanya langkah daemon tanpa sesi). */
export const FASE_BERSESI: readonly FaseAlur[] = ["pekerja", "review"];

/**
 * Ruang spool LOKAL (tes/pengembangan, uid daemon): `<akar>/<sesi>/{masuk,keluar,kerja}`; reviewer =
 * clone baca-saja baru (`siapkanCloneReview`), perencana = clone pada basis; pekerja meng-clone sendiri.
 * Produksi: spool sesi systemd (`/var/spool/seneschal/sesi/<id>`, helper pra, Z15).
 */
export function ruangLokal(akar: string, k: KonfigGit): KonfigSiklus["ruang"] {
  return (jenis, _slot, sesi, task) => {
    const base = join(akar, sesi);
    const masuk = join(base, "masuk");
    const keluar = join(base, "keluar");
    const kerja = join(base, "kerja");
    for (const d of [masuk, keluar, kerja]) mkdirSync(d, { recursive: true, mode: 0o700 });
    const jalurSesi = { bundle: join(masuk, "basis.bundle"), kerja, keluar };
    if (jenis === "pekerja") return { masuk, keluar, jalurSesi, clone: kerja };
    const clone = join(base, "klon");
    if (jenis === "reviewer")
      return {
        masuk,
        keluar,
        jalurSesi,
        clone,
        siapkanClone: async (bundle, sha) => {
          await siapkanCloneReview(k, bundle, task, sha, clone);
        },
        selesai: () => hapusCloneReview(clone),
      };
    return {
      masuk,
      keluar,
      jalurSesi,
      clone,
      siapkanClone: async (bundle, basis) => {
        await gitOk(k, ["clone", "--quiet", "--no-hardlinks", "--", bundle, clone], "GIT_GAGAL");
        await gitOk(k, ["checkout", "--quiet", "--detach", basis], "GIT_GAGAL", { cwd: clone });
      },
    };
  };
}
