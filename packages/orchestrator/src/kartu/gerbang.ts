import { himpunanSama, putusanBerlaku, type SumberReviewer } from "../antrean/berlaku.js";
import { buktiCI } from "../antrean/ci.js";
import {
  type FaktaGerbang,
  type Gerbang,
  gerbangBawaan,
  type HasilPemeriksa,
  type Pemeriksa,
} from "../antrean/gerbang.js";
import * as v from "../antrean/validasi.js";
import { evaluasiCakupan } from "../gerbang/cakupan.js";
import type { FaktaDiff } from "../gerbang/diff.js";
import { evaluasiPenerimaan } from "../gerbang/penerimaan.js";
import { berkasSensitif, repoDikenal } from "../gerbang/sensitif.js";
import { pindaiTodo, putusanTodo } from "../gerbang/todo.js";
import { hashKriteria, VERSI_TEMPLAT_REVIEWER } from "../reviewer/brief.js";
import { amanUntuk, type CatatanReview } from "../reviewer/review.js";
import { approvalEfektif, approvalSensitif } from "./approval.js";
import type { KlienApproval } from "./cairn.js";

/** Sumber data gerbang M3c. Semua dibaca SAAT pemeriksa dipanggil (bukan dari fakta awal langkah). */
export interface SumberGerbangM3c {
  /** Cairn dengan token `system`. */
  cairn: KlienApproval;
  /** Fakta diff `basis...sha` di mirror daemon repo itu (`ambilFaktaDiff`, merge-base tunggal). */
  diff(repo: string, basis: string, sha: string): Promise<FaktaDiff>;
  /** Catatan putusan reviewer TERKINI untuk task + SHA persis (penyimpanan daemon), atau `null`. */
  review(task: string, sha: string): Promise<CatatanReview | null>;
}

const gagal = (kode: string): HasilPemeriksa => ({ lolos: false, kode });

/**
 * Data Cairn task: proyek, repo, dan approval proyek (semua status), dibaca saat dipanggil. Task yang
 * dikembalikan Cairn wajib ber-`id` = task yang diminta; bentuk rusak → `null`.
 */
export async function dataCairnTask(cairn: Pick<KlienApproval, "task" | "approvals">, id: string) {
  const task = await cairn.task(id);
  const o = v.amankan(() => {
    const t = v.objek(task);
    return { project: v.str(t, "project"), repo: v.str(t, "repo"), id: v.str(t, "id") };
  }, null);
  if (!o || o.id !== id) return null;
  return { ...o, task, approvals: await cairn.approvals(o.project) };
}
const dataCairn = (s: SumberGerbangM3c, f: FaktaGerbang) => dataCairnTask(s.cairn, f.task);

export type HasilKriteriaEfektif =
  | { ok: true; project: string; repo: string; kriteria: readonly string[] }
  | { ok: false; kode: string };

/**
 * Kriteria penerimaan spec efektif task (`approvalEfektif(...).kriteria`) dari Cairn: sumber TUNGGAL untuk
 * brief reviewer (alur review M5a2) DAN gerbang butir 3 (`hashKriteria`) / 7 (`KP-<i>`). Tak pernah melempar.
 */
export async function kriteriaEfektif(
  cairn: Pick<KlienApproval, "task" | "approvals">,
  task: string,
): Promise<HasilKriteriaEfektif> {
  try {
    const c = await dataCairnTask(cairn, task);
    if (!c) return { ok: false, kode: "CAIRN_DATA_RUSAK" };
    const ef = approvalEfektif(c.task, c.approvals);
    if (!ef.lolos) return { ok: false, kode: ef.kode };
    const k: unknown = ef.kriteria;
    if (!Array.isArray(k) || k.length < 1 || !k.every((x) => typeof x === "string"))
      return { ok: false, kode: "PENERIMAAN_KRITERIA_TIDAK_ADA" };
    return { ok: true, project: c.project, repo: c.repo, kriteria: Object.freeze([...k]) };
  } catch {
    return { ok: false, kode: "CAIRN_GAGAL" };
  }
}

export type HasilReviewTerikat =
  | { ok: true; project: string; repo: string; kriteria: readonly string[] }
  /** `REVIEW_BUKAN_AMAN`, `REVIEW_BASI` (kriteria/templat berubah: review ulang), atau kode `kriteriaEfektif`. */
  | { ok: false; kode: string };

/**
 * SATU penilaian bersama (review #81 W1) untuk gerbang butir 3 (`reviewerTerikat`) DAN alur pasca-review
 * sebelum kartu sensitif/enqueue: catatan AMAN untuk task + SHA persis (`amanUntuk`), DAN bukti catatan
 * terikat kriteria spec efektif KINI (`hashKriteria(kriteriaEfektif(...))`) + `VERSI_TEMPLAT_REVIEWER`.
 * Spec disetujui ulang sesudah review / templat lama → `REVIEW_BASI`. Tak pernah melempar.
 */
export async function reviewTerikat(
  cairn: Pick<KlienApproval, "task" | "approvals">,
  catatan: unknown,
  task: string,
  sha: string,
): Promise<HasilReviewTerikat> {
  try {
    if (!amanUntuk(catatan, task, sha)) return { ok: false, kode: "REVIEW_BUKAN_AMAN" };
    const ef = await kriteriaEfektif(cairn, task);
    if (!ef.ok) return ef;
    const b = (catatan as CatatanReview).bukti;
    if (b?.hashKriteria !== hashKriteria(ef.kriteria) || b?.versiTemplat !== VERSI_TEMPLAT_REVIEWER)
      return { ok: false, kode: "REVIEW_BASI" };
    return ef;
  } catch {
    return { ok: false, kode: "REVIEW_BUKAN_AMAN" };
  }
}

/**
 * Gerbang M3c + M5a2 (§5.1): butir 1 (approval efektif), 3 (reviewer, M3b), 4 (cakupan), 5 (sensitif
 * terikat SHA), 6 (TODO), 7 (tes penerimaan, `evaluasiPenerimaan`) tersambung; butir 2 dan 8 dari
 * `gerbangBawaan`. Kini SEMUA butir punya penilaian, jadi gerbang ini boleh lolos penuh: penjadwal boleh
 * memanggil `langkahAntrean` HANYA dengan gerbang ini (§10.3 W4), tak pernah dengan `gerbangBawaan`.
 * Repo tak terdaftar / task Cairn untuk repo lain → ditolak di setiap butir yang tersambung. Diff dihitung
 * sekali per (repo, basis, sha) dan dibagi antarpemeriksa.
 */
export function gerbangM3c(s: SumberGerbangM3c): Gerbang {
  let memo: { kunci: string; diff: Promise<FaktaDiff> } | undefined;
  const diff = (f: FaktaGerbang) => {
    const kunci = `${f.repo}:${f.ujungMain}:${f.sha}`;
    if (memo?.kunci !== kunci) {
      const m = { kunci, diff: s.diff(f.repo, f.ujungMain, f.sha) };
      // Galat git sementara tak boleh menempel: entri yang gagal dibuang (langkah berikutnya mencoba ulang).
      m.diff.catch(() => {
        if (memo === m) memo = undefined;
      });
      memo = m;
    }
    return memo.diff;
  };
  /** Prasyarat bersama: repo terdaftar, task Cairn ada dan untuk repo yang sama. */
  const dengan =
    (
      fn: (
        f: FaktaGerbang,
        c: NonNullable<Awaited<ReturnType<typeof dataCairn>>>,
      ) => Promise<HasilPemeriksa>,
    ): Pemeriksa =>
    async (f) => {
      if (!repoDikenal(f.repo)) return gagal("REPO_TIDAK_DIKENAL");
      const c = await dataCairn(s, f);
      if (!c) return gagal("CAIRN_DATA_RUSAK");
      if (c.repo !== f.repo) return gagal("TASK_REPO_BEDA");
      return fn(f, c);
    };

  // Butir 1: diperiksa ulang tepat sebelum merge, jadi SELALU membaca Cairn (bukan dari fakta).
  const approval = dengan(async (_f, c) => {
    const h = approvalEfektif(c.task, c.approvals);
    return h.lolos ? { lolos: true } : gagal(h.kode);
  });

  // Butir 4: cakupan efektif (kontrak sendiri atau entri anak snapshot) atas diff main...head.
  const cakupan = dengan(async (f, c) => {
    const d = await diff(f);
    // Y4: head = leluhur basis → diff kosong lolos semua pemeriksaan lain; tolak eksplisit.
    if (d.entri.length === 0) return gagal("PR_TANPA_PERUBAHAN");
    const ef = approvalEfektif(c.task, c.approvals);
    if (!ef.lolos) return gagal(ef.kode);
    const h = evaluasiCakupan(d, ef.cakupan);
    return h.lolos ? { lolos: true } : gagal(h.kode);
  });

  // Butir 5: berkas sensitif diff head; ada → approval sensitif sah untuk X (terakhir dari semua,
  // bukti review/CI terkini), himpunan berkas head = kartu X, dan head = X atau update-merge sah.
  const sensitif = dengan(async (f, c) => {
    const b = berkasSensitif(await diff(f), { repo: f.repo });
    if (!b.ok) return gagal(b.kode);
    if (b.berkas.length === 0) return { lolos: true };
    const r = await s.review(f.task, f.direview);
    const review =
      r && amanUntuk(r, f.task, f.direview)
        ? { sesi: r.bukti.sesi, hash_brief: r.bukti.hashBrief, sha: f.direview }
        : null;
    // Bukti CI dibandingkan hanya bila head = X; untuk update-merge M, CI M dinilai butir 2.
    const ci =
      f.sha === f.direview
        ? buktiCI({
            sha: f.sha,
            repo: f.repo,
            pr: f.pr,
            task: f.task,
            wajib: f.wajib,
            workflow: f.workflow,
            run: f.runCI,
            waktu: f.waktu,
          })
        : ("update_merge" as const);
    const a = approvalSensitif({
      task: f.task,
      pr: f.pr,
      sha: f.direview,
      head: f.sha,
      approvals: c.approvals,
      review,
      ci,
    });
    if (!a.lolos) return gagal(a.kode);
    if (!himpunanSama(b.berkas, a.berkas)) return gagal("SENSITIF_BERKAS_BEDA");
    return putusanBerlaku(f.direview, f.sha, f.updateMerge);
  });

  // Butir 6: TODO baru wajib `TODO(PND-n)` dengan PND open di proyek task.
  const todo = dengan(async (f, c) => {
    const h = pindaiTodo(await diff(f));
    const p = putusanTodo(h, await s.cairn.pendingTerbuka(c.project));
    return p.lolos ? { lolos: true } : gagal(p.kode);
  });

  // Butir 7 (M5a2): setiap kriteria spec efektif dinamai `KP-<i>` di baris tes yang ditambahkan diff;
  // kecocokan isinya dinilai reviewer (butir 3).
  const penerimaan = dengan(async (f, c) => {
    const ef = approvalEfektif(c.task, c.approvals);
    if (!ef.lolos) return gagal(ef.kode);
    const h = evaluasiPenerimaan(await diff(f), ef.kriteria, f.repo);
    if (h.lolos) return { lolos: true };
    // Nomor kriteria yang belum dinamai ikut di kode (maks 10) agar operator/pemilik tahu yang kurang.
    if ("hilang" in h) {
      const n = h.hilang.slice(0, 10).map((i) => `KP-${i}`);
      const lagi = h.hilang.length > 10 ? [`LAGI-${h.hilang.length - 10}`] : [];
      return gagal([h.kode, ...n, ...lagi].join(":"));
    }
    return gagal(h.kode);
  });

  // Butir 3 (#84 S4): putusan AMAN untuk SHA itu SAJA tak cukup; bukti catatan wajib mengikat kriteria
  // spec efektif yang SAMA (hash) dan versi templat reviewer kini. Review dari brief tanpa kriteria,
  // kriteria basi (spec berubah), atau templat lama → tidak aman (review diulang).
  const reviewerTerikat: SumberReviewer = {
    async aman(task, sha) {
      try {
        // Penilaian SAMA dengan alur pasca-review (`reviewTerikat`, #81 W1).
        return (await reviewTerikat(s.cairn, await s.review(task, sha), task, sha)).ok;
      } catch {
        return false;
      }
    },
  };
  const dasar = gerbangBawaan({ reviewer: reviewerTerikat });
  return Object.freeze({ ...dasar, approval, cakupan, sensitif, todo, penerimaan });
}
