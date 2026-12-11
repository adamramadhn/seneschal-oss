import { createHash } from "node:crypto";
import { GalatRunner, type KodeGalat } from "../galat.js";
import type { KonfigGit } from "../git/jalankan.js";
import type { Peluncur } from "../peluncur.js";
import { bacaHeadPasca, type HeadPasca } from "../reviewer/head-pasca.js";
import { headClone } from "../reviewer/review.js";
import { jalankanSandbox, slotSandbox } from "../reviewer/sandbox.js";
import { kerjakanGiliran, type OpsiGiliran } from "../runner.js";
import type { BriefPerencana } from "./brief.js";
import {
  HASH_SKEMA_RENCANA,
  type KodeRencana,
  type Rencana,
  SKEMA_RENCANA,
  validasiRencana,
} from "./skema.js";

/** Alat sesi perencana: baca saja, tanpa Bash (sama dengan `ALAT.perencana` di `deploy/lib/sesi-lib.mjs`). */
export const ALAT_PERENCANA: readonly string[] = Object.freeze([
  "Read",
  "Glob",
  "Grep",
  "mcp__cairn",
]);

const RE_SHA = /^[0-9a-f]{40}$/;

export type KodePerencanaan =
  | KodeGalat
  | KodeRencana
  | "KLON_BUKAN_SHA"
  | "KLON_BERUBAH"
  | "STREAM_TERPOTONG"
  | "KELUARAN_BENTUK_SALAH";

/** Bukti rencana: terikat brief, skema, sesi, proyek/repo, dan basis `main` milik daemon. */
export interface BuktiRencana {
  hashBrief: string;
  /** Proyek dan repo brief (review #69 C1); `terapkanRencana` mewajibkan sama dengan tujuannya. */
  project: string;
  repo: string;
  hashSkema: string;
  /** SHA `main` yang di-checkout untuk perencana. */
  basis: string;
  sesi: string;
  model: string;
  /** Model menurut stream (tak tepercaya). */
  modelSesi: string | null;
  effort: string;
  berkasStream: string;
}

export type HasilPerencanaan =
  | { sah: true; rencana: Rencana; bukti: BuktiRencana }
  | { sah: false; kode: KodePerencanaan };

export interface OpsiPerencanaan
  extends Omit<OpsiGiliran, "brief" | "skemaJson" | "alatDiizinkan" | "lanjut"> {
  /** Proyek tujuan rencana; wajib sama dengan `brief.project`. */
  project: string;
  /** Repo rencana (allowlist sensitif per repo untuk validasi penanda `sensitif`); = `brief.repo`. */
  repo: string;
  /** SHA `main` yang daemon checkout-kan di `clone` (dari mirror); diverifikasi sebelum DAN sesudah. */
  basis: string;
  brief: BriefPerencana;
  git: KonfigGit;
  /**
   * Peluncur WAJIB: sandbox slot `plan` (§4.2) yang terdaftar lewat `daftarkanPeluncurSandbox`.
   * Peluncur lain (mis. `PeluncurLokal`, uid daemon) hanya dengan `lokalDisengaja`.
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

const tidakSah = (kode: KodePerencanaan): HasilPerencanaan => ({ sah: false, kode });

async function headSama(k: KonfigGit, clone: string, sha: string): Promise<boolean> {
  try {
    return (await headClone(k, clone)) === sha;
  } catch {
    return false;
  }
}

/**
 * Satu giliran perencana (M4): sesi BARU di sandbox slot `plan`, alat `ALAT_PERENCANA`, skema daemon
 * (`--json-schema`). Rencana sah hanya bila giliran `selesai`, stream utuh, HEAD clone = `basis` sebelum
 * DAN sesudah giliran, dan keluaran lolos `validasiRencana`. Selain itu tidak sah dengan kode tetap.
 */
export async function jalankanPerencanaan(opsi: OpsiPerencanaan): Promise<HasilPerencanaan> {
  // Satu salinan di awal (getter dibaca tepat sekali); `opsi` tak dibaca lagi sesudah ini.
  const { project, repo, basis, git, brief, lokalDisengaja, peluncur, headPasca, ...giliran } = {
    ...opsi,
  };
  const teks = brief?.teks;
  const hashDiberikan = brief?.hash;
  // Brief terikat proyek/repo/basis (review #69 C1): brief untuk tujuan lain ditolak tanpa sesi.
  if (brief?.project !== project || brief?.repo !== repo || brief?.basis !== basis)
    throw new GalatRunner(
      "ARGUMEN_TIDAK_VALID",
      "brief perencana bukan untuk proyek/repo/basis ini",
    );
  if (typeof basis !== "string" || !RE_SHA.test(basis))
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "basis perencana tidak valid");
  let jalankan = jalankanSandbox(peluncur, "plan");
  // Peluncur sandbox slot lain (mis. `rev`) tak pernah jatuh ke jalur `lokalDisengaja` (review #68 B3).
  const slot = slotSandbox(peluncur);
  if (slot !== undefined && slot !== "plan")
    throw new GalatRunner(
      "ARGUMEN_TIDAK_VALID",
      `peluncur sandbox slot ${slot} bukan untuk perencana`,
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
      "perencana wajib peluncur sandbox slot plan terdaftar (lokalDisengaja hanya tes)",
    );
  if (typeof teks !== "string")
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "teks brief tidak valid");
  const hashBrief = createHash("sha256").update(teks).digest("hex");
  if (hashDiberikan !== hashBrief)
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "hash brief tidak cocok dengan teksnya");
  // S4 #111: cek HEAD sebelum giliran dilewati HANYA untuk clone sesi (berkotak), yang wajib `headPasca`.
  const cloneSesi = giliran.cloneSesi === true;
  if (cloneSesi !== (headPasca !== undefined))
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "cloneSesi dan headPasca wajib berpasangan");
  const headSesudah = async () =>
    headPasca ? bacaHeadPasca(headPasca) === basis : await headSama(git, giliran.clone, basis);
  if (!cloneSesi && !(await headSama(git, giliran.clone, basis))) return tidakSah("KLON_BUKAN_SHA");
  const h = await kerjakanGiliran({
    ...giliran,
    peluncur: { jalankan },
    brief: teks,
    alatDiizinkan: ALAT_PERENCANA,
    skemaJson: SKEMA_RENCANA,
    lanjut: false,
  });
  if (h.status !== "selesai") return tidakSah(h.kode ?? "GALAT_INTERNAL");
  if (h.stream?.terpotong !== false) return tidakSah("STREAM_TERPOTONG");
  if (!(await headSesudah())) return tidakSah("KLON_BERUBAH");
  const hasil = h.stream?.hasil;
  if (hasil?.terstrukturDitolak) return tidakSah("KELUARAN_BENTUK_SALAH");
  const v = validasiRencana(hasil?.terstruktur, repo);
  if (!v.sah) return tidakSah(v.kode);
  return {
    sah: true,
    rencana: v.rencana,
    bukti: {
      hashBrief,
      project,
      repo,
      hashSkema: HASH_SKEMA_RENCANA,
      basis,
      sesi: giliran.sesiId,
      model: giliran.model,
      modelSesi: h.stream?.modelInit ?? null,
      effort: giliran.effort,
      berkasStream: h.berkasStream,
    },
  };
}
