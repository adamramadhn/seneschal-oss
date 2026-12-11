import { CABANG_BASE } from "../git/cabang.js";
import * as v from "./validasi.js";

/**
 * Metadata PR dari GitHub (`gh pr view <n> -R <repo> --json number,url,state,isDraft,isCrossRepository,
 * baseRefName,headRefName,headRefOid,headRepository,headRepositoryOwner`), BUKAN dari enqueue.
 */
export interface MetadataPR {
  number: number;
  url: string;
  state: string;
  isDraft: boolean;
  isCrossRepository: boolean;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  headRepository: { name: string };
  headRepositoryOwner: { login: string };
}

/** Harapan dari Cairn/daemon. */
export interface HarapanPR {
  /** `pemilik/nama`, persis seperti konfigurasi daemon (tanpa normalisasi huruf). */
  repo: string;
  task: string;
  /** Nomor PR yang tercatat di Cairn. */
  pr: number;
  /** SHA head yang lolos gerbang lain (40 hex huruf kecil). */
  sha: string;
}

export const KODE_METADATA = [
  "PR_REPO_SALAH",
  "PR_NOMOR_SALAH",
  "PR_LINTAS_REPO",
  "PR_BASE_SALAH",
  "PR_HEAD_SALAH",
  "PR_SHA_SALAH",
  "PR_TIDAK_TERBUKA",
  "PR_DRAFT",
  "MASUKAN_TIDAK_VALID",
] as const;
export type KodeMetadata = (typeof KODE_METADATA)[number];

const RE_REPO = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})$/;

function nilai(meta: MetadataPR, h: HarapanPR): v.Putusan<KodeMetadata> {
  const e = v.objek(h);
  const repo = v.str(e, "repo");
  const cocok = RE_REPO.exec(repo);
  const task = v.str(e, "task");
  if (!cocok || !v.RE_TASK_GERBANG.test(task)) throw new v.TakValid();
  const pr = v.bulat(e, "pr", 1);
  const harapanSha = v.sha(e, "sha");

  // Semua field GitHub dibaca (dan diperiksa tipenya) lebih dulu; field hilang/salah tipe = tidak valid.
  const m = v.objek(meta);
  const g = {
    number: v.bulat(m, "number", 1),
    url: v.str(m, "url"),
    state: v.str(m, "state"),
    isDraft: v.bool(m, "isDraft"),
    isCrossRepository: v.bool(m, "isCrossRepository"),
    baseRefName: v.str(m, "baseRefName"),
    headRefName: v.str(m, "headRefName"),
    headRefOid: v.str(m, "headRefOid"),
    headRepo: v.str(v.objek(v.baca(m, "headRepository")), "name"),
    headPemilik: v.str(v.objek(v.baca(m, "headRepositoryOwner")), "login"),
  };
  const gagal = (kode: KodeMetadata) => ({ lolos: false, kode }) as const;
  // `url` PR memuat repo base + nomor; dicocokkan persis (repo dulu, lalu nomor).
  if (!g.url.startsWith(`https://github.com/${repo}/pull/`)) return gagal("PR_REPO_SALAH");
  if (g.number !== pr || g.url !== `https://github.com/${repo}/pull/${pr}`)
    return gagal("PR_NOMOR_SALAH");
  if (g.isCrossRepository !== false || g.headPemilik !== cocok[1] || g.headRepo !== cocok[2])
    return gagal("PR_LINTAS_REPO");
  if (g.baseRefName !== CABANG_BASE) return gagal("PR_BASE_SALAH");
  if (g.headRefName !== `seneschal/${task}`) return gagal("PR_HEAD_SALAH");
  if (g.headRefOid !== harapanSha) return gagal("PR_SHA_SALAH");
  if (g.state !== "OPEN") return gagal("PR_TIDAK_TERBUKA");
  // Draft ditolak: draft = penulis menyatakan belum siap; antrean tidak menafsirkan maksud lain.
  if (g.isDraft !== false) return gagal("PR_DRAFT");
  return { lolos: true };
}

/**
 * Verifikasi metadata PR §5.1 butir 8 (fungsi murni). Lolos hanya bila: URL = PR `pr` di `repo` persis,
 * `number === pr`, bukan lintas repo (head milik `repo` sendiri), base `main`, head `seneschal/<task>`,
 * `headRefOid === sha` (persis; SHA pendek/huruf besar ≠), state `OPEN`, bukan draft. Pelanggaran pertama
 * menurut urutan di atas menentukan kode. Tak pernah melempar.
 */
export function verifikasiMetadataPR(
  meta: MetadataPR,
  harapan: HarapanPR,
): v.Putusan<KodeMetadata> {
  return v.amankan(() => nilai(meta, harapan), v.TIDAK_VALID);
}
