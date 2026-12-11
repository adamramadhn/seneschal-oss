import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { bangunArgumen, type Effort } from "./argumen.js";
import { bukaBerkasBaru, tutupBerkas } from "./berkas.js";
import { GalatRunner, type KodeGalat } from "./galat.js";
import { bangunEnv, type Peluncur, PeluncurLokal, validasiBatas } from "./peluncur.js";
import { tulisConfigMcp } from "./pembatas.js";
import { type BatasStream, bacaStream, type RingkasanStream } from "./stream.js";

export const RE_TASK = /^T-[1-9][0-9]*$/;
/** Pemilik giliran: task `T-n`, atau permintaan perencanaan `P-n` (M5a2, sesi perencana). */
export const RE_TASK_SESI = /^[TP]-[1-9][0-9]*$/;
const RE_ID_GILIRAN = /^[A-Za-z0-9-]{1,64}$/;

export interface OpsiGiliran {
  task: string;
  /** Isi prompt; dikirim lewat stdin. */
  brief: string;
  /** cwd proses `claude`: direktori netral milik daemon (bukan clone, bukan di dalamnya). */
  cwdNetral: string;
  /** Clone kerja; hanya lewat `--add-dir`. */
  clone: string;
  /** Z18: `clone` = jalur sesi di namespace kotak (peluncur systemd), diperiksa bentuknya saja. */
  cloneSesi?: boolean;
  /** Config MCP milik daemon. Tanpa ini runner menulis config kosong di `dirLog` (milik daemon). */
  mcpConfig?: string;
  /** Skema keluaran (`--json-schema`) untuk perencana/reviewer. */
  skemaJson?: Readonly<Record<string, unknown>>;
  dirLog: string;
  model: string;
  effort: Effort;
  alatDiizinkan: readonly string[];
  /** UUID dibuat pemanggil/daemon. */
  sesiId: string;
  /** false → `--session-id` (giliran pertama); true → `--resume`. */
  lanjut: boolean;
  batasWaktuDetik: number;
  tenggangMs?: number;
  /** Bawaan: `SENESCHAL_CLAUDE_BIN` di `envSumber`, lalu `claude`. */
  biner?: string;
  claudeConfigDir?: string;
  idGiliran?: string;
  envSumber?: Readonly<Record<string, string | undefined>>;
  peluncur?: Peluncur;
  /** Abort → hentikan giliran (kode `DIBATALKAN`). */
  sinyal?: AbortSignal;
  /** Abort → SIGKILL grup seketika (sinyal kedua pengguna). */
  sinyalPaksa?: AbortSignal;
  batasStream?: Partial<BatasStream>;
  /** Log satu kejadian ringkas; tanpa isi prompt/stream. */
  catat?: (kejadian: Record<string, unknown>) => void;
  /**
   * Dipanggil sekali bila giliran berakhir `BATAS_LAJU` (rate limit langganan, `rate_limit_event`
   * ditolak): pemanggil (siklus daemon) menunda kerja baru sampai `resetsAtMs`. Galat callback ditelan.
   */
  padaBatasLaju?: (i: { task: string; sesi: string; resetsAtMs?: number; jenis?: string }) => void;
  /**
   * S4: diperiksa TEPAT sebelum spawn (mis. `KendaliJeda.bolehMulaiSesi`). `false`/melempar → giliran tak
   * dimulai (`DIJEDA`): jeda pemilik di antara penjadwalan dan start memotong sesi yang belum menyalakan unit.
   */
  bolehMulai?: () => boolean;
}

export interface HasilGiliran {
  task: string;
  sessionId: string;
  status: "selesai" | "gagal";
  kode?: KodeGalat;
  stream?: RingkasanStream;
  berkasStream: string;
  berkasStderr: string;
  durasiMs: number;
}

/** Satu giliran `claude -p` sampai selesai; stream dibaca dari berkas, bukan dari pipa proses. */
export async function kerjakanGiliran(o: OpsiGiliran): Promise<HasilGiliran> {
  if (!RE_TASK_SESI.test(o.task))
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "id task tidak valid");
  const tenggangMs = o.tenggangMs ?? 5000;
  validasiBatas(o.batasWaktuDetik * 1000, tenggangMs);
  const idGiliran = o.idGiliran ?? `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  if (!RE_ID_GILIRAN.test(idGiliran))
    throw new GalatRunner("ARGUMEN_TIDAK_VALID", "id giliran tidak valid");
  const sumber = o.envSumber ?? process.env;
  const catat = o.catat ?? (() => {});
  const dasar = `${o.task}.${o.sesiId}.${idGiliran}`;
  const bangun = (mcpConfig: string) =>
    bangunArgumen({
      model: o.model,
      effort: o.effort,
      alatDiizinkan: o.alatDiizinkan,
      sesi: { jenis: o.lanjut ? "lanjut" : "baru", id: o.sesiId },
      pembatas: {
        cwdNetral: o.cwdNetral,
        clone: o.clone,
        mcpConfig,
        ...(o.cloneSesi === true && { cloneSesi: true }),
      },
      skemaJson: o.skemaJson,
    });
  let mcpConfig = o.mcpConfig;
  const buatan = mcpConfig === undefined;
  if (mcpConfig === undefined) {
    try {
      mcpConfig = tulisConfigMcp(o.dirLog, `${dasar}.mcp.json`);
    } catch {
      throw new GalatRunner("DIR_LOG_TIDAK_VALID", "config MCP tidak bisa dibuat di direktori log");
    }
  }
  let argumen: string[];
  try {
    argumen = bangun(mcpConfig);
  } catch (e) {
    if (buatan) rmSync(mcpConfig, { force: true }); // tak meninggalkan sisa bila argumen ditolak
    throw e;
  }
  const hapusBuatan = () => buatan && rmSync(mcpConfig, { force: true });
  let stdout: ReturnType<typeof bukaBerkasBaru>;
  let stderr: ReturnType<typeof bukaBerkasBaru>;
  try {
    stdout = bukaBerkasBaru(o.dirLog, `${dasar}.stream.jsonl`);
    try {
      stderr = bukaBerkasBaru(o.dirLog, `${dasar}.stderr.log`);
    } catch (e) {
      tutupBerkas(stdout);
      throw e;
    }
  } catch (e) {
    hapusBuatan();
    throw e;
  }
  const t0 = Date.now();
  catat({
    kejadian: "giliran_mulai",
    task: o.task,
    sesi: o.sesiId,
    jenis: o.lanjut ? "lanjut" : "baru",
    model: o.model,
    effort: o.effort,
  });
  let proses: Awaited<ReturnType<Peluncur["jalankan"]>>;
  // S4: jeda/henti paksa sebelum spawn → tak ada proses/unit sama sekali.
  let dijeda = false;
  if (o.bolehMulai !== undefined) {
    try {
      dijeda = o.bolehMulai() !== true;
    } catch {
      dijeda = true;
    }
  }
  try {
    proses =
      dijeda || o.sinyal?.aborted || o.sinyalPaksa?.aborted
        ? { jenis: "dibatalkan" }
        : await (o.peluncur ?? new PeluncurLokal()).jalankan({
            biner: o.biner ?? sumber.SENESCHAL_CLAUDE_BIN ?? "claude",
            argumen,
            cwd: o.cwdNetral,
            env: bangunEnv(sumber, o.claudeConfigDir),
            stdin: o.brief,
            stdout,
            stderr,
            batasWaktuMs: o.batasWaktuDetik * 1000,
            tenggangMs,
            sinyal: o.sinyal,
            sinyalPaksa: o.sinyalPaksa,
          });
  } finally {
    tutupBerkas(stdout, stderr);
  }
  if (proses.jenis === "batas_waktu") {
    catat({
      kejadian: "batas_waktu",
      task: o.task,
      sesi: o.sesiId,
      batas_detik: o.batasWaktuDetik,
    });
  }
  let stream: RingkasanStream | undefined;
  let kodeStream: KodeGalat | undefined;
  try {
    stream = await bacaStream(stdout.path, {
      sesiDiminta: o.sesiId,
      selesai: true,
      sampaiOffset: proses.jenis === "spawn_gagal" ? undefined : proses.ukuranStreamSaatKeluar,
      batas: o.batasStream,
    });
  } catch (e) {
    if (!(e instanceof GalatRunner)) throw e;
    kodeStream = e.kode;
  }
  const hasil: HasilGiliran = {
    task: o.task,
    sessionId: o.sesiId,
    status: "gagal",
    stream,
    berkasStream: stdout.path,
    berkasStderr: stderr.path,
    durasiMs: Date.now() - t0,
  };
  const kode = dijeda
    ? "DIJEDA"
    : tentukanKode(proses, stream, kodeStream, o.sesiId, o.skemaJson !== undefined);
  if (kode) hasil.kode = kode;
  else hasil.status = "selesai";
  if (kode === "BATAS_LAJU") {
    const bl = stream?.batasLaju;
    try {
      o.padaBatasLaju?.({
        task: o.task,
        sesi: o.sesiId,
        ...(bl?.resetsAtMs !== undefined && { resetsAtMs: bl.resetsAtMs }),
        ...(bl?.jenis !== undefined && { jenis: bl.jenis }),
      });
    } catch {}
  }
  catat({
    kejadian: "giliran_selesai",
    task: o.task,
    sesi: o.sesiId,
    status: hasil.status,
    kode,
    durasi_ms: hasil.durasiMs,
  });
  return hasil;
}

/** Result bersih: satu result `success` tanpa `is_error`, berisi (teks atau terstruktur; terstruktur wajib
 * bila giliran ber-skema dan tak ditolak ukurannya). */
const hasilBersih = (s: RingkasanStream, perluTerstruktur: boolean): boolean => {
  const h = s.hasil;
  if (h?.subtype !== "success" || h.isError) return false;
  if (perluTerstruktur) return h.terstruktur !== undefined && !h.terstrukturDitolak;
  return (h.hasil ?? "").trim() !== "" || h.terstruktur !== undefined;
};

/** `selesai` hanya bila proses keluar 0 DAN stream membuktikan sesi yang diminta + result sukses. */
function tentukanKode(
  p: Awaited<ReturnType<Peluncur["jalankan"]>>,
  s: RingkasanStream | undefined,
  kodeStream: KodeGalat | undefined,
  sesiId: string,
  perluTerstruktur: boolean,
): KodeGalat | undefined {
  // Catatan review #86: alasan peluncur diteruskan bila berbentuk kode (slot sibuk ≠ systemctl rusak).
  if (p.jenis === "spawn_gagal")
    return /^[A-Z0-9_]{1,40}$/.test(p.alasan ?? "") ? `SPAWN_GAGAL:${p.alasan}` : "SPAWN_GAGAL";
  if (p.jenis === "batas_waktu") return "BATAS_WAKTU";
  if (p.jenis === "dibatalkan") return "DIBATALKAN";
  // Riset ToS M5b (review #108 W1): rate limit langganan → BATAS_LAJU, bukan kegagalan task. Penulis
  // tersisa didahulukan (stream bisa dipalsukan proses lain: event limit palsu tak menutupi itu).
  if (p.kode !== 0)
    return s?.batasLaju?.ditolak && !p.penulisTersisa ? "BATAS_LAJU" : "KELUAR_NON_NOL";
  if (p.penulisTersisa) return "PENULIS_TERSISA";
  if (kodeStream || !s) return kodeStream ?? "TANPA_HASIL";
  return kodeDariStream(s, sesiId, perluTerstruktur);
}

/**
 * Bagian stream dari `tentukanKode` (proses sudah keluar 0 tanpa penulis tersisa): `undefined` hanya bila
 * stream membuktikan sesi `sesiId` + satu result `success` tanpa `is_error`, utuh (tak terpotong). Dipakai
 * ulang pemulihan (`jejakDariStream`) agar keputusan `--resume` sama persis dengan runner.
 */
export function kodeDariStream(
  s: RingkasanStream,
  sesiId: string,
  /** Giliran ber-`--json-schema` (reviewer/perencana): result bersih wajib berisi keluaran terstruktur. */
  perluTerstruktur = false,
): KodeGalat | undefined {
  if (s.jumlahHasil > 1) return "HASIL_GANDA";
  // Sebagian stream tak terbaca: result kedua (atau yang asli) bisa ada sesudah titik potong (M5a3).
  if (s.terpotong) return "STREAM_TERPOTONG";
  if (s.sesiTidakCocok) return "SESI_TIDAK_COCOK";
  // Review #108 W1/S3 (aturan SAMA untuk runner dan pemulihan `jejakDariStream`): `rate_limit_event`
  // ditolak → BATAS_LAJU KECUALI result benar-benar bersih (success, bukan is_error, berisi, terstruktur bila
  // skema). Teks "usage limit reached" + success, is_error + exit 0, hasil kosong: semuanya limit, bukan
  // KELUARAN_TIDAK_ADA/RENCANA_TIDAK_ADA permanen atau HASIL_GAGAL yang menghabiskan coba.
  if (s.batasLaju?.ditolak && !hasilBersih(s, perluTerstruktur)) return "BATAS_LAJU";
  if (!s.hasil) return s.barisTerlaluPanjang > 0 ? "BARIS_TERLALU_PANJANG" : "TANPA_HASIL";
  if (s.sessionId !== sesiId) return "SESI_TIDAK_COCOK";
  return s.hasil.subtype === "success" && !s.hasil.isError ? undefined : "HASIL_GAGAL";
}
