import { CABANG_BASE } from "../git/cabang.js";
import { bidangPR, coba } from "./bantu.js";
import type { ItemAntrean, KunciAntrean } from "./cairn.js";
import { cekPascaMerge } from "./merge.js";
import type { KonfigProses } from "./proses.js";
import * as v from "./validasi.js";

export interface KonfigRekonsiliasi
  extends Pick<
    KonfigProses,
    | "repo"
    | "holder"
    | "ttlKunciDetik"
    | "cairn"
    | "github"
    | "mirror"
    | "alarm"
    | "harapan"
    | "catatan"
  > {
  /** Login GitHub token daemon (K5): satu-satunya `mergedBy` yang diterima. */
  akunDaemon: string;
}

export type HasilRekonsiliasi =
  | { task: string; aksi: "biarkan" | "kunci_sibuk" | "galat"; kode?: string }
  | { task: string; aksi: "merged"; mergeSha: string }
  | { task: string; aksi: "halted"; kode: string };

/** Status antrean yang direkonsiliasi: `ci` (W1) dan item yang belum pernah lewat merge daemon (X5). */
const STATUS_REKONSILIASI: ReadonlySet<ItemAntrean["status"]> = new Set(["ci", "ready", "waiting"]);

/**
 * Rekonsiliasi crash §6.2 (W1), dipanggil saat daemon start, TANPA merge ulang. Untuk tiap item `ci`
 * repo ini (di bawah kunci repo): PR masih `OPEN` → dibiarkan (alur biasa). PR `MERGED` → `merged`
 * (Idempotency-Key `merged:<task>:<head>`) HANYA bila ada catatan merge daemon, base `main`, `mergedBy`
 * = akun daemon, merge commit di `main`, `^1/^2` = main terverifikasi/head yang dicatat, dan tree merge
 * commit = `merge-tree --write-tree ^1 ^2`. Selain itu, PR ditutup, atau Cairn menolak → halted + alarm.
 * X5 (M5a3): item `ready`/`waiting` (daemon hanya merge dari `ci`) yang PR-nya sudah `MERGED` = merge di
 * luar antrean → halted `MERGED_TANPA_ANTREAN` + alarm pasca-merge; PR lain/tak diketahui → dibiarkan.
 * Lease habis sebelum transisi (`KUNCI_HILANG`) → `galat` tanpa halted/alarm (diulang). Item dibaca ulang
 * di bawah kunci (review #98 W1): status yang berubah sejak daftar awal dinilai menurut status terkini.
 * Idempoten: item yang sudah `merged`/`halted` tidak lagi diperiksa. Melempar hanya bila daftar awal gagal.
 */
export async function rekonsiliasiAntrean(k: KonfigRekonsiliasi): Promise<HasilRekonsiliasi[]> {
  const items = (await k.cairn.daftar()).filter(
    (i) => i.repo === k.repo && STATUS_REKONSILIASI.has(i.status),
  );
  const hasil: HasilRekonsiliasi[] = [];
  for (const item of items) {
    const kunci = await coba(() => k.cairn.ambilKunci(k.repo, k.holder, ttlKunci(k))).catch(
      () => undefined,
    );
    if (kunci === undefined) hasil.push({ task: item.task, aksi: "galat", kode: "KUNCI_GAGAL" });
    else if (kunci === null) hasil.push({ task: item.task, aksi: "kunci_sibuk" });
    else {
      try {
        // Review #98 W1: daftar awal dibaca SEBELUM kunci; siklus bisa sudah mengubah item (ready → ci →
        // merge, halted, merged). Baca ulang DI BAWAH kunci (seperti C4 `langkahAntrean`) dan nilai status
        // terkini: `ci` → jalur W1, sudah tak direkonsiliasi → dibiarkan, tanpa alarm basi.
        const kini = await coba(() => k.cairn.daftar()).then(
          (d) => d.find((i) => i.repo === k.repo && i.task === item.task) ?? null,
          () => undefined,
        );
        if (kini === undefined)
          hasil.push({ task: item.task, aksi: "galat", kode: "DAFTAR_GAGAL" });
        else if (kini === null || !STATUS_REKONSILIASI.has(kini.status))
          hasil.push({ task: item.task, aksi: "biarkan" });
        else hasil.push(await satu(k, kini, kunci));
      } finally {
        await coba(() => k.cairn.lepasKunci(kunci)).catch(() => {});
      }
    }
  }
  return hasil;
}

const ttlKunci = (k: Pick<KonfigProses, "ttlKunciDetik">) => k.ttlKunciDetik ?? 900;

/** Bagian `KonfigProses` yang dibutuhkan pemeriksaan W1 (dipakai rekonsiliasi dan cabang S2 proses). */
type KonfigW1 = Pick<KonfigProses, "github" | "mirror" | "catatan" | "cairn"> & {
  akunDaemon?: string;
};

/**
 * W1 (§6.2): PR sudah MERGED di GitHub, kunci repo dipegang pemanggil. `merged` (Idempotency-Key
 * `merged:<task>:<head>`) HANYA bila ada catatan merge daemon untuk PR ini, head catatan = `headHarap`
 * (head yang dievaluasi pemanggil, bila ada; beda → `MERGED_HEAD_BEDA`), `mergedBy` = akun daemon,
 * base `main`, merge commit di `main`, `^1/^2` = main/head tercatat, dan tree = `merge-tree ^1 ^2`.
 * Selain itu `{ ok: false, kode }` → pemanggil halted (pasca-merge). Fakta gagal diambil → melempar.
 * Lease diperpanjang tepat sebelum transisi (M5a3): gagal → `{ ok: false, kode: "KUNCI_HILANG",
 * sementara: true }` → pemanggil TIDAK halted (Cairn menolak token yang lewat; diulang di bawah kunci baru).
 *
 * @internal Hanya untuk `rekonsiliasiAntrean` dan cabang S2 `langkahAntrean` (kunci repo dipegang);
 * bukan API umum: memanggilnya tanpa kunci atau tanpa pemeriksaan state PR melanggar §6.2.
 */
export async function terimaMergedW1(
  k: KonfigW1,
  task: string,
  pr: number,
  m: NonNullable<ReturnType<typeof bidangPR>>,
  kunci: KunciAntrean,
  ttl: number,
  headHarap?: string,
): Promise<{ ok: true; mergeSha: string } | { ok: false; kode: string; sementara?: true }> {
  const tolak = (kode: string) => ({ ok: false, kode }) as const;
  const c = await coba(() => k.catatan.merge(task));
  // Merged di GitHub: hanya diterima bila daemon sendiri yang merge dari keadaan yang ia catat.
  if (!c || c.pr !== pr || !v.RE_SHA_GERBANG.test(c.main) || !v.RE_SHA_GERBANG.test(c.head))
    return tolak("MERGED_TANPA_ANTREAN");
  // Catatan merge untuk head lain (mis. X padahal yang dievaluasi kini M, atau sebaliknya): bukan merge
  // yang lolos gerbang untuk head ini.
  if (headHarap !== undefined && c.head !== headHarap) return tolak("MERGED_HEAD_BEDA");
  if (typeof k.akunDaemon !== "string" || k.akunDaemon === "" || m.mergedBy !== k.akunDaemon)
    return tolak("MERGED_OLEH_AKUN_LAIN");
  const mergeSha = m.oid;
  if (m.base !== CABANG_BASE || typeof mergeSha !== "string" || !v.RE_SHA_GERBANG.test(mergeSha))
    return tolak("MERGE_TAK_TERKONFIRMASI");
  if (!(await k.mirror.leluhur(mergeSha, await k.mirror.segarkanMain())))
    return tolak("MERGE_TIDAK_DI_MAIN");
  const parent = await k.mirror.parent(mergeSha);
  const cek = cekPascaMerge({ mergeSha, parent, mainTerverifikasi: c.main, headLolos: c.head });
  if (!cek.lolos) return tolak(cek.kode);
  const [tree, harap] = await Promise.all([
    k.mirror.tree(mergeSha),
    k.mirror.mergeTree(c.main, c.head),
  ]);
  // Konflik (`null`) juga tak pernah sama dengan tree commit.
  if (tree !== harap) return tolak("MERGE_TREE_BEDA");
  try {
    await k.cairn.perpanjangKunci(kunci, ttl);
  } catch {
    return { ok: false, kode: "KUNCI_HILANG", sementara: true };
  }
  try {
    const t = {
      status: "merged",
      token: kunci.token,
      head_sha: c.head,
      merge_sha: mergeSha,
    } as const;
    await k.cairn.transisi(task, t, `merged:${task}:${c.head}`);
  } catch {
    // Mis. task `blocked` (approval dicabut di sela): tidak dipaksa (§6.2).
    return tolak("MERGED_DITOLAK_CAIRN");
  }
  return { ok: true, mergeSha };
}

/** Head yang akan dievaluasi `langkahAntrean` menurut catatan daemon; tanpa harapan → `undefined`. */
async function headDariCatatan(k: KonfigRekonsiliasi, task: string): Promise<string | undefined> {
  const h = await coba(() => k.harapan.harapan(task));
  if (!h || !v.RE_SHA_GERBANG.test(h.sha)) return undefined;
  const um = await coba(() => k.catatan.terakhir(task));
  return um?.dariHead === h.sha && v.RE_SHA_GERBANG.test(um.sha) ? um.sha : h.sha;
}

async function satu(
  k: KonfigRekonsiliasi,
  item: ItemAntrean,
  kunci: KunciAntrean,
): Promise<HasilRekonsiliasi> {
  const { task } = item;
  // `pascaMerge` = PR sudah ATAU mungkin sudah merged; `false` hanya bila GitHub menyatakan belum (CLOSED).
  const halted = async (kode: string, pascaMerge: boolean): Promise<HasilRekonsiliasi> => {
    // Review #98 C3: pemeriksaan W1 (mirror/GitHub) bisa melewati lease; token lewat → transisi halted
    // ditolak padahal alarm terkirim. Perpanjang dulu; gagal → `galat` (diulang di bawah kunci baru).
    try {
      await coba(() => k.cairn.perpanjangKunci(kunci, ttlKunci(k)));
    } catch {
      return { task, aksi: "galat", kode: "KUNCI_HILANG" };
    }
    await coba(() => k.alarm.kirim({ repo: k.repo, task, kode, pascaMerge })).catch(() => {});
    const t = { status: "halted", token: kunci.token, alasan: kode } as const;
    await coba(() => k.cairn.transisi(task, t)).catch(() => {});
    return { task, aksi: "halted", kode };
  };
  try {
    // Nomor PR: Cairn (MC2), lalu harapan daemon. Galat harapan tak berarti bila `item.pr` sudah ada.
    const h = item.pr === undefined ? await coba(() => k.harapan.harapan(task)) : null;
    const pr = item.pr ?? h?.pr;
    if (item.status !== "ci") return await luarAntrean(k, item, pr, halted);
    // PR tak diketahui / state tak dikenal: PR MUNGKIN sudah merged (crash sesudah merge, merge manual),
    // jadi alarm memakai `pascaMerge: true` (pemilik memeriksa GitHub), bukan klaim "belum merge".
    if (!Number.isSafeInteger(pr) || (pr as number) < 1)
      return halted("REKONSILIASI_TANPA_PR", true);
    const m = bidangPR(await k.github.metadataPR(pr as number));
    if (m?.state === "OPEN") return { task, aksi: "biarkan" };
    if (m?.state === "CLOSED") return halted("PR_DITUTUP", false);
    if (m?.state !== "MERGED") return halted("PR_TAK_DIKENAL", true);
    // #76 C1: tanpa `head_sha` Cairn (sebelum MC-D, `mc2: false`) head diharapkan dihitung dari catatan
    // daemon yang sama dengan `langkahAntrean`: X dari harapan, atau M bila update-merge terakhir dari X.
    const headHarap = item.head_sha ?? (await headDariCatatan(k, task));
    const r = await terimaMergedW1(k, task, pr as number, m, kunci, ttlKunci(k), headHarap);
    if (r.ok) return { task, aksi: "merged", mergeSha: r.mergeSha };
    return r.sementara ? { task, aksi: "galat", kode: r.kode } : halted(r.kode, true);
  } catch {
    // Fakta tak lengkap (GitHub/mirror/catatan gagal): tak mengubah apa pun; coba lagi nanti.
    return { task, aksi: "galat", kode: "FAKTA_GAGAL" };
  }
}

/**
 * X5: item `ready`/`waiting` belum pernah lewat merge daemon (merge hanya dari `ci`), jadi PR-nya yang
 * `MERGED` = merge di luar antrean → halted + alarm pasca-merge. PR belum ada/tak diketahui, `OPEN`, atau
 * `CLOSED` → dibiarkan (alur biasa menilainya; `ready` tanpa harapan → `HARAPAN_TIDAK_ADA`).
 */
async function luarAntrean(
  k: KonfigRekonsiliasi,
  item: ItemAntrean,
  pr: number | undefined,
  halted: (kode: string, pascaMerge: boolean) => Promise<HasilRekonsiliasi>,
): Promise<HasilRekonsiliasi> {
  if (!Number.isSafeInteger(pr) || (pr as number) < 1) return { task: item.task, aksi: "biarkan" };
  const m = bidangPR(await k.github.metadataPR(pr as number));
  return m?.state === "MERGED"
    ? halted("MERGED_TANPA_ANTREAN", true)
    : { task: item.task, aksi: "biarkan" };
}
