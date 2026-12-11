import { isAbsolute, join } from "node:path";
import { GalatCairn } from "../antrean/cairn.js";
import { RE_UUID } from "../argumen.js";
import type { KonfigGit } from "../git/jalankan.js";
import { bundleBasis } from "../git/mirror.js";
import type { KlienApproval } from "../kartu/cairn.js";
import { bersihkanConfigMcpGiliran } from "../penjadwal/bersih.js";
import { bangunBriefPerencana } from "../perencana/brief.js";
import { jalankanPerencanaan, type OpsiPerencanaan } from "../perencana/rencana.js";
import { KODE_RENCANA } from "../perencana/skema.js";
import { GalatIdTercatat, type HasilTerapkan, terapkanRencana } from "../perencana/terapkan.js";
import type { StatusDaemon } from "./status.js";

export const NAMA_BUNDLE_RENCANA = "basis.bundle";
const RE_P = /^P-[1-9][0-9]{0,8}$/;

/**
 * Review #86 W1: kode sesi perencana yang PERMANEN = berasal dari keluaran agent (rencana tak sah, keluaran
 * bentuk salah, stream terpotong, clone diubah sesi). Kode lain (spawn/systemctl/unit/penulis tersisa,
 * keluar non-nol karena API/rate limit, batas waktu, clone bukan basis, lemparan peluncur) = infrastruktur:
 * sementara, sampai `MAKS_SESI_PERENCANA_GAGAL` sesi gagal per epoch.
 */
const KODE_SESI_PERMANEN: ReadonlySet<string> = new Set([
  ...KODE_RENCANA,
  "KELUARAN_BENTUK_SALAH",
  "STREAM_TERPOTONG",
  "KLON_BERUBAH",
]);
/** Sesi perencana tak `SELESAI` (termasuk yang tak pernah ditandai selesai: daemon crash) per epoch. */
export const MAKS_SESI_PERENCANA_GAGAL = 3;
/**
 * Catatan review #86: spawn ditolak karena slot `plan` masih dipakai unit lain (mis. sisa daemon crash) atau
 * daftar unit tak terbaca: TIDAK dihitung ke batas sesi gagal (agent tak pernah jalan). Tanpa ini, 3 tick
 * beruntun `SLOT_AKTIF` = permintaan gagal permanen.
 */
export const KODE_SLOT_SIBUK: ReadonlySet<string> = new Set([
  "SPAWN_GAGAL:SLOT_AKTIF",
  "SPAWN_GAGAL:UNIT_TAK_TERBACA",
]);
/**
 * Kode giliran yang BUKAN kegagalan task/permintaan itu: slot sibuk saat spawn, dan rate limit langganan
 * (`BATAS_LAJU`, riset ToS M5b: siklus menunda kerja baru sampai `resetsAt`). Tak menghabiskan coba pekerja/
 * reviewer maupun batas sesi gagal perencana.
 */
export const KODE_TANPA_COBA: ReadonlySet<string> = new Set([
  ...KODE_SLOT_SIBUK,
  "BATAS_LAJU",
  // S4: jeda pemilik di antara penjadwalan dan spawn, dan henti paksa slot oleh pemilik.
  "DIJEDA",
  "DIBATALKAN",
]);
/** Cairn 4xx yang tetap sementara (auth/konfigurasi, timeout, laju); 4xx lain = permanen (#86 S1). */
const CAIRN_4XX_SEMENTARA: ReadonlySet<number> = new Set([401, 403, 408, 429]);

const kodeGalat = (e: unknown, cadangan: string) =>
  typeof (e as { kode?: unknown })?.kode === "string" ? (e as { kode: string }).kode : cadangan;

export type StatusPerencanaan = Pick<
  StatusDaemon,
  | "permintaan"
  | "mulaiSesi"
  | "selesaiSesi"
  | "tandaiPermintaan"
  | "simpanRencana"
  | "rencana"
  | "idEpoch"
  | "catatIdEpoch"
  | "sesiTask"
>;

export interface OpsiLangkahPerencanaan {
  /** `P-n` (`StatusDaemon.buatPermintaan`, sumber: PWA §6.3). */
  permintaan: string;
  /** UUID BARU per panggilan (kunci utama tabel `sesi`): id yang pernah dipakai → `mulaiSesi` gagal. */
  sesiId: string;
  status: StatusPerencanaan;
  git: KonfigGit;
  mirror: string;
  /** Direktori daemon tempat `basis.bundle` ditulis (`masuk/` sesi plan). */
  masuk: string;
  /** Cairn token `system` (R3): task + kartu spec/kontrak. */
  cairn: KlienApproval;
  digest?: string;
  aturanRepo?: string;
  /** Opsi `jalankanPerencanaan` (peluncur sandbox `plan` terdaftar, model, dirLog, cwd netral, clone, …). */
  giliran: Omit<
    OpsiPerencanaan,
    "project" | "repo" | "basis" | "brief" | "git" | "sesiId" | "task"
  >;
  /** Jalur lokal: clone baca-saja pada basis dari bundle (sandbox: helper root, Z15). */
  siapkanClone?: (bundle: string, basis: string) => Promise<void>;
  /**
   * Dipanggil sesudah giliran (`finally`), HANYA bila giliran dimulai. Kontrak (review #86 S2): kapabilitas
   * sesi (jembatan MCP) diterbitkan DI DALAM giliran (peluncur, sesudah `mulaiSesi`), tak pernah sebelum
   * langkah ini; return awal (bundle/clone gagal, brief tak sah, `mulaiSesi` gagal) tak menerbitkan apa pun,
   * jadi tak ada yang perlu dicabut.
   */
  setelahSesi?: () => void;
}

export type HasilLangkahPerencanaan =
  | { aksi: "diterapkan"; permintaan: string; hasil: HasilTerapkan }
  /** Permanen (rencana tak sah, kartu tak muat, anak disisipkan): permintaan `gagal`, lapor pemilik (H4). */
  | { aksi: "ditolak"; permintaan: string; kode: string }
  /** Sementara (Cairn/git/status tak terjangkau): dicoba lagi siklus berikutnya, ID per epoch dilanjutkan. */
  | { aksi: "gagal"; permintaan: string; kode: string };

/**
 * Satu langkah perencanaan (H4, §3) untuk permintaan `baru`: rencana tersimpan epoch berjalan dipakai
 * (#70 C2); bila belum ada, satu sesi perencana (bundle basis `main`, brief daemon, `mulaiSesi` dulu, giliran,
 * `finally` bersihkan config MCP + cabut kapabilitas) dan rencana SAH disimpan sebelum diterapkan. Lalu
 * `terapkanRencana` dengan epoch = `percobaan`, ID tercatat dipakai ulang dan ID baru dicatat per langkah.
 * Rencana tak sah dari keluaran agent, kartu tak muat, 409 `anak_beda` (task anak disisipkan di sela, #70 C1),
 * Cairn 4xx lain selain 401/403/408/429 (`CAIRN_<status>`), atau ID tercatat rusak = PERMANEN: permintaan
 * ditandai `gagal` dengan kode tetap dan TIDAK dicoba ulang (pemilik mengirim ulang). Galat infrastruktur sesi
 * perencana (#86 W1) sementara sampai `MAKS_SESI_PERENCANA_GAGAL` sesi tak `SELESAI` per epoch, lalu permanen
 * `PERENCANA_GAGAL_BERULANG:<kode terakhir>`. Task epoch lama dibiarkan (pemilik bisa menutupnya dengan
 * status akhir `dibatalkan` Cairn; task dibatalkan tak pernah dijadwalkan daemon); task epoch ini yang dibatalkan di
 * sela penerapan (409 `task_dibatalkan`) = permanen `RENCANA_TASK_DIBATALKAN`. Tak pernah melempar.
 */
export async function langkahPerencanaan(
  o: OpsiLangkahPerencanaan,
): Promise<HasilLangkahPerencanaan> {
  const id = o.permintaan;
  const gagal = (kode: string): HasilLangkahPerencanaan => ({
    aksi: "gagal",
    permintaan: id,
    kode,
  });
  // Catatan review #86: penolakan terikat epoch yang dinilai (epoch baru di sela → STATUS_KONFLIK, bukan
  // menandai permintaan epoch lain gagal).
  let epochDinilai: number | undefined;
  const tolak = (kode: string): HasilLangkahPerencanaan => {
    try {
      o.status.tandaiPermintaan(id, "gagal", kode, epochDinilai);
    } catch {
      return gagal("STATUS_GAGAL");
    }
    return { aksi: "ditolak", permintaan: id, kode };
  };
  if (!RE_P.test(id) || !RE_UUID.test(o.sesiId) || !isAbsolute(o.masuk))
    return gagal("ARGUMEN_TIDAK_VALID");
  let p: ReturnType<StatusPerencanaan["permintaan"]>;
  let tersimpan: ReturnType<StatusPerencanaan["rencana"]>;
  try {
    p = o.status.permintaan(id);
    if (p?.status !== "baru") return gagal("PERMINTAAN_BUKAN_BARU");
    tersimpan = o.status.rencana(id, p.epoch);
  } catch (e) {
    return gagal(kodeGalat(e, "STATUS_GAGAL"));
  }
  const { project, repo, epoch } = p;
  epochDinilai = epoch;
  let rencana: unknown;
  let bukti: unknown;
  if (tersimpan) ({ rencana, bukti } = tersimpan);
  else {
    // W1: sesi gagal (infrastruktur) epoch ini sudah mencapai batas → permanen dengan kode terakhirnya.
    let gagalSesi: { n: number; terakhir: string };
    try {
      gagalSesi = sesiGagal(o.status, id, epoch);
    } catch (e) {
      return gagal(kodeGalat(e, "STATUS_GAGAL"));
    }
    if (gagalSesi.n >= MAKS_SESI_PERENCANA_GAGAL)
      return tolak(`PERENCANA_GAGAL_BERULANG:${gagalSesi.terakhir}`);
    let basis: string;
    let brief: ReturnType<typeof bangunBriefPerencana>;
    try {
      const bundle = join(o.masuk, NAMA_BUNDLE_RENCANA);
      basis = await bundleBasis(o.git, o.mirror, bundle);
      await o.siapkanClone?.(bundle, basis);
    } catch (e) {
      return gagal(kodeGalat(e, "BASIS_GAGAL"));
    }
    try {
      brief = bangunBriefPerencana({
        project,
        repo,
        basis,
        permintaan: p.teks,
        digest: o.digest,
        aturanRepo: o.aturanRepo,
      });
    } catch (e) {
      return tolak(kodeGalat(e, "BRIEF_TIDAK_VALID")); // permintaan/proyek/repo tak sah: permanen
    }
    try {
      o.status.mulaiSesi({
        sesi: o.sesiId,
        task: id,
        jenis: "perencana",
        slot: "plan",
        putaran: epoch,
      });
    } catch (e) {
      return gagal(kodeGalat(e, "STATUS_GAGAL"));
    }
    let h: Awaited<ReturnType<typeof jalankanPerencanaan>> | undefined;
    let kodeLempar = "GILIRAN_GALAT";
    try {
      h = await jalankanPerencanaan({
        ...o.giliran,
        task: id, // berkas log/config MCP giliran bernama `P-n.<sesi>.<giliran>.*`
        project,
        repo,
        basis,
        brief,
        git: o.git,
        sesiId: o.sesiId,
      });
    } catch (e) {
      kodeLempar = kodeGalat(e, "GILIRAN_GALAT");
    } finally {
      try {
        bersihkanConfigMcpGiliran(o.giliran.dirLog, id, o.sesiId);
      } catch {}
      try {
        o.setelahSesi?.();
      } catch {}
    }
    const kodeSesi = h === undefined ? kodeLempar : h.sah ? "SELESAI" : h.kode;
    try {
      o.status.selesaiSesi(o.sesiId, kodeSesi);
    } catch {}
    if (!h?.sah) {
      // H4: rencana tak sah dari keluaran agent dilaporkan, tidak diulang. W1: galat infrastruktur
      // (termasuk lemparan) sementara sampai batas sesi gagal per epoch, lalu permanen.
      if (h !== undefined && KODE_SESI_PERMANEN.has(kodeSesi)) return tolak(kodeSesi);
      // Slot sibuk (unit lama masih hidup / daftar unit tak terbaca): bukan kegagalan permintaan ini.
      if (KODE_TANPA_COBA.has(kodeSesi)) return gagal(kodeSesi);
      if (gagalSesi.n + 1 >= MAKS_SESI_PERENCANA_GAGAL)
        return tolak(`PERENCANA_GAGAL_BERULANG:${kodeSesi}`);
      return gagal(kodeSesi);
    }
    ({ rencana, bukti } = h);
    try {
      o.status.simpanRencana(id, epoch, rencana, bukti);
    } catch (e) {
      return gagal(kodeGalat(e, "STATUS_GAGAL"));
    }
  }
  let r: Awaited<ReturnType<typeof terapkanRencana>>;
  try {
    r = await terapkanRencana({
      cairn: o.cairn,
      project,
      repo,
      rencana: rencana as never,
      bukti: bukti as never,
      percobaan: epoch,
      idAda: o.status.idEpoch(id, epoch),
      catatId: (bagian, idCairn) => o.status.catatIdEpoch(id, epoch, bagian, idCairn),
    });
  } catch (e) {
    // #70 C1: anak disisipkan pemegang token `agent` di sela → snapshot tak pernah cocok: permanen.
    if (e instanceof GalatCairn && e.status === 409 && e.aturan === "anak_beda")
      return tolak("KONTRAK_ANAK_BEDA");
    // Task epoch ini (induk) dibatalkan pemilik di sela penerapan: permanen dengan kode yang jelas, tak
    // diulang (Cairn menolak anak/kartu untuk task dibatalkan; mengulang tak mengubahnya).
    if (e instanceof GalatCairn && e.status === 409 && e.aturan === "task_dibatalkan")
      return tolak("RENCANA_TASK_DIBATALKAN");
    // #86 S1: 4xx lain (400/404/409/422, …) tak akan berubah dengan mengulang: permanen dan dilaporkan.
    if (
      e instanceof GalatCairn &&
      e.status >= 400 &&
      e.status < 500 &&
      !CAIRN_4XX_SEMENTARA.has(e.status)
    )
      return tolak(`CAIRN_${e.status}`);
    // #86 S3: ID tercatat rusak = status daemon rusak, bukan jaringan: permanen.
    if (e instanceof GalatIdTercatat) return tolak(e.kode);
    return gagal(kodeGalat(e, "CAIRN_GAGAL"));
  }
  if (!r.ok) return tolak(r.kode);
  try {
    o.status.tandaiPermintaan(id, "diterapkan", null, epoch); // catatan #86: terikat epoch ini
  } catch {
    return gagal("STATUS_GAGAL");
  }
  return { aksi: "diterapkan", permintaan: id, hasil: r.hasil };
}

/** Sesi perencana epoch ini yang tak `SELESAI` (gagal, atau tak pernah ditandai selesai) + kode terakhir. */
function sesiGagal(
  status: StatusPerencanaan,
  id: string,
  epoch: number,
): { n: number; terakhir: string } {
  const g = status
    .sesiTask(id)
    .filter(
      (x) =>
        x.jenis === "perencana" &&
        x.putaran === epoch &&
        x.hasil !== "SELESAI" &&
        !KODE_TANPA_COBA.has(x.hasil ?? ""),
    );
  return { n: g.length, terakhir: g.at(-1)?.hasil ?? "SESI_TAK_SELESAI" };
}
