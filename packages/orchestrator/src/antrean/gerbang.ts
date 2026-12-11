import {
  type FaktaUpdateMerge,
  pemeriksaReviewer,
  pemeriksaSensitif,
  type SumberReviewer,
  type SumberSensitif,
} from "./berlaku.js";
import { evaluasiCI } from "./ci.js";
import { verifikasiMetadataPR } from "./metadata.js";

/** Butir gerbang §5.1, berurutan (1–8). */
export const BUTIR_GERBANG = [
  "approval",
  "ci",
  "reviewer",
  "cakupan",
  "sensitif",
  "todo",
  "penerimaan",
  "metadata",
] as const;
export type ButirGerbang = (typeof BUTIR_GERBANG)[number];

/** Fakta yang diambil proses antrean SEBELUM gerbang (data mentah; tiap pemeriksa memvalidasi sendiri). */
export interface FaktaGerbang {
  repo: string;
  task: string;
  /** Nomor PR dan SHA head yang diharapkan (daemon/Cairn), bukan dari GitHub. */
  pr: number;
  sha: string;
  /** SHA yang di-review (X). `sha` = X, atau update-merge M buatan daemon dari X (§5.3). */
  direview: string;
  /** Fakta untuk `putusanBerlaku(direview, sha, …)`: parent head, ujung `main`, catatan daemon. */
  updateMerge: FaktaUpdateMerge;
  /** Metadata PR mentah dari GitHub (`KlienGitHubAntrean.metadataPR`). */
  metadata: unknown;
  /** Workflow run + job attempt terbaru, mentah (`KlienGitHubAntrean.runCI`). */
  runCI: unknown;
  /** Nama job wajib repo (konfigurasi daemon). */
  wajib: readonly string[];
  /** Path workflow di ujung `main` terverifikasi (`MirrorAntrean.workflowMain(ujungMain)`). */
  workflow: readonly string[];
  /** Jam dari pemanggil, untuk batas tunggu CI. */
  waktu: { mulaiMs: number; sekarangMs: number; batasMs: number };
  /** Ujung `main` terverifikasi di mirror. */
  ujungMain: string;
}

/** `tunggu: true` = boleh dievaluasi ulang nanti; TIDAK PERNAH berarti lolos. */
export type HasilPemeriksa = { lolos: true } | { lolos: false; kode: string; tunggu?: boolean };
export type Pemeriksa = (f: FaktaGerbang) => HasilPemeriksa | Promise<HasilPemeriksa>;
/**
 * Kontrak untuk implementasi butir (M3a–M3c): pemeriksa dipanggil LAGI tepat sebelum merge untuk butir
 * `approval` (§5.1 butir 1, "diperiksa ulang tepat sebelum merge"). Karena itu pemeriksa `approval` WAJIB
 * membaca Cairn langsung setiap kali dipanggil, BUKAN dari `fakta` (fakta diambil sekali di awal langkah).
 */
export type Gerbang = Readonly<Record<ButirGerbang, Pemeriksa>>;

export interface HasilGerbangMerge {
  /** `true` hanya bila SETIAP butir yang diperiksa mengembalikan `lolos === true`. */
  lolos: boolean;
  /** `true` hanya bila tidak lolos dan SEMUA butir yang gagal bertanda `tunggu: true`. */
  tunggu: boolean;
  hasil: Record<ButirGerbang, HasilPemeriksa>;
}

/** Pemeriksa butir yang belum diimplementasi (M3a/M3b/M3c): menolak semua (§5.1, default-deny). */
export const tolakBelumAda: Pemeriksa = () => ({ lolos: false, kode: "GERBANG_BELUM_ADA" });

/**
 * Gerbang bawaan: butir 2 (CI, §5.2, Actions API M2a3) dan 8 (metadata PR) tersambung ke M2a1; butir 3 (reviewer) dan
 * 5 (sensitif) memakai `putusanBerlaku` (M2b) HANYA bila sumber datanya diberikan (M3b/M3a/M3c); butir
 * 1, 4, 6, 7 menolak semua. Akibatnya gerbang bawaan TIDAK PERNAH lolos sebelum M3a/M3c.
 */
export function gerbangBawaan(
  sumber: { reviewer?: SumberReviewer; sensitif?: SumberSensitif } = {},
): Gerbang {
  return Object.freeze({
    approval: tolakBelumAda,
    ci: (f: FaktaGerbang) =>
      evaluasiCI({
        sha: f.sha,
        repo: f.repo,
        pr: f.pr,
        task: f.task,
        wajib: f.wajib,
        workflow: f.workflow,
        waktu: f.waktu,
        run: f.runCI,
      }),
    reviewer: sumber.reviewer ? pemeriksaReviewer(sumber.reviewer) : tolakBelumAda,
    cakupan: tolakBelumAda,
    sensitif: sumber.sensitif ? pemeriksaSensitif(sumber.sensitif) : tolakBelumAda,
    todo: tolakBelumAda,
    penerimaan: tolakBelumAda,
    metadata: (f: FaktaGerbang) =>
      verifikasiMetadataPR(f.metadata as never, {
        repo: f.repo,
        task: f.task,
        pr: f.pr,
        sha: f.sha,
      }),
  });
}

const gagal = (kode: string): HasilPemeriksa => ({ lolos: false, kode });

/** Satu pemeriksa: hilang/melempar/batas waktu/hasil berbentuk aneh = gagal; tak pernah melempar. */
async function periksa(g: Gerbang, b: ButirGerbang, f: FaktaGerbang, batasMs: number) {
  let timer: NodeJS.Timeout | undefined;
  try {
    const d = Object.getOwnPropertyDescriptor(g, b);
    const fn: unknown = d && "value" in d ? d.value : undefined;
    if (typeof fn !== "function") return gagal("PEMERIKSA_HILANG");
    const habis = new Promise<HasilPemeriksa>((r) => {
      timer = setTimeout(() => r(gagal("PEMERIKSA_BATAS_WAKTU")), batasMs);
    });
    const h: unknown = await Promise.race([Promise.resolve().then(() => fn(f)), habis]);
    if (typeof h !== "object" || h === null) return gagal("HASIL_TIDAK_VALID");
    const { lolos, kode, tunggu } = h as Record<string, unknown>;
    if (lolos === true) return { lolos: true } as const;
    if (lolos !== false || typeof kode !== "string" || kode === "")
      return gagal("HASIL_TIDAK_VALID");
    return tunggu === true ? { lolos: false, kode, tunggu: true } : gagal(kode);
  } catch {
    return gagal("PEMERIKSA_GALAT");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Jalankan butir `butir` (bawaan semua 1–8) secara paralel, masing-masing dengan batas waktu. Lolos hanya
 * bila SEMUA lolos; daftar butir kosong = tidak lolos. Tak pernah melempar.
 */
export async function jalankanGerbang(
  g: Gerbang,
  f: FaktaGerbang,
  batasMs: number,
  butir: readonly ButirGerbang[] = BUTIR_GERBANG,
): Promise<HasilGerbangMerge> {
  const batas = Number.isSafeInteger(batasMs) && batasMs > 0 ? batasMs : 1;
  // Butir tak dikenal tak punya pemeriksa → `PEMERIKSA_HILANG` (gagal).
  const daftar = [...new Set(butir)];
  const nilai = await Promise.all(daftar.map((b) => periksa(g, b, f, batas)));
  const hasil = Object.fromEntries(
    daftar.map((b, i) => [b, nilai[i]]),
  ) as HasilGerbangMerge["hasil"];
  const gagalSemua = nilai.filter((h) => h?.lolos !== true);
  const lolos = daftar.length > 0 && gagalSemua.length === 0;
  const tunggu =
    !lolos && gagalSemua.length > 0 && gagalSemua.every((h) => h && !h.lolos && h.tunggu);
  return { lolos, tunggu, hasil };
}
