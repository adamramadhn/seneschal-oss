import { CABANG_BASE } from "../git/cabang.js";
import * as v from "./validasi.js";

/**
 * CI hijau §5.2 dari **Actions API** (M2a3, §10.3 S14): token daemon fine-grained PAT tak punya izin
 * Checks (hanya GitHub App), jadi bukti CI = job workflow run, bukan check run atau commit status.
 * Commit status TIDAK PERNAH dibaca sebagai bukti hijau.
 */
export interface MasukanCI {
  /** SHA head yang dievaluasi (yang akan di-merge). */
  sha: string;
  /** `pemilik/nama`; run dari repo/head repo lain (fork) = asing. */
  repo: string;
  /** Nomor PR dan task yang dievaluasi: run `pull_request` wajib milik PR ini (`seneschal/<task>` → `main`). */
  pr: number;
  task: string;
  /** Nama job wajib repo (konfigurasi daemon), dicocokkan persis (case-sensitive, tanpa trim). */
  wajib: readonly string[];
  /** Path workflow yang ADA di ujung `main` terverifikasi mirror (`MirrorAntrean.workflowMain`). */
  workflow: readonly string[];
  /**
   * MENTAH dari `KlienGitHubAntrean.runCI(sha)`: `[{ run, job }]`, `run` = workflow run REST
   * (`actions/runs?head_sha=`), `job` = SEMUA job attempt terbaru run itu (`attempts/{run_attempt}/jobs`).
   */
  run: unknown;
  /** Jam dari pemanggil (fungsi ini tak membaca jam): `sekarangMs - mulaiMs >= batasMs` = habis. */
  waktu: { mulaiMs: number; sekarangMs: number; batasMs: number };
}

export const KODE_CI = [
  "CI_TANPA_CHECK",
  "CI_CHECK_HILANG",
  "CI_MENUNGGU",
  "CI_GAGAL",
  "CI_TIDAK_SUKSES",
  "CI_SHA_SALAH",
  "CI_CHECK_ASING",
  "CI_CHECK_GANDA",
  "CI_PR_TAK_TERIKAT",
  "CI_BATAS_WAKTU",
  "MASUKAN_TIDAK_VALID",
] as const;
export type KodeCI = (typeof KODE_CI)[number];

/**
 * Setiap `lolos: false` = TIDAK boleh merge. `tunggu: true` tidak pernah berarti lolos: hanya izin
 * mengevaluasi ulang nanti (run/job belum ada/masih berjalan, batas waktu belum habis). `tunggu: false` =
 * final untuk evaluasi ini; `CI_BATAS_WAKTU` → `halted` (§5.2). `MASUKAN_TIDAK_VALID` (mis. data `gh`
 * rusak) → pemanggil memilih coba ulang terbatas atau `halted`, tak pernah merge.
 */
export type PutusanCI = { lolos: true } | { lolos: false; kode: KodeCI; tunggu: boolean };

/** Nama job wajib bawaan per repo (§5.2), salinan baru tiap panggilan; repo lain → `undefined`. */
export function checkWajibBawaan(repo: string): string[] | undefined {
  // `-oss` = nama baru sesudah repo dipindah (publik): aturan sama persis dengan nama lama.
  if (repo === "adamramadhn/seneschal" || repo === "adamramadhn/seneschal-oss") return ["test"];
  if (repo === "adamramadhn/hermes-client" || repo === "adamramadhn/hermes-client-oss")
    return ["check (node 22)", "check (node 26)"];
  return undefined;
}

/** Event yang sah menghasilkan bukti CI. Lainnya (`pull_request_target`, `workflow_dispatch`, `dynamic`, …) = asing. */
export const EVENT_CI: readonly string[] = Object.freeze(["pull_request", "push"]);
export const MAKS_RUN_CI = 50;
const MAKS_JOB = 1000;
const MAKS_WAJIB = 64;
/** Status run/job yang belum selesai menurut GitHub. Status lain yang bukan `completed` = tak dikenal. */
const STATUS_BERJALAN = new Set(["queued", "in_progress", "waiting", "requested", "pending"]);
/** Kesimpulan gagal (pekerja memperbaiki). Kesimpulan lain selain `success` = `CI_TIDAK_SUKSES`. */
const KESIMPULAN_GAGAL = new Set(["failure", "timed_out", "startup_failure"]);
/** Urutan prioritas bila beberapa hal bermasalah: yang final lebih dulu dari yang menunggu. */
const PRIORITAS: readonly KodeCI[] = [
  "MASUKAN_TIDAK_VALID",
  "CI_GAGAL",
  "CI_TIDAK_SUKSES",
  "CI_MENUNGGU",
  "CI_CHECK_HILANG",
];
const TUNGGU: ReadonlySet<KodeCI> = new Set(["CI_TANPA_CHECK", "CI_CHECK_HILANG", "CI_MENUNGGU"]);

interface Job {
  id: number;
  run: number;
  attempt: number;
  nama: string;
  status: string;
  kesimpulan: string | null;
  headSha: string;
}
interface Run {
  id: number;
  path: string;
  event: string;
  attempt: number;
  status: string;
  headSha: string;
  repo: string;
  /** `head_repository.full_name`; `null` (fork terhapus) = asing. */
  headRepo: string | null;
  /** `head_branch` (`null` untuk sebagian event). */
  cabang: string | null;
  /** `pull_requests[]`: nomor, `base.ref`, `head.ref`. */
  prs: { nomor: number; base: string; head: string }[];
  job: Job[];
}

const kesimpulan = (o: object): string | null => {
  const k = v.baca(o, "conclusion");
  if (k !== null && (typeof k !== "string" || k.length === 0)) throw new v.TakValid();
  return k;
};

function bacaRun(x: unknown): Run {
  const o = v.objek(x);
  const r = v.objek(v.baca(o, "run"));
  const id = v.bulat(r, "id", 1);
  const attempt = v.bulat(r, "run_attempt", 1);
  const hr = v.baca(r, "head_repository");
  const cabang = v.baca(r, "head_branch");
  if (cabang !== null && typeof cabang !== "string") throw new v.TakValid();
  const prs = v.daftar(v.baca(r, "pull_requests"), 0, 100).map((x) => {
    const p = v.objek(x);
    return {
      nomor: v.bulat(p, "number", 1),
      base: v.str(v.objek(v.baca(p, "base")), "ref"),
      head: v.str(v.objek(v.baca(p, "head")), "ref"),
    };
  });
  const job = v.daftar(v.baca(o, "job"), 0, MAKS_JOB).map((y): Job => {
    const j = v.objek(y);
    // Job wajib milik run DAN attempt ini: attempt lama (re-run) tak pernah ikut dinilai.
    if (v.bulat(j, "run_id", 1) !== id || v.bulat(j, "run_attempt", 1) !== attempt)
      throw new v.TakValid();
    return {
      id: v.bulat(j, "id", 1),
      run: id,
      attempt,
      nama: v.str(j, "name"),
      status: v.str(j, "status"),
      kesimpulan: kesimpulan(j),
      headSha: v.str(j, "head_sha"),
    };
  });
  return {
    id,
    path: v.str(r, "path"),
    event: v.str(r, "event"),
    attempt,
    status: v.str(r, "status"),
    headSha: v.str(r, "head_sha"),
    repo: v.str(v.objek(v.baca(r, "repository")), "full_name"),
    headRepo: hr === null ? null : v.str(v.objek(hr), "full_name"),
    cabang,
    prs,
    job,
  };
}

function kodeStatus(status: string): KodeCI | undefined {
  if (status === "completed") return undefined;
  return STATUS_BERJALAN.has(status) ? "CI_MENUNGGU" : "MASUKAN_TIDAK_VALID";
}

function kodeJob(j: Job | undefined): KodeCI | undefined {
  if (!j) return "CI_CHECK_HILANG";
  const s = kodeStatus(j.status);
  if (s) return s;
  if (j.kesimpulan === null) return "MASUKAN_TIDAK_VALID";
  if (j.kesimpulan === "success") return undefined;
  return KESIMPULAN_GAGAL.has(j.kesimpulan) ? "CI_GAGAL" : "CI_TIDAK_SUKSES";
}

const daftarStr = (x: unknown, min: number, maks: number): string[] => {
  const d = v.daftar(x, min, maks).map((n) => {
    if (typeof n !== "string" || n.length === 0 || n.length > 1024) throw new v.TakValid();
    return n;
  });
  if (new Set(d).size !== d.length) throw new v.TakValid();
  return d;
};

/** Bukti CI hijau per nama job wajib (M3c): diikat ke kartu sensitif ("terakhir dari semua", §5.4). */
export interface BuktiCI {
  nama: string;
  run: number;
  attempt: number;
  job: number;
}

function nilai(m: MasukanCI, bukti?: BuktiCI[]): PutusanCI {
  const o = v.objek(m);
  const target = v.sha(o, "sha");
  const repo = v.str(o, "repo");
  const pr = v.bulat(o, "pr", 1);
  const task = v.str(o, "task");
  if (!v.RE_TASK_GERBANG.test(task)) throw new v.TakValid();
  const cabangTask = `seneschal/${task}`;
  const wajib = new Set(daftarStr(v.baca(o, "wajib"), 1, MAKS_WAJIB));
  const workflow = new Set(daftarStr(v.baca(o, "workflow"), 0, 256));
  const run = v.daftar(v.baca(o, "run"), 0, MAKS_RUN_CI).map(bacaRun);
  const job = run.flatMap((r) => r.job);
  if (job.length > MAKS_JOB) throw new v.TakValid();
  if (new Set(run.map((r) => r.id)).size !== run.length) throw new v.TakValid();
  if (new Set(job.map((j) => j.id)).size !== job.length) throw new v.TakValid();
  const w = v.objek(v.baca(o, "waktu"));
  const mulai = v.bulat(w, "mulaiMs", 0);
  const sekarang = v.bulat(w, "sekarangMs", mulai);
  const habis = sekarang - mulai >= v.bulat(w, "batasMs", 1);

  const putus = (kode: KodeCI): PutusanCI => {
    const tunggu = TUNGGU.has(kode);
    return tunggu && habis
      ? { lolos: false, kode: "CI_BATAS_WAKTU", tunggu: false }
      : { lolos: false, kode, tunggu };
  };

  if (run.length === 0) return putus("CI_TANPA_CHECK");
  // Data untuk SHA lain di daftar "untuk SHA ini" = sumber data rusak/tertukar: tolak semuanya.
  if (run.some((r) => r.headSha !== target) || job.some((j) => j.headSha !== target))
    return putus("CI_SHA_SALAH");
  // Run sah: workflow yang ADA di `main` (workflow yang hanya ada di branch PR tak bisa menyamar sebagai
  // CI; agent juga tak bisa mengubah `.github/workflows`, `WORKFLOW_DILARANG`), event push/pull_request,
  // repo dan head repo = repo ini (bukan fork). Run `pull_request` juga wajib milik PR yang dievaluasi
  // (#54 S54-3): `head_branch` = `seneschal/<task>` DAN `pull_requests[]` memuat nomor PR itu dengan
  // base `main` dan head yang sama (PR lain dengan head SHA sama, mis. base lain, = asing).
  // `pull_requests` KOSONG (PR sudah merged/ditutup, atau GitHub tak mengikat run) = kode sendiri
  // `CI_PR_TAK_TERIKAT` (#57). Run `push` hanya dari branch `main` atau `seneschal/<task>`.
  const cacat = (r: Run): "ASING" | "TAK_TERIKAT" | null => {
    if (!workflow.has(r.path) || !EVENT_CI.includes(r.event)) return "ASING";
    if (r.repo !== repo || r.headRepo !== repo) return "ASING";
    if (r.event === "push")
      return r.cabang === CABANG_BASE || r.cabang === cabangTask ? null : "ASING";
    if (r.cabang !== cabangTask) return "ASING";
    if (r.prs.length === 0) return "TAK_TERIKAT";
    const milik = r.prs.some(
      (p) => p.nomor === pr && p.base === CABANG_BASE && p.head === cabangTask,
    );
    return milik ? null : "ASING";
  };
  const sah = (r: Run) => cacat(r) === null;
  const asing = run.filter((r) => !sah(r));
  // Nama wajib di run asing = penyamaran/penimpaan check CI (final).
  const bernamaWajib = asing.filter((r) => r.job.some((j) => wajib.has(j.nama)));
  if (bernamaWajib.some((r) => cacat(r) === "ASING")) return putus("CI_CHECK_ASING");
  if (bernamaWajib.length > 0) return putus("CI_PR_TAK_TERIKAT");
  const kode = new Set<KodeCI | undefined>();
  // Run yang belum selesai (asing: bisa masih menambah job bernama wajib; sah: belum final, #54 S54-2)
  // = tunggu; status tak dikenal = masukan tidak valid (gagal-tertutup).
  for (const r of run) kode.add(kodeStatus(r.status));
  // Nama wajib > 1 job di attempt TERBARU semua run sah (dua job bernama sama dalam satu run, atau dua run
  // sah berbeda, mis. workflow kedua/push + pull_request) = tak bisa ditentukan mana yang sah; tidak
  // memilih berdasarkan id/urutan (final). Re-run flaky tak ganda: hanya attempt terbaru yang diambil.
  const perNama = new Map<string, Job>();
  for (const r of run.filter(sah))
    for (const j of r.job) {
      if (!wajib.has(j.nama)) continue;
      if (perNama.has(j.nama)) return putus("CI_CHECK_GANDA");
      perNama.set(j.nama, j);
    }
  for (const n of wajib) kode.add(kodeJob(perNama.get(n)));
  const pertama = PRIORITAS.find((k) => kode.has(k));
  if (pertama) return putus(pertama);
  for (const [nama, j] of perNama) bukti?.push({ nama, run: j.run, attempt: j.attempt, job: j.id });
  bukti?.sort((a, b) => (a.nama < b.nama ? -1 : 1));
  return { lolos: true };
}

/**
 * Evaluasi CI hijau §5.2 (fungsi murni). Hijau hanya bila SETIAP nama wajib punya TEPAT SATU job di
 * attempt terbaru run sah untuk `sha`, `completed` + `success`, tak ada nama wajib di run asing, dan SEMUA
 * run (sah maupun asing) sudah `completed`. Job non-wajib tidak memengaruhi putusan (tetapi tetap harus berbentuk sah).
 * Tak pernah melempar.
 */
export function evaluasiCI(m: MasukanCI): PutusanCI {
  return v.amankan(() => nilai(m), { ...v.TIDAK_VALID, tunggu: false });
}

/**
 * Bukti CI hijau (job wajib: run, attempt, id job; terurut nama) bila dan hanya bila `evaluasiCI` lolos;
 * selain itu `null`. Re-run apa pun (attempt/run/job baru) mengubah bukti, jadi kartu sensitif yang
 * mengikat bukti lama menjadi basi. Tak pernah melempar.
 */
export function buktiCI(m: MasukanCI): BuktiCI[] | null {
  const bukti: BuktiCI[] = [];
  const p = v.amankan(() => nilai(m, bukti), { lolos: false } as PutusanCI);
  return p.lolos ? bukti : null;
}
