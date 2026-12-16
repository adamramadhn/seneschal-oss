import { CABANG_BASE } from "../git/cabang.js";
import type { KlienGitHubAntrean } from "../github/klien.js";
import { bidangPR, coba } from "./bantu.js";
import type { CatatanUpdateMerge } from "./berlaku.js";
import type { ItemAntrean, KlienAntrean, KunciAntrean } from "./cairn.js";
import { type FaktaGerbang, type Gerbang, gerbangBawaan, jalankanGerbang } from "./gerbang.js";
import { cekPascaMerge } from "./merge.js";
import type { MirrorAntrean } from "./mirror.js";
import { terimaMergedW1 } from "./rekonsiliasi.js";
import * as v from "./validasi.js";

/**
 * Alarm ke pemilik (push/chat; M5a2). Galat alarm ditelan: halted tetap dicoba. `pascaMerge: true` = PR
 * sudah ATAU mungkin sudah merged (state tak diketahui): pemilik memeriksa GitHub sebelum bertindak.
 */
export interface Alarm {
  kirim(a: {
    repo: string;
    /** Repo milik baris alur bila beda dari `repo` terkonfigurasi (mis. `ALUR_REPO_LAIN`). */
    repoAlur?: string;
    task: string;
    kode: string;
    pascaMerge: boolean;
  }): Promise<void>;
}

/** PR + head yang di-review menurut catatan daemon (M5a2; satu-satunya sumber sebelum MC2). `null` = tak merge. */
export interface SumberHarapan {
  harapan(task: string): Promise<{ pr: number; sha: string } | null>;
}

/** Status daemon untuk update-merge (implementasi SQLite = M5a2). */
export interface CatatanDaemon {
  /** Update-merge terakhir yang dibuat daemon untuk task; `null` = belum ada. */
  terakhir(task: string): Promise<CatatanUpdateMerge | null>;
  /** Dicatat SEBELUM push: M yang terlihat di GitHub selalu sudah tercatat "dibuat daemon dari X". */
  catat(task: string, c: CatatanUpdateMerge): Promise<void>;
  /** Dicatat TEPAT SEBELUM `gh pr merge` (§6.2): bahan rekonsiliasi crash (`rekonsiliasiAntrean`). */
  catatMerge(task: string, c: CatatanMerge): Promise<void>;
  /** Catatan merge terakhir untuk task; `null` = daemon tak pernah mencoba merge. */
  merge(task: string): Promise<CatatanMerge | null>;
}

/** Ujung `main` terverifikasi dan head lolos gerbang saat daemon memanggil `gh pr merge`. */
export interface CatatanMerge {
  pr: number;
  main: string;
  head: string;
}

export interface KonfigProses {
  repo: string;
  /** Pemegang kunci (mis. `seneschal@host`); `wajib` = `checkWajibBawaan(repo)`. */
  holder: string;
  wajib: readonly string[];
  /** Batas tunggu CI/fakta sejak item masuk `ci`; lewat → halted (§5.2). */
  batasTungguMs: number;
  batasPemeriksaMs?: number;
  /** Lease kunci repo (≤ 900, §6.2); kunci yang gagal dilepas habis sendiri. */
  ttlKunciDetik?: number;
  cairn: KlienAntrean;
  github: KlienGitHubAntrean;
  mirror: MirrorAntrean;
  alarm: Alarm;
  /** `KendaliJeda` (M5a1). Melempar/bukan `true` = terjeda. */
  jeda: { bolehMerge(): boolean };
  harapan: SumberHarapan;
  catatan: CatatanDaemon;
  /** Login GitHub token daemon (K5) untuk W1 di cabang S2; tak diisi → PR yang sudah merged selalu halted. */
  akunDaemon?: string;
  /** Bawaan `gerbangBawaan()` (default-deny). */
  gerbang?: Gerbang;
  jam?: () => number;
}

export type HasilLangkah =
  | { aksi: "kosong" | "kunci_sibuk" }
  | { aksi: "dijeda" | "menunggu" | "galat"; task: string; kode?: string }
  | { aksi: "update_merge"; task: string; sha: string }
  | { aksi: "merged"; task: string; mergeSha: string }
  | { aksi: "halted"; task: string; kode: string; pascaMerge: boolean };

const bolehMerge = (j: KonfigProses["jeda"]) => {
  try {
    return j.bolehMerge() === true;
  } catch {
    return false;
  }
};

/**
 * Satu langkah proses antrean untuk `repo` (dipanggil penjadwal berulang; idempoten; lihat README).
 * Tak merge di titik gagal mana pun sebelum merge; gagal SESUDAH merge → halted + alarm (§6.2).
 * Kunci selalu dilepas di `finally`; bila lepas gagal, lease habis sendiri. Melempar hanya sebelum kunci.
 */
export async function langkahAntrean(k: KonfigProses): Promise<HasilLangkah> {
  const pra = await pilih(k);
  if (!pra) return { aksi: "kosong" };
  if (!bolehMerge(k.jeda)) return { aksi: "dijeda", task: pra.task };
  const ttl = k.ttlKunciDetik ?? 900;
  const kunci = await k.cairn.ambilKunci(k.repo, k.holder, ttl);
  if (!kunci) return { aksi: "kunci_sibuk" };
  try {
    // C4: status bisa berubah (mis. owner halt) di antara daftar pertama dan kunci: baca ulang.
    const item = await coba(() => pilih(k)).catch(() => null);
    if (item === null) return { aksi: "galat", task: pra.task, kode: "DAFTAR_GAGAL" };
    return item ? await proses(k, item, kunci, ttl) : { aksi: "kosong" };
  } finally {
    await coba(() => k.cairn.lepasKunci(kunci)).catch(() => {});
  }
}

async function pilih(k: KonfigProses): Promise<ItemAntrean | undefined> {
  const milikRepo = (await k.cairn.daftar()).filter((i) => i.repo === k.repo);
  return (
    milikRepo.find((i) => i.status === "ci") ??
    milikRepo.filter((i) => i.status === "ready").sort((a, b) => a.urutan - b.urutan)[0]
  );
}

async function proses(
  k: KonfigProses,
  item: ItemAntrean,
  kunci: KunciAntrean,
  ttl: number,
): Promise<HasilLangkah> {
  const { task } = item;
  const jam = k.jam ?? Date.now;
  const halted = async (kode: string, pascaMerge = false): Promise<HasilLangkah> => {
    await coba(() => k.alarm.kirim({ repo: k.repo, task, kode, pascaMerge })).catch(() => {});
    const t = { status: "halted", token: kunci.token, alasan: kode } as const;
    await coba(() => k.cairn.transisi(task, t)).catch(() => {});
    return { aksi: "halted", task, kode, pascaMerge };
  };

  if (item.status === "ready") {
    try {
      await k.cairn.transisi(task, { status: "ci", token: kunci.token });
    } catch {
      return { aksi: "galat", task, kode: "CI_DITOLAK_CAIRN" };
    }
  }
  let mulaiMs = item.status === "ci" ? Date.parse(item.diperbarui) : jam();
  // Waktu masuk `ci` tak terbaca → dianggap sudah habis (tidak menunggu tanpa batas).
  const habis = () => !(jam() - mulaiMs < k.batasTungguMs);
  // `pascaMerge` = state PR tak diketahui (fakta gagal): PR mungkin sudah merged (crash/merge manual).
  const tunggu = (kode: string, pascaMerge = false) =>
    habis() ? halted(kode, pascaMerge) : ({ aksi: "menunggu", task, kode } as const);
  const h = await coba(() => k.harapan.harapan(task)).catch(() => null);
  // #76 S1: item yang SUDAH `ci` sebelum langkah ini mungkin sudah di-merge (crash, merge manual), jadi
  // halt tanpa harapan/catatan = mungkin pasca-merge; item `ready` belum pernah melewati merge daemon.
  const mungkinMerged = item.status === "ci";
  if (!h || !Number.isSafeInteger(h.pr) || h.pr < 1 || !v.RE_SHA_GERBANG.test(h.sha))
    return halted("HARAPAN_TIDAK_ADA", mungkinMerged);
  // X = SHA yang di-review; head = X, atau update-merge M terakhir yang dibuat daemon dari X (§5.3).
  const x = h.sha;
  const um = await coba(() => k.catatan.terakhir(task)).catch(() => undefined);
  if (um === undefined) return tunggu("CATATAN_GAGAL", mungkinMerged);
  const dariX = um !== null && um?.dariHead === x;
  const head = dariX ? um.sha : x;
  if (dariX && !(v.RE_SHA_GERBANG.test(um.sha) && Number.isFinite(um.dibuatMs)))
    return halted("CATATAN_RUSAK", mungkinMerged);
  // Batas tunggu CI untuk M dihitung sejak M dibuat (bukan sejak item masuk `ci`).
  if (dariX) mulaiMs = Math.max(mulaiMs, um.dibuatMs);
  if ((item.pr !== undefined && item.pr !== h.pr) || (item.head_sha ?? head) !== head)
    return halted("HARAPAN_BEDA_CAIRN", mungkinMerged);
  let fakta: FaktaGerbang;
  try {
    const [metadata, runCI, [ujungMain, workflow], parentM] = await Promise.all([
      k.github.metadataPR(h.pr),
      k.github.runCI(head),
      // Workflow sah = yang ada di ujung `main` yang SAMA dengan basis evaluasi ini (§5.2, M2a3).
      k.mirror.segarkanMain().then(async (m) => [m, await k.mirror.workflowMain(m)] as const),
      k.mirror.parent(head),
    ]);
    const waktu = { mulaiMs, sekarangMs: jam(), batasMs: k.batasTungguMs };
    const dasar = { repo: k.repo, task, pr: h.pr, sha: head, direview: x, wajib: k.wajib, waktu };
    const updateMerge = { parentM, ujungMain, catatan: dariX ? um : null };
    fakta = { ...dasar, metadata, runCI, ujungMain, workflow, updateMerge };
  } catch {
    // Data GitHub/mirror tak lengkap → jangan evaluasi; coba ulang sampai batas tunggu. State PR tak
    // diketahui, jadi halted sesudah batas = mungkin pasca-merge (alarm `pascaMerge: true`).
    return tunggu("FAKTA_GAGAL", true);
  }
  // S2: PR sudah merged sebelum gerbang (crash di sela merge dan `merged`, mis. rekonsiliasi start
  // kalah oleh lease lama, atau merge manual): pemeriksaan W1 yang sama dengan rekonsiliasi (kunci dipegang).
  const pm = bidangPR(fakta.metadata);
  if (pm?.state === "MERGED") {
    // Catatan merge wajib untuk head yang dievaluasi langkah ini (X atau update-merge M).
    const r = await coba(() => terimaMergedW1(k, task, h.pr, pm, kunci, ttl, head)).catch(
      () => null,
    );
    if (r === null)
      return habis()
        ? halted("PR_SUDAH_MERGED", true)
        : { aksi: "menunggu", task, kode: "FAKTA_GAGAL" };
    if (r.ok) return { aksi: "merged", task, mergeSha: r.mergeSha };
    return r.sementara ? { aksi: "galat", task, kode: r.kode } : halted(r.kode, true);
  }
  const g = k.gerbang ?? gerbangBawaan();
  const batas = k.batasPemeriksaMs ?? 60_000;
  const hasil = await jalankanGerbang(g, fakta, batas);
  if (!hasil.lolos) {
    const [butir, r] = Object.entries(hasil.hasil).find(([, x]) => !x.lolos) ?? ["?", null];
    const kode = `${butir}:${r && !r.lolos ? r.kode : "?"}`;
    return hasil.tunggu ? tunggu(kode) : halted(kode);
  }
  let basisSama: boolean;
  try {
    basisSama = await k.mirror.leluhur(fakta.ujungMain, head);
  } catch {
    return tunggu("BASIS_GAGAL");
  }
  if (!basisSama) {
    // Rantai update-merge (main bergerak lagi setelah M) tidak sah: review diulang (R5).
    if (head !== x) return halted("RANTAI_UPDATE_MERGE");
    return updateMerge(k, task, x, fakta.ujungMain, kunci.token, halted, tunggu, jam);
  }

  // Tepat sebelum merge: jeda, approval efektif (§5.1 butir 1) DAN approval sensitif (butir 5: approval
  // `agent` lebih baru atau pembatalan di sela pemeriksaan → gagal; diff di-memo), kunci masih dipegang.
  if (!bolehMerge(k.jeda)) return { aksi: "dijeda", task };
  if (!(await jalankanGerbang(g, fakta, batas, ["approval", "sensitif"])).lolos)
    return halted("APPROVAL_BERUBAH");
  try {
    await k.cairn.perpanjangKunci(kunci, ttl);
  } catch {
    return { aksi: "galat", task, kode: "KUNCI_HILANG" };
  }

  try {
    const c = { pr: h.pr, main: fakta.ujungMain, head };
    await coba(() => k.catatan.catatMerge(task, c));
  } catch {
    return { aksi: "galat", task, kode: "CATATAN_GAGAL" };
  }
  // gh bisa gagal SETELAH GitHub merge (jaringan, batas waktu): status PR yang menentukan (S3).
  let galatMerge: "tidak" | "ditolak" | "tak_pasti" = "tidak";
  try {
    await k.github.merge(h.pr, head);
  } catch (e) {
    galatMerge = (e as { kode?: unknown })?.kode === "MERGE_DITOLAK" ? "ditolak" : "tak_pasti";
  }
  // M5a3: lease bisa habis selama merge + cek pasca-merge (gh/mirror lambat). Token yang lewat ditolak
  // Cairn untuk transisi APA PUN (termasuk halted): alarm terkirim tetapi item tetap `ci`. Jadi lease
  // diperpanjang dulu; gagal → `galat` tanpa alarm, langkah berikutnya menilai ulang di bawah kunci baru
  // (cabang S2/W1 bila sudah merged, gerbang biasa bila belum).
  const lease = async (): Promise<boolean> =>
    coba(() => k.cairn.perpanjangKunci(kunci, ttl)).then(
      () => true,
      () => false,
    );
  const kunciHilang = { aksi: "galat", task, kode: "KUNCI_HILANG_PASCA_MERGE" } as const;
  const haltedPasca = async (kode: string, pascaMerge = true): Promise<HasilLangkah> =>
    (await lease()) ? halted(kode, pascaMerge) : kunciHilang;
  try {
    const m = bidangPR(await k.github.metadataPR(h.pr));
    if (m?.state !== "MERGED") {
      if (galatMerge === "ditolak") return haltedPasca("MERGE_GAGAL", false);
      return haltedPasca(
        galatMerge === "tak_pasti" ? "MERGE_TAK_PASTI" : "MERGE_TAK_TERKONFIRMASI",
        true,
      );
    }
    // S1: merge commit harus ke `main` dan benar-benar ada di ujung `main` mirror sesudah merge.
    const mergeSha = m.oid;
    if (m.base !== CABANG_BASE || typeof mergeSha !== "string" || !v.RE_SHA_GERBANG.test(mergeSha))
      return haltedPasca("MERGE_TAK_TERKONFIRMASI");
    const ujungBaru = await k.mirror.segarkanMain();
    if (!(await k.mirror.leluhur(mergeSha, ujungBaru))) return haltedPasca("MERGE_TIDAK_DI_MAIN");
    const parent = await k.mirror.parent(mergeSha);
    const main = fakta.ujungMain;
    const cek = cekPascaMerge({ mergeSha, parent, mainTerverifikasi: main, headLolos: head });
    if (!cek.lolos) return haltedPasca(cek.kode);
    // Jangan alarm `MERGED_DITOLAK_CAIRN` palsu karena lease lewat: item tetap `ci` dengan catatan merge,
    // langkah berikutnya menerimanya lewat W1 (cabang S2).
    if (!(await lease())) return kunciHilang;
    try {
      const t = {
        status: "merged",
        token: kunci.token,
        head_sha: head,
        merge_sha: mergeSha,
      } as const;
      await k.cairn.transisi(task, t, `merged:${task}:${head}`);
    } catch {
      // Mis. task `blocked` (approval dicabut di sela): tidak dipaksa (§6.2).
      return halted("MERGED_DITOLAK_CAIRN", true);
    }
    return { aksi: "merged", task, mergeSha };
  } catch {
    return haltedPasca("PASCA_MERGE_GAGAL");
  }
}

/**
 * Basis bergerak (§5.3, N3c): M = update-merge X + `main` di mirror bare, dicatat daemon, di-push
 * fast-forward, lalu transisi `ci` membawa `head_sha` M (**MC2b**: Cairn sebelum MC2b menolak `ci`→`ci`,
 * hasilnya `galat`; langkah berikutnya fail-closed). Konflik → halted (task kembali ke pekerja, M5a2).
 */
async function updateMerge(
  k: KonfigProses,
  task: string,
  x: string,
  main: string,
  token: string,
  halted: (kode: string) => Promise<HasilLangkah>,
  tunggu: (kode: string) => HasilLangkah | Promise<HasilLangkah>,
  jam: () => number,
): Promise<HasilLangkah> {
  let r: Awaited<ReturnType<MirrorAntrean["updateMerge"]>>;
  try {
    r = await k.mirror.updateMerge(task, x, main);
  } catch {
    return tunggu("UPDATE_MERGE_GAGAL");
  }
  if (r.hasil === "konflik") return halted("UPDATE_MERGE_KONFLIK");
  if (r.hasil !== "bersih") return tunggu("BASIS_TIDAK_KONSISTEN");
  const sha = r.sha;
  try {
    await coba(() =>
      k.catatan.catat(task, { sha, dariHead: x, main, bersih: true, dibuatMs: jam() }),
    );
  } catch {
    // M belum tercatat: kembalikan ref karantina M → X (CAS) agar langkah berikutnya bersih.
    await coba(() => k.mirror.kembalikanUpdateMerge(task, sha, x)).catch(() => {});
    return { aksi: "galat", task, kode: "CATATAN_GAGAL" };
  }
  try {
    await k.github.push(task);
  } catch {
    return tunggu("PUSH_GAGAL");
  }
  try {
    await k.cairn.transisi(task, { status: "ci", token, head_sha: sha });
  } catch {
    return { aksi: "galat", task, kode: "HEAD_DITOLAK_CAIRN" };
  }
  return { aksi: "update_merge", task, sha };
}
