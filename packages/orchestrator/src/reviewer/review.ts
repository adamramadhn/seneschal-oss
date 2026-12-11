import { createHash } from "node:crypto";
import type { SumberReviewer } from "../antrean/berlaku.js";
import { GalatRunner, type KodeGalat } from "../galat.js";
import { keGalatGit } from "../git/galat.js";
import { gitOk, type KonfigGit } from "../git/jalankan.js";
import type { Peluncur } from "../peluncur.js";
import { kerjakanGiliran, type OpsiGiliran } from "../runner.js";
import { diffLengkapMenurutTeks } from "./brief.js";
import { bacaHeadPasca, type HeadPasca } from "./head-pasca.js";
import { jalankanSandbox, slotSandbox } from "./sandbox.js";
import {
  HASH_SKEMA_REVIEWER,
  type KeluaranReviewer,
  type KodeKeluaran,
  SKEMA_KELUARAN_REVIEWER,
  validasiKeluaran,
} from "./skema.js";

/**
 * Alat sesi reviewer: baca saja, TANPA Bash sama sekali (M3b-3). Aturan prefiks `Bash(git log:*)` tak bisa
 * melarang `--output=<berkas>` di posisi mana pun (menulis berkas apa saja sebagai uid sesi), jadi git
 * ditiadakan; diff disertakan daemon di brief. `deploy/lib/sesi-lib.mjs` (`ALAT.reviewer`, milik root)
 * wajib menyusul tanpa `Bash(git …)` (§10.3 Z17); sampai itu tes hanya mengizinkan selisih entri tersebut.
 */
export const ALAT_REVIEWER: readonly string[] = Object.freeze([
  "Read",
  "Glob",
  "Grep",
  "mcp__cairn",
]);

const RE_SHA = /^[0-9a-f]{40}$/;

/** Brief reviewer dari templat daemon: teks, sidik sha256 hex (diverifikasi ulang), diff lengkap atau tidak. */
export interface BriefReviewer {
  teks: string;
  hash: string;
  /** false = patch tak disertakan (terlalu besar): putusan `aman` tidak sah (`DIFF_TIDAK_LENGKAP`). */
  diffLengkap: boolean;
  /**
   * Review #84 S4: `hashKriteria(kriteria)` dari kriteria yang ADA di brief + versi templat. Disalin ke bukti
   * catatan; gerbang butir 3 (`gerbangM3c`) mencocokkannya dengan `approvalEfektif(...).kriteria` dan versi
   * templat kini. Tak ada (brief lama/tes) → bukti `null` → gerbang butir 3 menolak.
   */
  hashKriteria?: string;
  versiTemplat?: number;
}

/** HEAD clone (commit) menurut git daemon. Dipakai sebelum DAN sesudah giliran reviewer. */
export async function headClone(k: KonfigGit, clone: string): Promise<string> {
  try {
    const keluar = await gitOk(k, ["rev-parse", "--verify", "HEAD^{commit}"], "GIT_GAGAL", {
      cwd: clone,
    });
    return keluar.trim();
  } catch (e) {
    throw keGalatGit(e);
  }
}

export type KodeReview =
  | KodeGalat
  | KodeKeluaran
  | "KLON_BUKAN_SHA"
  | "KLON_BERUBAH"
  | "STREAM_TERPOTONG"
  | "DIFF_TIDAK_LENGKAP";

/** Bukti untuk Cairn/log: putusan terikat brief, skema, sesi, dan SHA milik daemon. */
export interface BuktiReview {
  hashBrief: string;
  hashSkema: string;
  sesi: string;
  /** Model yang diminta daemon (`--model`). */
  model: string;
  /** Model menurut baris `system/init` stream (tak tepercaya; null bila tak ada). */
  modelSesi: string | null;
  effort: string;
  berkasStream: string;
  /** Review #84 S4: kriteria + templat yang dinilai reviewer (`null` = tak diketahui → gerbang menolak). */
  hashKriteria: string | null;
  versiTemplat: number | null;
}

/** Putusan reviewer yang SAH, terikat ke `sha` yang DISERAHKAN daemon (bukan SHA laporan model). */
export interface CatatanReview {
  task: string;
  sha: string;
  putusan: KeluaranReviewer["putusan"];
  ringkasan: string;
  temuan: KeluaranReviewer["temuan"];
  bukti: BuktiReview;
}

export type HasilReview = { sah: true; catatan: CatatanReview } | { sah: false; kode: KodeReview };

export interface OpsiReview
  extends Omit<OpsiGiliran, "brief" | "skemaJson" | "alatDiizinkan" | "lanjut"> {
  /** SHA yang daemon checkout-kan di `clone` (dari mirror). Satu-satunya SHA putusan. */
  sha: string;
  brief: BriefReviewer;
  /** Sesi penulis PR (pekerja); reviewer wajib sesi lain (§5.1 butir 3). */
  sesiPenulis: readonly string[];
  /** Konfigurasi git daemon, untuk memverifikasi HEAD clone sebelum dan sesudah giliran. */
  git: KonfigGit;
  /**
   * Peluncur WAJIB, tanpa bawaan. Produksi: peluncur sandbox slot `rev` (§4.2) yang terdaftar lewat
   * `daftarkanPeluncurSandbox` (`src/reviewer/sandbox.ts`, modul dalam). Peluncur lain (mis.
   * `PeluncurLokal`, uid daemon) hanya dengan `lokalDisengaja`.
   */
  peluncur: Peluncur;
  /** Hanya tes/pengembangan: izinkan peluncur yang tidak terdaftar sebagai sandbox. */
  lokalDisengaja?: true;
  /**
   * Z18 (M5b-5, W2 #111): berkas HEAD yang dicatat helper pasca (root) sesudah giliran. WAJIB bila
   * `cloneSesi: true` (clone hanya ada di namespace kotak dan disiapkan helper pra, yang memverifikasi HEAD
   * saat clone): HEAD tak diperiksa sebelum giliran, dan sesudahnya dibaca dari berkas ini (tanpa git).
   * Tanpa `cloneSesi` ditolak.
   */
  headPasca?: HeadPasca;
}

const tidakSah = (kode: KodeReview): HasilReview => ({ sah: false, kode });

async function headSama(k: KonfigGit, clone: string, sha: string): Promise<boolean> {
  try {
    return (await headClone(k, clone)) === sha;
  } catch {
    return false;
  }
}

/**
 * Satu giliran reviewer (M3b): sesi BARU, alat `ALAT_REVIEWER`, skema daemon (`--json-schema`). Putusan
 * sah hanya bila giliran `selesai` (termasuk bukan `HASIL_GANDA`), HEAD clone = `sha` sebelum DAN
 * sesudah giliran, dan keluaran lolos `validasiKeluaran` terhadap `sha` milik daemon. Selain itu tidak
 * sah dengan kode tetap (gagal-tertutup). Putusan untuk head lain = basi (`putusanBerlaku`, M2b).
 */
export async function jalankanReview(opsi: OpsiReview): Promise<HasilReview> {
  // Satu salinan di awal (getter dibaca tepat sekali); sesudah ini `opsi` tidak dibaca lagi, jadi nilai
  // yang diperiksa = nilai yang dipakai (tak ada beda antara pemeriksaan dan pemakaian di sela `await`).
  const { sha, sesiPenulis, git, brief, lokalDisengaja, peluncur, headPasca, ...giliran } = {
    ...opsi,
  };
  const teks = brief?.teks;
  const hashDiberikan = brief?.hash;
  const diffDiberikan = brief?.diffLengkap;
  const hk = brief?.hashKriteria;
  const vt = brief?.versiTemplat;
  const hashKriteriaBrief = typeof hk === "string" && /^[0-9a-f]{64}$/.test(hk) ? hk : null;
  const versiTemplat = Number.isSafeInteger(vt) && (vt as number) > 0 ? (vt as number) : null;
  const penulis = Array.isArray(sesiPenulis) ? [...sesiPenulis] : null;
  if (typeof sha !== "string" || !RE_SHA.test(sha))
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "SHA review tidak valid");
  if (penulis === null || penulis.includes(giliran.sesiId))
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "sesi reviewer harus bukan sesi penulis");
  // Sandbox terdaftar → fungsi yang dicek saat pendaftaran (`p.jalankan` tidak dibaca lagi). Selainnya
  // hanya dengan `lokalDisengaja` (tes), dan `jalankan` dibaca tepat sekali.
  let jalankan = jalankanSandbox(peluncur, "rev");
  // Peluncur sandbox terdaftar untuk slot LAIN (mis. `plan`) tak pernah jatuh ke jalur `lokalDisengaja`
  // (review #68 B3): langsung galat.
  const slot = slotSandbox(peluncur);
  if (slot !== undefined && slot !== "rev")
    throw new GalatRunner(
      "ARGUMEN_TIDAK_VALID",
      `peluncur sandbox slot ${slot} bukan untuk reviewer`,
    );
  if (
    jalankan === undefined &&
    lokalDisengaja === true &&
    typeof peluncur === "object" &&
    peluncur
  ) {
    const f: unknown = peluncur.jalankan;
    if (typeof f === "function") jalankan = (f as Peluncur["jalankan"]).bind(peluncur);
  }
  if (jalankan === undefined)
    throw new GalatRunner(
      "ARGUMEN_TIDAK_VALID",
      "reviewer wajib peluncur sandbox terdaftar (lokalDisengaja hanya tes)",
    );
  if (typeof teks !== "string")
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "teks brief tidak valid");
  const hashBrief = createHash("sha256").update(teks).digest("hex");
  if (hashDiberikan !== hashBrief)
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "hash brief tidak cocok dengan teksnya");
  // Diff lengkap hanya bila pemanggil menyatakannya DAN struktur teks berhash setuju (baris sesudah judul
  // Patch = pagar kutipan, bukan penanda); isi data (mis. AGENTS.md) tak memengaruhinya.
  const diffLengkap = diffDiberikan === true && diffLengkapMenurutTeks(teks);
  // S4 #111: cek HEAD sebelum giliran dilewati HANYA untuk clone sesi (berkotak), yang wajib `headPasca`.
  const cloneSesi = giliran.cloneSesi === true;
  if (cloneSesi !== (headPasca !== undefined))
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "cloneSesi dan headPasca wajib berpasangan");
  const headSesudah = async () =>
    headPasca ? bacaHeadPasca(headPasca) === sha : await headSama(git, giliran.clone, sha);
  if (!cloneSesi && !(await headSama(git, giliran.clone, sha))) return tidakSah("KLON_BUKAN_SHA");
  const h = await kerjakanGiliran({
    ...giliran,
    peluncur: { jalankan },
    brief: teks,
    alatDiizinkan: ALAT_REVIEWER,
    skemaJson: SKEMA_KELUARAN_REVIEWER,
    lanjut: false,
  });
  if (h.status !== "selesai") return tidakSah(h.kode ?? "GALAT_INTERNAL");
  if (h.stream?.terpotong !== false) return tidakSah("STREAM_TERPOTONG");
  if (!(await headSesudah())) return tidakSah("KLON_BERUBAH");
  const hasil = h.stream?.hasil;
  if (hasil?.terstrukturDitolak) return tidakSah("KELUARAN_BENTUK_SALAH");
  const v = validasiKeluaran(hasil?.terstruktur, sha);
  if (!v.sah) return tidakSah(v.kode);
  if (v.keluaran.putusan === "aman" && !diffLengkap) return tidakSah("DIFF_TIDAK_LENGKAP");
  return {
    sah: true,
    catatan: {
      task: giliran.task,
      sha,
      putusan: v.keluaran.putusan,
      ringkasan: v.keluaran.ringkasan,
      temuan: v.keluaran.temuan,
      bukti: {
        hashBrief,
        hashSkema: HASH_SKEMA_REVIEWER,
        sesi: giliran.sesiId,
        model: giliran.model,
        modelSesi: h.stream?.modelInit ?? null,
        effort: giliran.effort,
        berkasStream: h.berkasStream,
        hashKriteria: hashKriteriaBrief,
        versiTemplat,
      },
    },
  };
}

/** `true` hanya untuk catatan sah, task dan SHA persis sama, putusan `aman`. Tak pernah melempar. */
export function amanUntuk(c: unknown, task: string, sha: string): boolean {
  try {
    const x = c as CatatanReview | null;
    return (
      x !== null &&
      typeof x === "object" &&
      RE_SHA.test(sha) &&
      x.task === task &&
      x.sha === sha &&
      x.putusan === "aman"
    );
  } catch {
    return false;
  }
}

/**
 * `SumberReviewer` (butir 3 gerbang, M2b) dari penyimpanan catatan daemon: `cari(task, sha)` mengembalikan
 * catatan putusan untuk SHA PERSIS itu (atau null). Head lain dinilai `pemeriksaReviewer` lewat
 * `putusanBerlaku`; galat penyimpanan → `false`.
 */
export function sumberReviewer(
  cari: (task: string, sha: string) => Promise<CatatanReview | null>,
): SumberReviewer {
  return {
    async aman(task, sha) {
      try {
        return amanUntuk(await cari(task, sha), task, sha);
      } catch {
        return false;
      }
    },
  };
}
