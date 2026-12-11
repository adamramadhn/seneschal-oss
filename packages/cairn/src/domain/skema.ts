import { z } from "zod";
import { validasi } from "./errors.js";

const teks = (maks = 2000) => z.string().trim().min(1, "wajib diisi").max(maks);
export const idTask = z.string().regex(/^T-\d+$/, "format ID task: T-<n>");
export const idProject = z.string().regex(/^PRJ-\d+$/, "format ID project: PRJ-<n>");
export const idPending = z.string().regex(/^PND-\d+$/, "format ID pending: PND-<n>");
export const idApproval = z.string().regex(/^APR-\d+$/, "format ID approval: APR-<n>");
export const repo = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._/-]+$/, "repo hanya boleh berisi huruf, angka, . _ / -")
  .max(200);

/**
 * Batas jumlah dependensi langsung per permintaan (`depends_on`) DAN total per task: `tambahDeps`
 * menolak (422) bila gabungan dependensi tersimpan + baru > batas, sehingga daftar `depends_on`
 * hasil GET (selalu ≤ 100) bisa dikirim ulang apa adanya pada replay enqueue idempoten. Ledger nyata hanya memakai
 * beberapa dependensi per task; 100 jauh di atas kebutuhan wajar tetapi mencegah body raksasa
 * (mis. 200 ribu ID) memicu ratusan ribu issue validasi atau graf siklus yang mahal. Batas hanya
 * berlaku untuk input baru; data tersimpan tidak divalidasi ulang.
 */
export const MAKS_DEPENDS_ON = 100;
const dependsOn = z
  .array(idTask)
  .max(MAKS_DEPENDS_ON, `depends_on maksimal ${MAKS_DEPENDS_ON} task`)
  .default([]);

/** Jumlah maksimum issue validasi yang dikirim di `detail.masalah`; sisanya hanya dihitung. */
export const MAKS_MASALAH = 20;

export const skemaProjectBaru = z.object({
  nama: teks(200),
  tujuan: teks(4000),
  repo: repo.optional(),
});

export const skemaTaskBaru = z.object({
  project: idProject,
  judul: teks(300),
  repo: repo.optional(),
  depends_on: dependsOn,
  /** Opsional, immutable (§5.5 aturan 1). */
  induk: idTask.optional(),
});

/** Batas snapshot anak: jumlah entri per approval dan ukuran JSON `cakupan` per entri. */
export const MAKS_ANAK = 100;
export const MAKS_CAKUPAN_BYTE = 8192;
/**
 * `cakupan` per anak: objek bebas yang ukurannya dibatasi. Cairn tidak menafsirkan isinya
 * (glob berkas, maks_baris, ... dibaca daemon di gerbang M3a).
 */
const cakupan = z
  .record(z.string(), z.unknown())
  .refine(
    (v) => Buffer.byteLength(JSON.stringify(v), "utf8") <= MAKS_CAKUPAN_BYTE,
    `cakupan maksimal ${MAKS_CAKUPAN_BYTE} byte JSON`,
  );
const anakDiharapkan = z
  .array(z.object({ task: idTask, cakupan }))
  .max(MAKS_ANAK, `anak maksimal ${MAKS_ANAK} entri`)
  .refine(
    (v) => new Set(v.map((a) => a.task)).size === v.length,
    "task di anak[] tidak boleh ganda",
  );

export const skemaTransisi = z.object({
  // `dibatalkan` diterima skema agar ditolak dengan pesan yang menunjuk endpoint cancel.
  status: z.enum([
    "spec",
    "desain",
    "kontrak",
    "build",
    "review",
    "merged",
    "blocked",
    "dibatalkan",
  ]),
});

/** Batas panjang alasan pembatalan task (karakter, sesudah trim). */
export const MAKS_ALASAN_BATAL = 500;
/**
 * Pembatalan task: alasan wajib, pendek, satu baris (tanpa karakter kontrol C0/C1 termasuk baris baru
 * dan tab, pemisah baris/paragraf Unicode, dan kontrol arah bidi), karena ditampilkan apa adanya di PWA.
 */
export const skemaBatalTask = z.object({
  alasan: z
    .string()
    .trim()
    .min(1, "alasan wajib diisi")
    .max(MAKS_ALASAN_BATAL, `alasan maksimal ${MAKS_ALASAN_BATAL} karakter`)
    .refine(
      (s) => !/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(s),
      "alasan tidak boleh berisi karakter kontrol",
    ),
});

export const blockingFor = z
  .string()
  .regex(/^(rilis|none|task:T-\d+)$/, "blocking_for: rilis | none | task:<id>");

export const skemaPendingBaru = z.object({
  project: idProject,
  task_asal: idTask,
  judul: teks(300),
  alasan: teks(4000),
  blocking_for: blockingFor,
});

export const skemaResolvePending = z.object({ pr: teks(500) });

export const skemaApprovalBaru = z
  .object({
    project: idProject.optional(),
    task: idTask.optional(),
    jenis: z.enum(["spec", "kontrak", "sensitif", "tunda"]),
    kartu: z.union([z.string().min(1), z.record(z.string(), z.unknown())]),
    pending_id: idPending.optional(),
    gerbang: z.enum(["task", "rilis"]).optional(),
    /** Hanya kontrak: anak yang diharapkan pembuat; absen = []. Dicocokkan dengan DB (§5.5 #2). */
    anak: anakDiharapkan.optional(),
  })
  .superRefine((v, c) => {
    if (v.anak !== undefined && v.jenis !== "kontrak")
      c.addIssue({
        code: "custom",
        path: ["anak"],
        message: "anak hanya untuk approval kontrak",
      });
    if (v.jenis === "tunda") {
      if (!v.pending_id)
        c.addIssue({
          code: "custom",
          path: ["pending_id"],
          message: "approval tunda wajib merujuk pending_id",
        });
      if (!v.gerbang)
        c.addIssue({
          code: "custom",
          path: ["gerbang"],
          message: "approval tunda wajib menyebut gerbang (task | rilis)",
        });
    } else {
      if (!v.task)
        c.addIssue({
          code: "custom",
          path: ["task"],
          message: `approval ${v.jenis} wajib menyebut task`,
        });
      if (v.pending_id || v.gerbang)
        c.addIssue({
          code: "custom",
          path: ["pending_id"],
          message: "pending_id/gerbang hanya untuk approval tunda",
        });
    }
  });

export const skemaKeputusan = z.object({
  keputusan: z.enum(["setuju", "tolak"]),
  catatan: z.string().trim().max(4000).nullish(),
  /** Opsional: `versi` approval yang dilihat pemutus. Beda dengan versi sekarang → 409. */
  versi: z
    .string()
    .regex(/^[0-9a-f]{16}$/, "versi harus 16 karakter heksadesimal (dari field versi approval)")
    .optional(),
});

/** Nomor PR GitHub: bilangan bulat positif. */
export const nomorPr = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
/** SHA commit git penuh: 40 heks huruf kecil (tanpa singkatan, tanpa huruf besar). */
export const sha = z
  .string()
  .regex(/^[0-9a-f]{40}$/, "SHA harus 40 karakter heksadesimal huruf kecil");

export const skemaEnqueue = z
  .object({
    task: idTask,
    branch: teks(200),
    base: teks(200),
    depends_on: dependsOn,
    pr: nomorPr.optional(),
    head_sha: sha.optional(),
    /** Ditolak: merge_sha hanya lewat transisi `merged` oleh system. */
    merge_sha: z.unknown().optional(),
  })
  .superRefine((v, c) => {
    if (v.merge_sha !== undefined)
      c.addIssue({
        code: "custom",
        path: ["merge_sha"],
        message: "merge_sha hanya boleh pada transisi antrean ke merged (peran system)",
      });
  });

/** Requeue owner: opsional mengosongkan pr/head_sha (pemulihan, butir 3 review MC2). */
export const skemaRequeue = z.object({
  kosongkan: z
    .array(z.enum(["pr", "head_sha"]))
    .max(2)
    .refine((v) => new Set(v).size === v.length, "kolom kosongkan tidak boleh ganda")
    .default([]),
});

export const skemaTransisiQueue = z
  .object({
    status: z.enum(["ci", "merged", "halted"]),
    token: z.string().optional(),
    alasan: z.string().trim().max(2000).optional(),
    pr: nomorPr.optional(),
    head_sha: sha.optional(),
    merge_sha: sha.optional(),
  })
  .superRefine((v, c) => {
    if (v.merge_sha !== undefined && v.status !== "merged")
      c.addIssue({
        code: "custom",
        path: ["merge_sha"],
        message: "merge_sha hanya boleh pada transisi ke merged",
      });
  });

export const skemaKunciAcquire = z.object({
  repo,
  holder: teks(200),
  ttl_detik: z.number().int().min(5).max(3600).default(900),
});
export const skemaKunciToken = z.object({
  repo,
  token: teks(200),
  ttl_detik: z.number().int().min(5).max(3600).default(900),
});

/**
 * Mem-parse input dengan zod; kesalahan dipetakan ke CairnError VALIDASI. `detail.masalah` memuat
 * paling banyak `MAKS_MASALAH` issue pertama, `detail.masalah_total` jumlah seluruhnya.
 */
export function parse<T extends z.ZodType>(skema: T, input: unknown): z.output<T> {
  const r = skema.safeParse(input);
  if (!r.success) {
    const { issues } = r.error;
    throw validasi("input tidak valid", {
      masalah: issues.slice(0, MAKS_MASALAH).map((i) => ({
        path: i.path.join(".").slice(0, 200),
        pesan: i.message,
      })),
      masalah_total: issues.length,
    });
  }
  return r.data;
}
