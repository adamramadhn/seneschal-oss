import type { BuktiCI } from "../antrean/ci.js";
import * as v from "../antrean/validasi.js";
import type { Cakupan } from "../gerbang/cakupan.js";

/**
 * Penilaian approval Cairn untuk gerbang merge (M3c, §5.1 butir 1 dan 5, §5.4, §5.5), MURNI: masukan =
 * data mentah Cairn (`GET /ledger/approvals`, `GET /ledger/tasks/:id`) yang diambil pemanggil TEPAT
 * sebelum menilai. Urutan "terakhir" selalu dari nomor `APR-n` (§5.5 aturan 4), tak pernah dari jam.
 * Kunci terstruktur kartu hanya dipercaya pada approval `dibuat_peran = system` (R3).
 */
export interface TaskCairn {
  id: string;
  induk: string | null;
  warisan_dicabut: boolean;
}

interface ApprovalCairn {
  id: string;
  nomor: number;
  task: string | null;
  jenis: string;
  status: string;
  keputusan: string | null;
  peran: string | null;
  kartu: unknown;
  anak: { task: string; cakupan: unknown }[] | null;
}

/** Bukti putusan reviewer AMAN untuk SHA kartu (dari `CatatanReview.bukti`, M3b). */
export interface BuktiReviewKartu {
  sesi: string;
  hash_brief: string;
  /** SHA putusan reviewer = SHA kartu. */
  sha: string;
}

export const KODE_APPROVAL = [
  "APPROVAL_TIDAK_ADA",
  "APPROVAL_MENUNGGU",
  "APPROVAL_DITOLAK",
  "APPROVAL_BUKAN_SYSTEM",
  "CAKUPAN_TIDAK_ADA",
  "SENSITIF_TANPA_APPROVAL",
  "SENSITIF_MENUNGGU",
  "SENSITIF_DITOLAK",
  "SENSITIF_BUKAN_SYSTEM",
  "SENSITIF_SHA_BEDA",
  "SENSITIF_PR_BEDA",
  "SENSITIF_BASI_REVIEW",
  "SENSITIF_BASI_CI",
  "MASUKAN_TIDAK_VALID",
] as const;
export type KodeApproval = (typeof KODE_APPROVAL)[number];

const RE_APR = /^APR-([1-9][0-9]{0,8})$/;
const JENIS = new Set(["spec", "kontrak", "sensitif", "tunda"]);
const STATUS = new Set(["waiting", "decided", "dibatalkan"]);
/**
 * Batas daftar mentah satu proyek (`GET /ledger/approvals?project=`) dan batas approval yang RELEVAN
 * (task yang dinilai + induknya). Approval task lain tak diurai penuh, jadi banjir/baris aneh di task
 * lain tak memblok gerbang (#58 W1, S3). Penyaringan `task=` di sisi Cairn: usulan MC berikutnya.
 */
const MAKS_DAFTAR = 200_000;
const MAKS_APPROVAL = 10_000;

const nullAtau = <T>(x: unknown, f: (x: unknown) => T): T | null => (x === null ? null : f(x));
const strNilai = (x: unknown): string =>
  typeof x === "string" && x.length > 0 && x.length <= 1024 ? x : v.tolakNilai();

function bacaApproval(x: unknown): ApprovalCairn {
  const o = v.objek(x);
  const id = v.str(o, "id");
  const m = RE_APR.exec(id);
  const jenis = v.str(o, "jenis");
  const status = v.str(o, "status");
  const keputusan = nullAtau(v.baca(o, "keputusan"), strNilai);
  const peran = nullAtau(v.baca(o, "dibuat_peran"), strNilai);
  if (!m || !JENIS.has(jenis) || !STATUS.has(status)) throw new v.TakValid();
  if (keputusan !== null && keputusan !== "setuju" && keputusan !== "tolak") throw new v.TakValid();
  // `waiting` ⇒ tanpa keputusan; `decided` ⇒ ada keputusan. `dibatalkan` boleh membawa keputusan lama
  // (Cairn `batalkanApproval` saat task mundur tak menghapusnya) dan tak pernah dihitung (#58 W1).
  if (status === "waiting" && keputusan !== null) throw new v.TakValid();
  if (status === "decided" && keputusan === null) throw new v.TakValid();
  const anak = nullAtau(v.baca(o, "anak"), (a) =>
    v.daftar(a, 0, MAKS_APPROVAL).map((y) => {
      const e = v.objek(y);
      return { task: v.str(e, "task"), cakupan: v.baca(e, "cakupan") };
    }),
  );
  return {
    id,
    nomor: Number(m[1]),
    task: nullAtau(v.baca(o, "task"), strNilai),
    jenis,
    status,
    keputusan,
    peran,
    kartu: v.baca(o, "kartu"),
    anak,
  };
}

function bacaTask(x: unknown): TaskCairn {
  const o = v.objek(x);
  return {
    id: v.str(o, "id"),
    induk: nullAtau(v.baca(o, "induk"), strNilai),
    warisan_dicabut: v.bool(o, "warisan_dicabut"),
  };
}

/** Approval non-batal bernomor tertinggi untuk task + jenis, dari SEMUA pembuat (§5.4 a). */
function terakhir(semua: readonly ApprovalCairn[], task: string, jenis: string) {
  let hasil: ApprovalCairn | undefined;
  for (const a of semua)
    if (a.task === task && a.jenis === jenis && a.status !== "dibatalkan")
      if (!hasil || a.nomor > hasil.nomor) hasil = a;
  return hasil;
}

/**
 * Approval milik task `relevan` saja, diurai dan divalidasi KETAT; approval task lain (atau tanpa task,
 * mis. waiver rilis) dilewati tanpa diurai. Entri yang bukan objek / `task` bukan string-atau-null tetap
 * menolak (data Cairn rusak, bukan sesuatu yang bisa dibuat pemegang token).
 */
function bacaSemua(approvals: unknown, relevan: ReadonlySet<string>): ApprovalCairn[] {
  const semua: ApprovalCairn[] = [];
  for (const x of v.daftar(approvals, 0, MAKS_DAFTAR)) {
    const t = v.baca(v.objek(x), "task");
    if (t !== null && typeof t !== "string") throw new v.TakValid();
    if (t === null || !relevan.has(t)) continue;
    semua.push(bacaApproval(x));
    if (semua.length > MAKS_APPROVAL) throw new v.TakValid();
  }
  if (new Set(semua.map((a) => a.id)).size !== semua.length) throw new v.TakValid();
  return semua;
}

type Kode<K extends string> = { lolos: false; kode: K };
const gagal = (kode: KodeApproval): Kode<KodeApproval> => ({ lolos: false, kode });

/** Status keputusan: disetujui, oleh `system`. Urutan cek: menunggu, ditolak, peran. */
function nilaiKeputusan(a: ApprovalCairn, awalan: "APPROVAL" | "SENSITIF") {
  if (a.status === "waiting") return gagal(`${awalan}_MENUNGGU`);
  if (a.keputusan !== "setuju") return gagal(`${awalan}_DITOLAK`);
  if (a.peran !== "system") return gagal(`${awalan}_BUKAN_SYSTEM`);
  return null;
}

/** `cakupan` mentah (diteruskan apa adanya ke `evaluasiCakupan`, yang memvalidasinya penuh). */
function cakupanDari(x: unknown): Cakupan | null {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return null;
  const c = v.amankan(() => v.baca(v.objek(x), "cakupan"), undefined);
  return c === undefined || c === null ? null : (c as Cakupan);
}

/**
 * Kriteria penerimaan (§5.1 butir 7) dari kartu spec `system` yang efektif: spec sendiri → `kartu.kriteria`;
 * warisan → entri task itu di `kartu.rencana.anak[]` spec induk (M4, `terapkanRencana`). Tak ada/rusak → `null`
 * (butir 7 gagal, bukan dilonggarkan). Nilai mentah; `evaluasiPenerimaan` memvalidasinya penuh.
 */
function kriteriaDari(kartu: unknown, task: string, warisan: boolean): unknown[] | null {
  return v.amankan(() => {
    const k = v.objek(kartu);
    if (!warisan) return v.daftar(v.baca(k, "kriteria"), 1, 50);
    const anak = v.daftar(v.baca(v.objek(v.baca(k, "rencana")), "anak"), 0, 100);
    const cocok = anak.map((x) => v.objek(x)).filter((x) => v.baca(x, "task") === task);
    return cocok.length === 1 ? v.daftar(v.baca(cocok[0] as object, "kriteria"), 1, 50) : null;
  }, null);
}

export type HasilApprovalEfektif =
  | {
      lolos: true;
      cakupan: Cakupan;
      /** Kriteria penerimaan spec efektif (`null` = tak ada/rusak; butir 7 menolak). */
      kriteria: unknown[] | null;
    }
  | Kode<KodeApproval>;

function nilaiEfektif(task: unknown, approvals: unknown): HasilApprovalEfektif {
  const t = bacaTask(task);
  const semua = bacaSemua(approvals, new Set(t.induk ? [t.id, t.induk] : [t.id]));
  // Anggota snapshot approval kontrak induk yang terakhir (non-batal), warisan belum dicabut (§5.5 3, 5).
  const kontrakInduk = t.induk ? terakhir(semua, t.induk, "kontrak") : undefined;
  const entriAnak =
    t.warisan_dicabut || !kontrakInduk
      ? undefined
      : kontrakInduk.anak?.find((a) => a.task === t.id);
  let cakupan: Cakupan | null = null;
  let kriteria: unknown[] | null = null;
  for (const jenis of ["spec", "kontrak"] as const) {
    // Approval sendiri (non-batal) mengalahkan warisan untuk jenis itu (§5.5 aturan 7).
    const sendiri = terakhir(semua, t.id, jenis);
    const a = sendiri ?? (entriAnak && t.induk ? terakhir(semua, t.induk, jenis) : undefined);
    if (!a) return gagal("APPROVAL_TIDAK_ADA");
    const k = nilaiKeputusan(a, "APPROVAL");
    if (k) return k;
    // Cakupan: kontrak sendiri → `kartu.cakupan`; warisan → entri anak di snapshot (§5.5 aturan 6).
    if (jenis === "kontrak") cakupan = sendiri ? cakupanDari(a.kartu) : cakupanDari(entriAnak);
    if (jenis === "spec") kriteria = kriteriaDari(a.kartu, t.id, !sendiri);
  }
  return cakupan ? { lolos: true, cakupan, kriteria } : gagal("CAKUPAN_TIDAK_ADA");
}

/**
 * Butir 1 + sumber cakupan butir 4: spec DAN kontrak efektif (sendiri, atau warisan induk lewat
 * keanggotaan snapshot) masing-masing approval terakhir non-batal, `decided`/`setuju`, `system`.
 * Tak pernah melempar; masukan rusak → `MASUKAN_TIDAK_VALID`.
 */
export function approvalEfektif(task: unknown, approvals: unknown): HasilApprovalEfektif {
  return v.amankan(() => nilaiEfektif(task, approvals), gagal("MASUKAN_TIDAK_VALID"));
}

export interface MasukanSensitif {
  task: string;
  pr: number;
  /** SHA kartu = SHA yang di-review (X); head update-merge dinilai pemanggil lewat `putusanBerlaku`. */
  sha: string;
  /** Head yang akan di-merge: = `sha`, atau update-merge M dari `sha` (dibuktikan `putusanBerlaku`). */
  head: string;
  approvals: unknown;
  /** Bukti putusan AMAN TERKINI untuk `sha` (catatan reviewer daemon); `null` = tak ada → basi. */
  review: BuktiReviewKartu | null;
  /**
   * WAJIB eksplisit: bukti CI terkini untuk `sha` (`buktiCI`; `null` = CI tak hijau → basi), atau
   * `"update_merge"` bila head = update-merge M dari `sha` (CI M dinilai butir 2, kartu tetap wajib
   * membawa bukti CI X yang sah). Key hilang → `MASUKAN_TIDAK_VALID`. KONTRAK (M3c-4): `"update_merge"`
   * hanya sah bila `head ≠ sha` (head = X dengan `"update_merge"` → `SENSITIF_BASI_CI`, agar re-run CI X
   * tetap membuat kartu basi); bukti `BuktiCI[]` hanya sah bila `head = sha` (selain itu masukan rusak).
   */
  ci: readonly BuktiCI[] | null | "update_merge";
}

export type HasilApprovalSensitif = { lolos: true; berkas: string[] } | Kode<KodeApproval>;

const samaJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const teksBukti = (o: object, k: string) => {
  const x = v.baca(o, k);
  return typeof x === "string" && x.trim().length > 0 && x.length <= 256 ? x : v.tolakNilai();
};
/** Bukti review berbentuk sah: `sesi`, `hash_brief` tak kosong, `sha` 40 heks. */
const bacaBuktiReview = (x: unknown): BuktiReviewKartu => {
  const o = v.objek(x);
  return {
    sesi: teksBukti(o, "sesi"),
    hash_brief: teksBukti(o, "hash_brief"),
    sha: v.sha(o, "sha"),
  };
};
const bacaBuktiCI = (x: unknown): BuktiCI[] =>
  v.daftar(x, 1, 64).map((y) => {
    const o = v.objek(y);
    return {
      nama: teksBukti(o, "nama"),
      run: v.bulat(o, "run", 1),
      attempt: v.bulat(o, "attempt", 1),
      job: v.bulat(o, "job", 1),
    };
  });

function nilaiSensitif(m: MasukanSensitif): HasilApprovalSensitif {
  const o = v.objek(m);
  const task = v.str(o, "task");
  const pr = v.bulat(o, "pr", 1);
  const sha = v.sha(o, "sha");
  const head = v.sha(o, "head");
  // Masukan daemon divalidasi lebih dulu: review `null` atau sah; `ci` wajib ada (#58 S1, S2).
  const r = v.baca(o, "review");
  const review = r === null ? null : bacaBuktiReview(r);
  const ci = v.baca(o, "ci");
  const ciKini = ci === null || ci === "update_merge" ? ci : bacaBuktiCI(ci);
  if (Array.isArray(ciKini) && head !== sha) throw new v.TakValid();
  const semua = bacaSemua(v.baca(o, "approvals"), new Set([task]));
  const a = terakhir(semua, task, "sensitif");
  if (!a) return gagal("SENSITIF_TANPA_APPROVAL");
  const k = nilaiKeputusan(a, "SENSITIF");
  if (k) return k;
  const kartu = v.objek(a.kartu);
  // Head berubah sesudah approval (putaran perbaikan) → kartu untuk SHA lain = basi.
  if (v.baca(kartu, "head_sha") !== sha) return gagal("SENSITIF_SHA_BEDA");
  if (v.baca(kartu, "pr") !== pr) return gagal("SENSITIF_PR_BEDA");
  // "Terakhir dari semua": kartu dibuat sesudah putusan reviewer dan CI TERAKHIR untuk SHA itu.
  // Review ulang atau re-run CI sesudahnya mengganti bukti → kartu basi, approval diulang.
  // Bukti review: kartu dan terkini sama-sama sah, untuk SHA ini, dan sama persis.
  const reviewKartu = v.amankan(() => bacaBuktiReview(v.baca(kartu, "review")), null);
  if (!review || !reviewKartu || review.sha !== sha || !samaJson(reviewKartu, review))
    return gagal("SENSITIF_BASI_REVIEW");
  const ciKartu = v.amankan(() => bacaBuktiCI(v.baca(kartu, "ci")), null);
  if (!ciKartu || ciKini === null) return gagal("SENSITIF_BASI_CI");
  // `"update_merge"` saat head = X = bukti CI X tak dibandingkan → tolak (M3c-4).
  if (ciKini === "update_merge" && head === sha) return gagal("SENSITIF_BASI_CI");
  if (ciKini !== "update_merge" && !samaJson(ciKartu, ciKini)) return gagal("SENSITIF_BASI_CI");
  const berkas = v.daftar(v.baca(kartu, "berkas_sensitif"), 0, 10_000).map(strNilai);
  return { lolos: true, berkas };
}

/**
 * Butir 5 (§5.4): approval sensitif TERAKHIR task (nomor tertinggi, non-batal) dari SEMUA pembuat wajib
 * `decided`/`setuju` + `system`, `kartu.head_sha == sha`, `kartu.pr == pr`, dan bukti review/CI di
 * kartu sama dengan bukti terkini. Approval `agent` yang lebih baru → gagal (bukan diabaikan).
 * Mengembalikan `berkas_sensitif` kartu untuk dibandingkan dengan diff head (§5.3). Tak pernah melempar.
 */
export function approvalSensitif(m: MasukanSensitif): HasilApprovalSensitif {
  return v.amankan(() => nilaiSensitif(m), gagal("MASUKAN_TIDAK_VALID"));
}
