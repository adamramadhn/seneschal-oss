import { createHash } from "node:crypto";
import { GalatCairn } from "../antrean/cairn.js";
import * as v from "../antrean/validasi.js";
import { type FaktaKartuSensitif, kartuSensitif } from "./kartu.js";

/**
 * Permukaan Cairn untuk kartu dan gerbang approval (M3c), dengan token peran `system` (R3): hanya
 * pembuat `system` yang dipercaya gerbang. Data dikembalikan MENTAH; penilaian di `approval.ts`.
 */
export interface KlienApproval {
  /** `GET /ledger/tasks/:id` mentah (`id`, `project`, `induk`, `warisan_dicabut`, …). */
  task(id: string): Promise<unknown>;
  /** `GET /ledger/approvals?project=` mentah (semua status, semua task proyek itu). */
  approvals(project: string): Promise<unknown>;
  /** ID pending `open` proyek (`GET /ledger/pending?project=&status=open`), tervalidasi `PND-n`. */
  pendingTerbuka(project: string): Promise<Set<string>>;
  /** `POST /ledger/approvals` (idempoten per isi); mengembalikan ID `APR-n`. */
  buatApproval(b: BadanApproval): Promise<string>;
  /**
   * `POST /ledger/tasks` dengan Idempotency-Key `idem` (M4); mengembalikan ID `T-n`. Jawaban diperiksa:
   * task baru di proyek, repo, judul, dan induk yang diminta (selain itu `BENTUK_TIDAK_VALID`).
   */
  buatTask(b: BadanTask, idem: string): Promise<string>;
}

export interface BadanTask {
  project: string;
  judul: string;
  repo: string;
  /** Task induk (§5.5 aturan 1): diisi saat create, immutable, satu tingkat. */
  induk?: string;
}

const RE_IDEM = /^[A-Za-z0-9:._-]{8,200}$/;

export interface BadanApproval {
  task: string;
  jenis: "spec" | "kontrak" | "sensitif";
  kartu: Record<string, unknown>;
  /** Hanya kontrak: anak yang diharapkan (dicocokkan Cairn, §5.5 aturan 2). */
  anak?: readonly { task: string; judul: string; cakupan: unknown }[];
  /**
   * Epoch pembuatan (bawaan 0), masuk Idempotency-Key: daemon menaikkannya untuk SENGAJA membuat ulang
   * kartu dengan isi sama (mis. sesudah approval `agent` yang lebih baru, atau kartu dibatalkan),
   * tanpa menunggu TTL idempotensi Cairn. Penyimpanan epoch per task = desain daemon M5a2.
   */
  percobaan?: number;
}

/** Batas body POST Cairn bawaan (`CAIRN_BODY_MAKS_KB` = 64): lebih besar → 413 di Cairn. */
export const BATAS_BADAN_CAIRN = 64 * 1024;

const RE_PROJECT = /^PRJ-[1-9][0-9]{0,8}$/;
const RE_PND = /^PND-[1-9][0-9]{0,8}$/;
const RE_APR = /^APR-[1-9][0-9]{0,8}$/;

export const projectSah = (p: string): string => {
  if (!RE_PROJECT.test(p)) throw new GalatCairn(0, "ARGUMEN_TIDAK_VALID");
  return p;
};

/** Pengirim HTTP milik `KlienCairnHttp` (token `system`, asal terkunci, galat → `GalatCairn`). */
export type KirimCairn = (
  metode: "GET" | "POST",
  jalur: string,
  body?: unknown,
  idem?: string,
) => Promise<unknown>;

/**
 * `KlienApproval` di atas pengirim HTTP Cairn. Galat: `GalatCairn(0, "ARGUMEN_TIDAK_VALID" |
 * "KARTU_TERLALU_BESAR")` tanpa menghubungi Cairn; `GalatCairn(status, kode)` dari jawaban Cairn (mis.
 * 409 `KONFLIK` anak beda / task merged, 413 body terlalu besar); `GalatCairn(200,
 * "BENTUK_TIDAK_VALID")` bila jawaban tak berbentuk sah. Idempotency-Key = jenis + task + `percobaan` +
 * sha256 badan, jadi
 * pengiriman ulang badan yang sama (jaringan putus) tidak membuat approval ganda, sedangkan bukti baru
 * (SHA/review/CI baru) membuat kartu baru.
 */
export function klienApproval(kirim: KirimCairn): KlienApproval {
  const bentuk = (): never => {
    throw new GalatCairn(200, "BENTUK_TIDAK_VALID");
  };
  return {
    task: (id) => {
      if (!v.RE_TASK_GERBANG.test(id)) throw new GalatCairn(0, "ARGUMEN_TIDAK_VALID");
      return kirim("GET", `/ledger/tasks/${id}`);
    },
    approvals: (p) => kirim("GET", `/ledger/approvals?project=${projectSah(p)}`),
    async pendingTerbuka(p) {
      const isi = await kirim("GET", `/ledger/pending?project=${projectSah(p)}&status=open`);
      const id = v.amankan(
        () =>
          v.daftar(isi, 0, 100_000).map((x) => {
            const o = v.objek(x);
            const s = v.str(o, "id");
            if (!RE_PND.test(s) || v.baca(o, "status") !== "open") throw new v.TakValid();
            return s;
          }),
        null,
      );
      return new Set(id ?? bentuk());
    },
    async buatTask(b, idem) {
      const judul = b?.judul;
      if (
        !RE_PROJECT.test(b?.project) ||
        typeof judul !== "string" ||
        judul.trim() === "" ||
        judul.length > 300 ||
        typeof b.repo !== "string" ||
        (b.induk !== undefined && !v.RE_TASK_GERBANG.test(b.induk)) ||
        !RE_IDEM.test(idem)
      )
        throw new GalatCairn(0, "ARGUMEN_TIDAK_VALID");
      const badan = {
        project: b.project,
        judul,
        repo: b.repo,
        ...(b.induk !== undefined && { induk: b.induk }),
      };
      const isi = await kirim("POST", "/ledger/tasks", badan, idem);
      const t = v.amankan(() => {
        const o = v.objek(isi);
        const id = v.str(o, "id");
        const cocok =
          v.RE_TASK_GERBANG.test(id) &&
          v.baca(o, "project") === b.project &&
          v.baca(o, "repo") === b.repo &&
          v.baca(o, "judul") === judul &&
          v.baca(o, "induk") === (b.induk ?? null);
        return cocok ? id : null;
      }, null);
      return t ?? bentuk();
    },
    async buatApproval(b) {
      if (!v.RE_TASK_GERBANG.test(b?.task) || !["spec", "kontrak", "sensitif"].includes(b.jenis))
        throw new GalatCairn(0, "ARGUMEN_TIDAK_VALID");
      if (b.anak !== undefined && b.jenis !== "kontrak")
        throw new GalatCairn(0, "ARGUMEN_TIDAK_VALID");
      const badan = {
        task: b.task,
        jenis: b.jenis,
        kartu: b.kartu,
        ...(b.anak && { anak: b.anak }),
      };
      const percobaan = b.percobaan ?? 0;
      if (!Number.isSafeInteger(percobaan) || percobaan < 0 || percobaan > 1_000_000)
        throw new GalatCairn(0, "ARGUMEN_TIDAK_VALID");
      const json = JSON.stringify(badan);
      // Ditolak SEBELUM dikirim (Cairn akan menjawab 413).
      if (Buffer.byteLength(json) > BATAS_BADAN_CAIRN)
        throw new GalatCairn(0, "KARTU_TERLALU_BESAR");
      const hash = createHash("sha256").update(json).digest("hex");
      const kunci = `kartu:${b.jenis}:${b.task}:${percobaan}:${hash}`;
      const isi = await kirim("POST", "/ledger/approvals", badan, kunci);
      const id = (isi as { id?: unknown } | null)?.id;
      return typeof id === "string" && RE_APR.test(id) ? id : bentuk();
    },
  };
}

/**
 * Ajukan kartu sensitif (§5.4) sesudah reviewer AMAN dan CI hijau untuk `sha`: bangun kartu dari fakta
 * daemon lalu kirim dengan token `system`. Masukan tak sah → `{ ok: false }` tanpa menghubungi Cairn.
 */
export async function ajukanKartuSensitif(
  k: KlienApproval,
  f: FaktaKartuSensitif,
  percobaan = 0,
): Promise<{ ok: true; id: string } | { ok: false; kode: string }> {
  const h = kartuSensitif(f);
  if (!h.ok) return h;
  const id = await k.buatApproval({ task: f.task, jenis: "sensitif", kartu: h.kartu, percobaan });
  return { ok: true, id };
}
