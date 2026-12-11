import { createHash } from "node:crypto";

/** Putusan reviewer (M3b). `aman` = AMAN DIMERGE (§5.1 butir 3); selainnya tidak pernah meloloskan gerbang. */
export const PUTUSAN = ["aman", "perlu_perbaikan", "tolak"] as const;
export type PutusanReviewer = (typeof PUTUSAN)[number];
export const TINGKAT = ["wajib", "sebaiknya", "catatan"] as const;
export type Tingkat = (typeof TINGKAT)[number];

export interface Temuan {
  kode: string;
  tingkat: Tingkat;
  berkas: string;
  baris?: number;
  pesan: string;
}

export interface KeluaranReviewer {
  putusan: PutusanReviewer;
  /** SHA yang menurut reviewer ia review; HANYA dibandingkan, tidak pernah dipakai sebagai SHA putusan. */
  sha: string;
  ringkasan: string;
  temuan: Temuan[];
}

export const BATAS_KELUARAN = { temuan: 50, pesan: 2000, ringkasan: 4000, berkas: 400 } as const;
const RE_SHA = /^[0-9a-f]{40}$/;
const RE_KODE = /^[A-Z][A-Z0-9_]{2,47}$/;

/** Skema `--json-schema` milik daemon (bukan dari repo yang direview). Ketat: tanpa kunci tambahan. */
export const SKEMA_KELUARAN_REVIEWER: Readonly<Record<string, unknown>> = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["putusan", "sha", "ringkasan", "temuan"],
  properties: {
    putusan: { type: "string", enum: [...PUTUSAN] },
    sha: { type: "string", pattern: RE_SHA.source },
    ringkasan: { type: "string", maxLength: BATAS_KELUARAN.ringkasan },
    temuan: {
      type: "array",
      maxItems: BATAS_KELUARAN.temuan,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["kode", "tingkat", "berkas", "pesan"],
        properties: {
          kode: { type: "string", pattern: RE_KODE.source },
          tingkat: { type: "string", enum: [...TINGKAT] },
          berkas: { type: "string", maxLength: BATAS_KELUARAN.berkas },
          baris: { type: "integer", minimum: 1 },
          pesan: { type: "string", minLength: 1, maxLength: BATAS_KELUARAN.pesan },
        },
      },
    },
  },
});

/** Sidik skema (bukti di Cairn): skema yang dipakai bisa dibuktikan sama dengan milik daemon. */
export const HASH_SKEMA_REVIEWER = createHash("sha256")
  .update(JSON.stringify(SKEMA_KELUARAN_REVIEWER))
  .digest("hex");

export type KodeKeluaran =
  | "KELUARAN_TIDAK_ADA"
  | "KELUARAN_BENTUK_SALAH"
  | "KELUARAN_SHA_BEDA"
  | "KELUARAN_TIDAK_KONSISTEN";

export type HasilValidasi =
  | { sah: true; keluaran: KeluaranReviewer }
  | { sah: false; kode: KodeKeluaran };

const polos = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" &&
  x !== null &&
  !Array.isArray(x) &&
  Object.getPrototypeOf(x) === Object.prototype;
/** Kunci persis sama dengan `wajib` (+ `opsional`); kunci tambahan apa pun = bentuk salah. */
const kunciPas = (o: Record<string, unknown>, wajib: string[], opsional: string[] = []) => {
  const k = Object.keys(o);
  return (
    wajib.every((x) => Object.hasOwn(o, x)) &&
    k.every((x) => wajib.includes(x) || opsional.includes(x))
  );
};
/**
 * Kelas karakter terlarang di teks keluaran (dan yang ditampilkan ber-escape di kutipan brief): kontrol,
 * format (bidi, zero-width, BOM), surrogate tunggal, private use, belum ditetapkan/noncharacter
 * (U+FFFE), Default_Ignorable (U+034F, U+115F, U+3164, variation selector), U+2028/2029, dan braille
 * kosong U+2800. Fullwidth/confusable (mis. ａｍａｎ) tetap boleh di teks bebas: putusan diambil dari enum.
 */
export const KELAS_TERLARANG = String.raw`[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800]`;
const RE_TERLARANG = new RegExp(KELAS_TERLARANG, "u");
const teks = (v: unknown, maks: number, min = 0, multibaris = false): v is string =>
  typeof v === "string" &&
  v.length >= min &&
  v.length <= maks &&
  // `\n` diganti spasi (bukan dihapus): menghapusnya bisa menyambung dua surrogate tunggal jadi pasangan sah.
  !RE_TERLARANG.test(multibaris ? v.replaceAll("\n", " ") : v);
const salah = { sah: false, kode: "KELUARAN_BENTUK_SALAH" } as const;

function temuanSah(t: unknown): t is Temuan {
  if (!polos(t) || !kunciPas(t, ["kode", "tingkat", "berkas", "pesan"], ["baris"])) return false;
  return (
    typeof t.kode === "string" &&
    RE_KODE.test(t.kode) &&
    (TINGKAT as readonly unknown[]).includes(t.tingkat) &&
    teks(t.berkas, BATAS_KELUARAN.berkas) &&
    teks(t.pesan, BATAS_KELUARAN.pesan, 1, true) &&
    (t.baris === undefined || (Number.isSafeInteger(t.baris) && (t.baris as number) >= 1))
  );
}

/**
 * Validasi keluaran reviewer di sisi daemon, independen dari validasi CLI (gagal-tertutup): bentuk persis
 * skema, SHA laporan = `shaDiserahkan` (SHA yang daemon checkout-kan), dan konsisten: `aman` tanpa temuan
 * `wajib`; `perlu_perbaikan`/`tolak` minimal satu temuan. Tak pernah melempar.
 */
export function validasiKeluaran(x: unknown, shaDiserahkan: string): HasilValidasi {
  try {
    if (x === undefined) return { sah: false, kode: "KELUARAN_TIDAK_ADA" };
    if (!polos(x) || !kunciPas(x, ["putusan", "sha", "ringkasan", "temuan"])) return salah;
    if (!(PUTUSAN as readonly unknown[]).includes(x.putusan)) return salah;
    if (typeof x.sha !== "string" || !RE_SHA.test(x.sha)) return salah;
    if (!teks(x.ringkasan, BATAS_KELUARAN.ringkasan, 0, true)) return salah;
    if (!Array.isArray(x.temuan) || x.temuan.length > BATAS_KELUARAN.temuan) return salah;
    if (!x.temuan.every(temuanSah)) return salah;
    if (!RE_SHA.test(shaDiserahkan) || x.sha !== shaDiserahkan) {
      return { sah: false, kode: "KELUARAN_SHA_BEDA" };
    }
    const temuan = x.temuan as Temuan[];
    const wajib = temuan.some((t) => t.tingkat === "wajib");
    if (x.putusan === "aman" ? wajib : temuan.length === 0) {
      return { sah: false, kode: "KELUARAN_TIDAK_KONSISTEN" };
    }
    // Salinan bersih (kunci yang diketahui saja), bukan objek dari stream.
    return {
      sah: true,
      keluaran: {
        putusan: x.putusan as PutusanReviewer,
        sha: x.sha,
        ringkasan: x.ringkasan as string,
        temuan: temuan.map(({ kode, tingkat, berkas, baris, pesan }) => ({
          kode,
          tingkat,
          berkas,
          ...(baris === undefined ? {} : { baris }),
          pesan,
        })),
      },
    };
  } catch {
    return salah;
  }
}
