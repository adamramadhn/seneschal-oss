import { rmSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { himpunanSama } from "../antrean/berlaku.js";
import type { KlienAntrean } from "../antrean/cairn.js";
import { type BuktiCI, buktiCI, evaluasiCI } from "../antrean/ci.js";
import { type ButirGerbang, type FaktaGerbang, jalankanGerbang } from "../antrean/gerbang.js";
import type { MirrorAntrean } from "../antrean/mirror.js";
import { RE_SHA_GERBANG, RE_TASK_GERBANG } from "../antrean/validasi.js";
import { RE_UUID } from "../argumen.js";
import { ambilFaktaDiff, type FaktaDiff } from "../gerbang/diff.js";
import { berkasSensitif } from "../gerbang/sensitif.js";
import { jalankanGit, type KonfigGit } from "../git/jalankan.js";
import type { KlienGitHubAntrean } from "../github/klien.js";
import { approvalSensitif } from "../kartu/approval.js";
import { ajukanKartuSensitif, type KlienApproval } from "../kartu/cairn.js";
import { gerbangM3c, kriteriaEfektif, reviewTerikat } from "../kartu/gerbang.js";
import { bersihkanConfigMcpGiliran } from "../penjadwal/bersih.js";
import { bangunBriefReviewer } from "../reviewer/brief.js";
import { ambilPatchReview, bundleReview } from "../reviewer/clone.js";
import { type CatatanReview, jalankanReview, type OpsiReview } from "../reviewer/review.js";

export const NAMA_BUNDLE_REVIEW = "review.bundle";

const kodeGalat = (e: unknown, cadangan: string) =>
  typeof (e as { kode?: unknown })?.kode === "string" ? (e as { kode: string }).kode : cadangan;

/**
 * Review #81 S1 (pola sama dengan #86 W1): kode `gagal` alur review/pasca-review yang PERMANEN untuk head X
 * ini (mengulang tak mengubahnya: isi PR, keluaran agent reviewer, data Cairn/kartu): dilaporkan, tidak
 * diulang otomatis. Kode lain (SPAWN_GAGAL, BATAS_WAKTU, KELUAR_NON_NOL, GILIRAN_GALAT, STATUS_GAGAL,
 * FAKTA_GAGAL, CAIRN_GAGAL, jaringan, …) = SEMENTARA: pemanggil mengulang dengan batas.
 */
const KODE_PERMANEN: ReadonlySet<string> = new Set([
  "ARGUMEN_TIDAK_VALID",
  "DIFF_TIDAK_LENGKAP",
  "KRITERIA_TERPOTONG",
  "BRIEF_TERLALU_BESAR",
  "TASK_REPO_BEDA",
  "CAIRN_DATA_RUSAK",
  "KARTU_TERLALU_BESAR",
  "REVIEW_BUKAN_AMAN",
  "FAKTA_BUKAN_SHA",
  "HEAD_BUKAN_KARANTINA",
  "KELUARAN_TIDAK_ADA",
  "KELUARAN_BENTUK_SALAH",
  "KELUARAN_SHA_BEDA",
  "KELUARAN_TIDAK_KONSISTEN",
  "STREAM_TERPOTONG",
  "KLON_BERUBAH",
  "HASIL_GANDA",
  // Catatan review #81 r2: data/konfigurasi rusak, tak berubah dengan mengulang.
  "REPO_TIDAK_DIKENAL",
  "TODO_TIDAK_VALID",
  "FAKTA_TIDAK_VALID",
  "MASUKAN_TIDAK_VALID",
  "ISI_NUL",
  "ISI_BUKAN_UTF8",
  "PATH_BUKAN_UTF8",
]);
const AWALAN_PERMANEN = ["PENERIMAAN_", "APPROVAL_", "SENSITIF_", "CAKUPAN_"];
/**
 * Spec/kontrak terakhir masih `waiting` (kartu Cairn selalu menunggu dulu): BUKAN gagal, tapi menunggu
 * pemilik (#81 W1-lanjutan). Tak menghabiskan putaran/coba, tak membuat kartu.
 */
export const KODE_MENUNGGU_SPEC = "APPROVAL_MENUNGGU";
/** Awalan `<BUTIR>:` dari `praGerbang`; dibuang sebelum mengklasifikasi (#81 S-a). */
/** Butir gerbang yang dinilai sebelum kartu/enqueue (#81 S3); butir 2/3/5/8 dinilai di tempat lain. */
const BUTIR_PRA_ANTRE: readonly ButirGerbang[] = ["approval", "cakupan", "todo", "penerimaan"];
/** Diturunkan dari `BUTIR_PRA_ANTRE` (satu sumber, #90): `<BUTIR>:` = nama butir berhuruf besar. */
const AWALAN_BUTIR: ReadonlySet<string> = new Set(BUTIR_PRA_ANTRE.map((b) => b.toUpperCase()));

/**
 * `true` = kode gagal sementara (ulang terbatas); `false` = permanen untuk head ini (lapor). Awalan butir
 * gerbang (`APPROVAL:`, `CAKUPAN:`, …) dibuang dulu, jadi `APPROVAL:APPROVAL_DITOLAK` = permanen.
 */
export function kodeReviewSementara(kode: string): boolean {
  const bagian = kode.split(":");
  const dasar = (AWALAN_BUTIR.has(bagian[0] ?? "") ? bagian[1] : bagian[0]) ?? kode;
  return !KODE_PERMANEN.has(dasar) && !AWALAN_PERMANEN.some((a) => dasar.startsWith(a));
}

export interface OpsiNilaiCI {
  repo: string;
  task: string;
  pr: number;
  sha: string;
  /** Nama job wajib repo (`checkWajibBawaan`). */
  wajib: readonly string[];
  github: Pick<KlienGitHubAntrean, "runCI">;
  mirror: Pick<MirrorAntrean, "segarkanMain" | "workflowMain">;
  /** Batas tunggu CI sejak head dibuat (§5.2). */
  waktu: { mulaiMs: number; sekarangMs: number; batasMs: number };
}

export type StatusCI =
  | { status: "hijau"; bukti: BuktiCI[]; ujungMain: string }
  | { status: "menunggu"; kode: string }
  /** Final (job gagal, ganda, asing, lewat batas): kembali ke pekerja dengan log CI. */
  | { status: "gagal"; kode: string }
  /**
   * Review #81 W2: fakta CI tak bisa dinilai (`MASUKAN_TIDAK_VALID`: data `gh` rusak, `wajib` kosong/salah
   * konfigurasi) = galat INFRASTRUKTUR, bukan kegagalan pekerja: tak menghabiskan putaran perbaikan.
   * Pemanggil mengulang terbatas lalu melapor operator.
   */
  | { status: "galat"; kode: string };

/**
 * CI hijau untuk head X SEBELUM review (§3: CI → review): fakta dari Actions API + workflow di ujung `main`
 * mirror, dinilai `evaluasiCI` (§5.2) yang sama dengan gerbang butir 2. Data tak lengkap → menunggu.
 */
export async function nilaiCI(o: OpsiNilaiCI): Promise<StatusCI> {
  let run: unknown;
  let ujungMain: string;
  let workflow: string[];
  try {
    [run, [ujungMain, workflow]] = await Promise.all([
      o.github.runCI(o.sha),
      o.mirror.segarkanMain().then(async (m) => [m, await o.mirror.workflowMain(m)] as const),
    ]);
  } catch {
    return { status: "menunggu", kode: "FAKTA_GAGAL" };
  }
  const m = {
    sha: o.sha,
    repo: o.repo,
    pr: o.pr,
    task: o.task,
    wajib: o.wajib,
    workflow,
    run,
    waktu: o.waktu,
  };
  const p = evaluasiCI(m);
  if (!p.lolos) {
    if (p.tunggu) return { status: "menunggu", kode: p.kode };
    return p.kode === "MASUKAN_TIDAK_VALID"
      ? { status: "galat", kode: p.kode }
      : { status: "gagal", kode: p.kode };
  }
  const bukti = buktiCI(m);
  return bukti
    ? { status: "hijau", bukti, ujungMain }
    : { status: "menunggu", kode: "CI_BUKTI_GAGAL" };
}

/** Status yang dipakai langkah review (`StatusDaemon`). */
export interface StatusReview {
  mulaiSesi(x: {
    sesi: string;
    task: string;
    jenis: "reviewer";
    slot: "rev";
    putaran: number;
  }): void;
  selesaiSesi(sesi: string, hasil: string): void;
  sesiPenulis(task: string): string[];
  simpanReview(c: CatatanReview): void;
}

export interface OpsiLangkahReview {
  task: string;
  repo: string;
  /** Head X dari PR pekerja (`refs/karantina/T-n` di mirror), bukan klaim GitHub/pekerja. */
  sha: string;
  /** Ujung `main` terverifikasi (dari `nilaiCI`): basis diff `main...X`. */
  ujungMain: string;
  putaran: number;
  sesiId: string;
  status: StatusReview;
  git: KonfigGit;
  mirror: string;
  /** Direktori daemon tempat `review.bundle` ditulis (`masuk/` sesi; sandbox: pra menyalin/meng-clone, Z15). */
  masuk: string;
  /**
   * Cairn (token `system`): kriteria brief dibaca langkah ini sendiri lewat `kriteriaEfektif` (larik
   * `approvalEfektif(...).kriteria`), sumber yang SAMA dengan gerbang butir 3 (`hashKriteria`) dan 7, bukan
   * teks dari pemanggil. `bangunBriefReviewer` yang menomori `KP-<i>`.
   */
  cairn: Pick<KlienApproval, "task" | "approvals">;
  aturanRepo?: string;
  /** Opsi `jalankanReview` (peluncur sandbox `rev` terdaftar, model, dirLog, cwd netral, clone, …). */
  giliran: Omit<OpsiReview, "task" | "sha" | "brief" | "sesiPenulis" | "git" | "sesiId">;
  /** Jalur lokal: clone review dari bundle ke `giliran.clone` (`siapkanCloneReview`). Sandbox: helper root. */
  siapkanClone?: (bundle: string) => Promise<void>;
  /**
   * Dipanggil sesudah giliran (`finally`), HANYA bila giliran dimulai. Kontrak (#81 C1, sama dengan #86 S2):
   * kapabilitas sesi diterbitkan DI DALAM giliran (sesudah `mulaiSesi`); return awal tak menerbitkan apa pun.
   */
  setelahSesi?: () => void;
}

export type HasilLangkahReview =
  | { aksi: "putusan"; task: string; catatan: CatatanReview; fakta: FaktaDiff }
  /**
   * #81 W1-lanjutan: spec/kontrak terakhir masih `waiting` (`APPROVAL_MENUNGGU`): tak ada sesi, tak ada
   * coba/putaran yang terpakai; review dicoba lagi sesudah pemilik memutuskan.
   */
  | { aksi: "menunggu_pemilik"; task: string; kode: typeof KODE_MENUNGGU_SPEC }
  /** `sementara` = `kodeReviewSementara(kode)` (#81 S1). */
  | { aksi: "gagal"; task: string; kode: string; sementara: boolean; sesi?: string };

/**
 * Satu giliran reviewer (§3, §4.3) untuk head X: fakta diff `main...X` + patch dari mirror, bundle review,
 * catat sesi (gagal = tak dimulai), `jalankanReview` dengan `sesiPenulis` = SEMUA sesi pekerja task (Z14),
 * `finally` bersihkan config MCP (Q4) + cabut kapabilitas, lalu putusan SAH disimpan per SHA (Z13). Tak
 * pernah melempar.
 */
export async function langkahReview(o: OpsiLangkahReview): Promise<HasilLangkahReview> {
  const { task, sha } = o;
  const gagal = (kode: string, sesi?: string): HasilLangkahReview => ({
    aksi: "gagal",
    task,
    kode,
    sementara: kodeReviewSementara(kode),
    ...(sesi && { sesi }),
  });
  if (
    !RE_TASK_GERBANG.test(task) ||
    !RE_SHA_GERBANG.test(sha) ||
    !RE_SHA_GERBANG.test(o.ujungMain) ||
    !RE_UUID.test(o.sesiId) ||
    !isAbsolute(o.masuk)
  )
    return gagal("ARGUMEN_TIDAK_VALID");
  // Kriteria dari Cairn SEBELUM sesi apa pun (tak ada/rusak/task repo lain → tak ada review).
  const ef = await kriteriaEfektif(o.cairn, task);
  if (!ef.ok)
    return ef.kode === KODE_MENUNGGU_SPEC
      ? { aksi: "menunggu_pemilik", task, kode: KODE_MENUNGGU_SPEC }
      : gagal(ef.kode);
  if (ef.repo !== o.repo) return gagal("TASK_REPO_BEDA");
  let fakta: FaktaDiff;
  let brief: ReturnType<typeof bangunBriefReviewer>;
  let penulis: string[];
  try {
    fakta = await ambilFaktaDiff(o.git, o.mirror, o.ujungMain, sha);
    const patch = await ambilPatchReview(o.git, o.mirror, fakta.mergeBase, sha);
    brief = bangunBriefReviewer({
      task,
      sha,
      fakta,
      patch,
      aturanRepo: o.aturanRepo,
      kriteria: ef.kriteria,
    });
    // #81 C3: X wajib = ujung `refs/karantina/T-n` mirror (head PR terakhir yang daemon terima).
    const kepala = await jalankanGit(
      o.git,
      ["rev-parse", "--verify", "--quiet", `refs/karantina/${task}^{commit}`],
      { gitDir: o.mirror },
    );
    if (kepala.kode !== 0 || kepala.stdout.trim() !== sha) return gagal("HEAD_BUKAN_KARANTINA");
    // #81 S4: `review.bundle` sisa giliran sebelumnya (gagal di tengah) dihapus dulu; `bundleReview`
    // menolak tujuan yang sudah ada (dulu tampak sebagai ARGUMEN_TIDAK_VALID permanen).
    const bundle = join(o.masuk, NAMA_BUNDLE_REVIEW);
    rmSync(bundle, { force: true });
    await bundleReview(o.git, o.mirror, task, sha, bundle);
    await o.siapkanClone?.(bundle);
    penulis = o.status.sesiPenulis(task);
  } catch (e) {
    return gagal(kodeGalat(e, "FAKTA_GAGAL"));
  }
  const sesi = o.sesiId;
  try {
    o.status.mulaiSesi({ sesi, task, jenis: "reviewer", slot: "rev", putaran: o.putaran });
  } catch (e) {
    return gagal(kodeGalat(e, "STATUS_GAGAL")); // tak tercatat = tak dimulai (U1)
  }
  let hasil: Awaited<ReturnType<typeof jalankanReview>> | undefined;
  let kodeLempar = "GILIRAN_GALAT";
  try {
    hasil = await jalankanReview({
      ...o.giliran,
      task,
      sha,
      brief,
      sesiPenulis: penulis,
      git: o.git,
      sesiId: sesi,
    });
  } catch (e) {
    kodeLempar = kodeGalat(e, "GILIRAN_GALAT");
  } finally {
    try {
      bersihkanConfigMcpGiliran(o.giliran.dirLog, task, sesi);
    } catch {}
    try {
      o.setelahSesi?.();
    } catch {}
  }
  const kodeSesi = hasil === undefined ? kodeLempar : hasil.sah ? "SELESAI" : hasil.kode;
  try {
    o.status.selesaiSesi(sesi, kodeSesi);
  } catch {}
  if (!hasil?.sah) return gagal(kodeSesi, sesi);
  try {
    o.status.simpanReview(hasil.catatan);
  } catch (e) {
    // Putusan yang tak tersimpan tak pernah dipakai gerbang (fail-closed): review diulang.
    return gagal(kodeGalat(e, "STATUS_GAGAL"), sesi);
  }
  return { aksi: "putusan", task, catatan: hasil.catatan, fakta };
}

export interface OpsiPascaReview {
  task: string;
  repo: string;
  pr: number;
  /** Head X yang di-review. */
  sha: string;
  fakta: FaktaDiff;
  catatan: CatatanReview;
  /** Bukti CI hijau X (`nilaiCI`); kartu sensitif mengikatnya (§5.4). */
  ci: readonly BuktiCI[];
  /** Cairn token `system` (kartu + approval). */
  cairn: KlienApproval;
  antrean: Pick<KlienAntrean, "enqueue">;
  status: { setelHarapan(task: string, sha: string): void };
  /** Epoch kartu (bawaan 0): dinaikkan pemanggil bila kartu sebelumnya dibatalkan Cairn. */
  percobaan?: number;
}

export type HasilPascaReview =
  | { aksi: "antre"; task: string; sha: string; kartu: string | null }
  /**
   * `kartu` = APR kartu sensitif yang menunggu, atau `null` (#81 W1-lanjutan) bila yang menunggu adalah spec/
   * kontrak baru (`APPROVAL_MENUNGGU`): belum ada kartu dibuat, tak ada coba/putaran terpakai. Sesudah spec
   * disetujui, catatan lama jadi `REVIEW_BASI` → `review_ulang`.
   */
  | { aksi: "menunggu_pemilik"; task: string; kartu: string | null }
  /** Pemilik menolak kartu sensitif SHA ini: task kembali ke pekerja / dilaporkan (bukan diulang otomatis). */
  | { aksi: "ditolak_pemilik"; task: string; kartu: string }
  /**
   * #81 W1: catatan AMAN tak lagi terikat kriteria spec efektif kini / templat reviewer kini (`REVIEW_BASI`):
   * review X diulang (gerbang butir 3 akan menolaknya), BUKAN di-enqueue.
   */
  | { aksi: "review_ulang"; task: string; kode: "REVIEW_BASI" }
  /**
   * #81 S3: butir gerbang deterministik yang bisa diperbaiki pekerja (cakupan, TODO, penanda KP-i) gagal
   * untuk X: kembali ke pekerja (putaran perbaikan) alih-alih item antrean `halted`. `kode` = `<BUTIR>:<kode>`.
   */
  | { aksi: "perbaikan"; task: string; kode: string }
  /** `sementara` = `kodeReviewSementara(kode)` (#81 S1). */
  | { aksi: "gagal"; task: string; kode: string; sementara: boolean };

/** Kode butir pra-antre yang bisa diperbaiki pekerja (isi PR); lainnya = gagal (approval/data/galat). */
const KODE_PERBAIKAN = new Set([
  "PR_TANPA_PERUBAHAN",
  "CAKUPAN_KELUAR",
  "UKURAN_LEBIH",
  "ANGGARAN_HABIS",
  "TODO_TANPA_PND",
  "TODO_PND_TIDAK_OPEN",
  "TODO_BARIS_TERLALU_PANJANG",
  "TODO_ANGGARAN_HABIS",
  "PENERIMAAN_TAK_DINAMAI",
  "PENERIMAAN_TES_TIDAK_ADA",
]);

/**
 * Sesudah putusan AMAN untuk X (§3, §5.4): berkas sensitif diff (K6) → kartu sensitif `system` mengikat
 * bukti review + CI X (idempoten: isi sama = APR sama, jadi aman dipanggil tiap siklus) → dinilai dengan
 * `approvalSensitif` yang SAMA dengan gerbang butir 5: lolos → harapan dicatat lalu enqueue (`pr`,
 * `head_sha` = X); menunggu → `menunggu_pemilik`; ditolak → `ditolak_pemilik`. Tanpa berkas sensitif →
 * langsung enqueue. Enqueue hanya sesudah approval, karena gerbang butir 5 yang gagal saat item `ci`
 * berarti halted, bukan menunggu. Sebelum kartu dan enqueue (#81): catatan wajib terikat kriteria + templat
 * kini (`reviewTerikat`, SAMA dengan gerbang butir 3; basi → `review_ulang`), dan butir gerbang
 * deterministik 1/4/6/7 dinilai atas fakta X (`gerbangM3c`): yang bisa diperbaiki pekerja → `perbaikan`.
 * Jaminan sisa: butir 2 (CI) dari `nilaiCI`, 5 (sensitif) dinilai di sini dengan `approvalSensitif` yang
 * sama, 8 (metadata PR) hanya bisa dinilai antrean. Tak pernah melempar.
 */
export async function langkahPascaReview(o: OpsiPascaReview): Promise<HasilPascaReview> {
  const { task, sha } = o;
  const gagal = (kode: string): HasilPascaReview => ({
    aksi: "gagal",
    task,
    kode,
    sementara: kodeReviewSementara(kode),
  });
  if (o.fakta?.head !== sha) return gagal("FAKTA_BUKAN_SHA");
  // W1 + S2: penilaian SAMA dengan gerbang butir 3 (task Cairn ber-id sama, kriteria + templat kini).
  const rt = await reviewTerikat(o.cairn, o.catatan, task, sha);
  if (!rt.ok) {
    if (rt.kode === "REVIEW_BASI") return { aksi: "review_ulang", task, kode: "REVIEW_BASI" };
    if (rt.kode === KODE_MENUNGGU_SPEC) return { aksi: "menunggu_pemilik", task, kartu: null };
    return gagal(rt.kode);
  }
  if (rt.repo !== o.repo) return gagal("TASK_REPO_BEDA");
  // S3: butir deterministik gerbang atas diff X yang di-review (diff = fakta, bukan dihitung ulang).
  const pra = await praGerbang(o);
  if (pra) return pra;
  const b = berkasSensitif(o.fakta, { repo: o.repo });
  if (!b.ok) return gagal(b.kode);
  let kartu: string | null = null;
  try {
    if (b.berkas.length > 0) {
      const review = { sesi: o.catatan.bukti.sesi, hash_brief: o.catatan.bukti.hashBrief, sha };
      const f = {
        repo: o.repo,
        task,
        pr: o.pr,
        sha,
        fakta: o.fakta,
        berkas: b.berkas,
        review,
        ci: o.ci,
      };
      const a = await ajukanKartuSensitif(o.cairn, f, o.percobaan ?? 0);
      if (!a.ok) return gagal(a.kode);
      kartu = a.id;
      // S2: proyek dari data task Cairn terverifikasi (`reviewTerikat` → `dataCairnTask`), bukan baca mentah.
      const h = approvalSensitif({
        task,
        pr: o.pr,
        sha,
        head: sha,
        approvals: await o.cairn.approvals(rt.project),
        review,
        ci: o.ci,
      });
      if (!h.lolos) {
        if (h.kode === "SENSITIF_MENUNGGU") return { aksi: "menunggu_pemilik", task, kartu };
        if (h.kode === "SENSITIF_DITOLAK") return { aksi: "ditolak_pemilik", task, kartu };
        // Kartu lain lebih baru (mis. `agent`), dibatalkan, atau bukti tak cocok: lapor, jangan antre.
        return gagal(h.kode);
      }
      // C6: himpunan berkas kartu yang disetujui = berkas sensitif diff X (sama dengan gerbang butir 5).
      if (!himpunanSama(h.berkas, b.berkas)) return gagal("SENSITIF_BERKAS_BEDA");
    }
    o.status.setelHarapan(task, sha);
    // TOCTOU kecil (catatan #81 r2): spec bisa disetujui ulang di antara `reviewTerikat` dan enqueue; gerbang
    // antrean butir 3 (`reviewerTerikat`, penilaian SAMA) menilai ulang tepat sebelum merge, jadi item itu
    // ditolak (bukan di-merge dengan review basi).
    // C5: tanpa `depends_on`: task M5a2 berdiri sendiri (anak rencana tak saling bergantung; urutan merge
    // per repo dijaga antrean). C4: Idempotency-Key kartu berlaku 30 hari Cairn; sesudahnya kartu identik
    // dibuat ulang (APR baru, menunggu pemilik lagi) — diterima, bukan merge tanpa approval.
    await o.antrean.enqueue(task, sha, [], o.pr);
  } catch (e) {
    return gagal(kodeGalat(e, "CAIRN_GAGAL"));
  }
  return { aksi: "antre", task, sha, kartu };
}

/** #81 S3: butir 1/4/6/7 `gerbangM3c` atas fakta X; `null` = semua lolos. */
async function praGerbang(o: OpsiPascaReview): Promise<HasilPascaReview | null> {
  const { task, sha } = o;
  const g = gerbangM3c({
    cairn: o.cairn,
    diff: async () => o.fakta,
    review: async () => o.catatan,
  });
  const f: FaktaGerbang = {
    repo: o.repo,
    task,
    pr: o.pr,
    sha,
    direview: sha,
    updateMerge: { parentM: [], ujungMain: o.fakta.mergeBase, catatan: null },
    metadata: null,
    runCI: null,
    wajib: [],
    workflow: [],
    waktu: { mulaiMs: 0, sekarangMs: 0, batasMs: 1 },
    ujungMain: o.fakta.mergeBase,
  };
  const h = await jalankanGerbang(g, f, 30_000, BUTIR_PRA_ANTRE);
  for (const butir of BUTIR_PRA_ANTRE) {
    const x = h.hasil[butir];
    if (!x || x.lolos) continue;
    // Spec/kontrak baru diajukan di sela `reviewTerikat` dan butir 1: menunggu pemilik, bukan gagal (#81 r2).
    if (butir === "approval" && x.kode === KODE_MENUNGGU_SPEC)
      return { aksi: "menunggu_pemilik", task, kartu: null };
    // Huruf besar: kode status daemon hanya `[A-Z0-9_:.-]` (tabel alur/sesi).
    const kode = `${butir.toUpperCase()}:${x.kode}`;
    if (butir !== "approval" && KODE_PERBAIKAN.has(x.kode.split(":")[0] ?? ""))
      return { aksi: "perbaikan", task, kode };
    return { aksi: "gagal", task, kode, sementara: kodeReviewSementara(kode) };
  }
  return null;
}
