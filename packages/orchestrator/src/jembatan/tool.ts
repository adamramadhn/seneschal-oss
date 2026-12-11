import { createHash } from "node:crypto";
import { GalatJembatan } from "./galat.js";
import type { Kapabilitas } from "./kapabilitas.js";

/** Antarmuka klien ledger (Cairn) yang dipakai jembatan; token `agent` ada di implementasinya (daemon). */
export interface KlienLedger {
  ambilTask(task: string): Promise<unknown>;
  daftarApproval(project: string): Promise<unknown>;
  ambilDigest(project: string): Promise<unknown>;
  buatPending(
    body: {
      project: string;
      task_asal: string;
      judul: string;
      alasan: string;
      blocking_for: string;
    },
    kunciIdempoten: string,
  ): Promise<unknown>;
}

interface Aturan {
  maks: number;
  pola?: RegExp;
  opsional?: boolean;
}
type Skema = Record<string, Aturan>;
type Input = Record<string, string>;

const RE_TASK = /^T-\d+$/;
const RE_PROJECT = /^PRJ-\d+$/;
const RE_BLOCKING = /^(rilis|none|task:T-\d+)$/;
const tolakInput = () => new GalatJembatan("INPUT_TIDAK_VALID");
const tolakCakupan = () => new GalatJembatan("CAKUPAN_DITOLAK");

/** Validasi ketat: objek polos, hanya field dikenal, semua string tak kosong dan berbatas. */
function periksaInput(masuk: unknown, skema: Skema): Input {
  const obj = masuk ?? {};
  if (typeof obj !== "object" || Array.isArray(obj)) throw tolakInput();
  const o = obj as Record<string, unknown>;
  if (Object.keys(o).some((k) => !Object.hasOwn(skema, k))) throw tolakInput();
  const hasil: Input = {};
  for (const [k, a] of Object.entries(skema)) {
    const v = o[k];
    if (v === undefined && a.opsional) continue;
    if (typeof v !== "string" || v.trim() === "" || v.length > a.maks) throw tolakInput();
    if (a.pola && !a.pola.test(v)) throw tolakInput();
    hasil[k] = v;
  }
  return hasil;
}

const skemaJson = (s: Skema) => ({
  type: "object",
  properties: Object.fromEntries(
    Object.entries(s).map(([k, a]) => [k, { type: "string", maxLength: a.maks }]),
  ),
  required: Object.entries(s)
    .filter(([, a]) => !a.opsional)
    .map(([k]) => k),
  additionalProperties: false,
});

/** Field opsional yang harus sama dengan nilai kapabilitas bila diberikan. */
const harusSama = (v: string | undefined, nilai: string) => {
  if (v !== undefined && v !== nilai) throw tolakCakupan();
};

const lewatLedger = async <T>(fn: () => Promise<T>, catat: Catat): Promise<T> => {
  try {
    return await fn();
  } catch (e) {
    catat({ kejadian: "ledger_gagal", galat: e instanceof Error ? e.name : "?" });
    throw new GalatJembatan("CAIRN_GAGAL");
  }
};

/** Batas hasil tool (byte JSON). Dikali ≤ 2 oleh pembungkus teks MCP, jauh di bawah 1 MiB tulis. */
export const MAKS_HASIL_BYTE = 256 * 1024;
const MAKS_TEKS_TERPOTONG = 32 * 1024;

/**
 * Satu balasan sah tak boleh melewati batas tulis server: daftar dipotong per item
 * (`{terpotong, total, item}`), nilai lain dipotong jadi teks JSON (`{terpotong, teks}`).
 */
export function batasiHasil(data: unknown): unknown {
  const j = JSON.stringify(data) ?? "null";
  if (Buffer.byteLength(j) <= MAKS_HASIL_BYTE) return data;
  if (Array.isArray(data)) {
    let byte = 0;
    const item: unknown[] = [];
    for (const x of data) {
      byte += Buffer.byteLength(JSON.stringify(x) ?? "null") + 1;
      if (byte > MAKS_HASIL_BYTE - 256) break;
      item.push(x);
    }
    return { terpotong: true, total: data.length, item };
  }
  return { terpotong: true, teks: j.slice(0, MAKS_TEKS_TERPOTONG) };
}

export type Catat = (kejadian: Record<string, unknown>) => void;

interface DefTool {
  deskripsi: string;
  skema: Skema;
  jalankan(k: Kapabilitas, i: Input, l: KlienLedger, catat: Catat): Promise<unknown>;
}

/** Daftar tool tertutup: tak ada approval, transisi, enqueue, resolve. */
const TOOL: ReadonlyMap<string, DefTool> = new Map<string, DefTool>([
  [
    "cairn_get_task",
    {
      deskripsi: "Task sesi ini (satu-satunya yang bisa dibaca).",
      skema: { task: { maks: 20, pola: RE_TASK, opsional: true } },
      jalankan: async (k, i, l, c) => {
        harusSama(i.task, k.task);
        return lewatLedger(() => l.ambilTask(k.task), c);
      },
    },
  ],
  [
    "cairn_get_approvals",
    {
      deskripsi: "Approval milik task sesi ini.",
      skema: { task: { maks: 20, pola: RE_TASK, opsional: true } },
      jalankan: async (k, i, l, c) => {
        harusSama(i.task, k.task);
        const semua = await lewatLedger(() => l.daftarApproval(k.project), c);
        if (!Array.isArray(semua)) throw new GalatJembatan("CAIRN_GAGAL");
        return semua.filter((a) => (a as { task?: unknown } | null)?.task === k.task);
      },
    },
  ],
  [
    "cairn_get_digest",
    {
      deskripsi: "Digest project task sesi ini.",
      skema: { project: { maks: 20, pola: RE_PROJECT, opsional: true } },
      jalankan: async (k, i, l, c) => {
        harusSama(i.project, k.project);
        return lewatLedger(() => l.ambilDigest(k.project), c);
      },
    },
  ],
  [
    "cairn_create_pending",
    {
      deskripsi:
        "Catat pending sebelum menunda sesuatu. task_asal selalu task sesi ini. " +
        "blocking_for: 'task:<task sesi ini>' | 'none' | 'rilis'.",
      skema: {
        judul: { maks: 300 },
        alasan: { maks: 4000 },
        blocking_for: { maks: 40, pola: RE_BLOCKING },
        task_asal: { maks: 20, pola: RE_TASK, opsional: true },
        project: { maks: 20, pola: RE_PROJECT, opsional: true },
      },
      jalankan: async (k, i, l, c) => {
        const judul = i.judul as string;
        const alasan = i.alasan as string;
        const blocking = i.blocking_for as string;
        harusSama(i.task_asal, k.task);
        harusSama(i.project, k.project);
        if (blocking !== "none" && blocking !== "rilis" && blocking !== `task:${k.task}`)
          throw tolakCakupan();
        if (k.sisaPending < 1) throw new GalatJembatan("LAJU_TERLAMPAUI");
        k.sisaPending -= 1;
        // Kunci idempoten deterministik: ulang panggilan sama tidak membuat PND ganda.
        const kunci = createHash("sha256")
          .update(JSON.stringify([k.id, judul, alasan, blocking]))
          .digest("hex");
        const body = {
          project: k.project,
          task_asal: k.task,
          judul,
          alasan,
          blocking_for: blocking,
        };
        return lewatLedger(() => l.buatPending(body, kunci), c);
      },
    },
  ],
]);

export const daftarTool = () =>
  [...TOOL].map(([name, t]) => ({
    name,
    description: t.deskripsi,
    inputSchema: skemaJson(t.skema),
  }));

/** Urutan penegakan: laju → tool dikenal → skema input → cakupan → ledger. */
export async function panggilTool(
  k: Kapabilitas,
  nama: string,
  argumen: unknown,
  l: KlienLedger,
  catat: Catat,
): Promise<unknown> {
  if (!k.laju.ambil()) throw new GalatJembatan("LAJU_TERLAMPAUI");
  const t = TOOL.get(nama);
  if (!t) throw new GalatJembatan("TOOL_DITOLAK");
  return batasiHasil(await t.jalankan(k, periksaInput(argumen, t.skema), l, catat));
}
