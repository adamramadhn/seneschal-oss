import { GalatRunner } from "./galat.js";
import { type Pembatas, validasiPembatas } from "./pembatas.js";

export const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const EFFORT = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORT)[number];

/** `baru` → `--session-id`, `lanjut` → `--resume`; tidak pernah keduanya (§4.1). */
export interface Sesi {
  jenis: "baru" | "lanjut";
  id: string;
}

export interface OpsiArgumen {
  model: string;
  effort: Effort;
  alatDiizinkan: readonly string[];
  sesi: Sesi;
  /** Pembatas sesi (§4.1/§4.3): cwd netral, clone (`--add-dir`), config MCP milik daemon. Wajib. */
  pembatas: Pembatas;
  /** Skema keluaran perencana/reviewer (M3b/M4) → `--json-schema`; objek JSON, bukan string bebas. */
  skemaJson?: Readonly<Record<string, unknown>>;
}

const RE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,63}$/;
/** Nama alat: `Read`, `Bash(git diff:*)` (tanpa kontrol/kurung bersarang/koma), atau `mcp__server[__*]`. */
const RE_ALAT =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: sengaja menolak karakter kontrol
  /^(?:[A-Za-z][A-Za-z0-9_]*(?:\([^\s(),\x00-\x1f\x7f][^(),\x00-\x1f\x7f]*\))?|mcp__[A-Za-z0-9_-]+(?:__\*)?)$/;
const MAKS_SKEMA = 32 * 1024;

const tidakValid = (pesan: string) => new GalatRunner("ARGUMEN_TIDAK_VALID", pesan);

function bangunSkema(skema: OpsiArgumen["skemaJson"]): string[] {
  if (skema === undefined) return [];
  if (typeof skema !== "object" || skema === null || Array.isArray(skema)) {
    throw tidakValid("skema JSON harus objek");
  }
  let teks: string | undefined;
  try {
    teks = JSON.stringify(skema);
  } catch {}
  if (teks === undefined || teks.length > MAKS_SKEMA) throw tidakValid("skema JSON tidak valid");
  return ["--json-schema", teks];
}

/**
 * argv `claude` untuk satu giliran. Tidak ada jalan menyisipkan flag bebas: semua flag tetap atau
 * bernilai tervalidasi (model/effort/alat/UUID/path kanonik/skema JSON); `--output-format`,
 * `--allowedTools`, `--setting-sources`, `--mcp-config`, `--permission-mode`, `--dangerously-*`, dan
 * `--` tidak bisa ditimpa. Prompt TIDAK di argv (lewat stdin). Memeriksa disk (path pembatas).
 */
export function bangunArgumen(o: OpsiArgumen): string[] {
  if (!RE_UUID.test(o.sesi.id)) throw tidakValid("session id bukan UUID huruf kecil");
  if (!RE_MODEL.test(o.model)) throw tidakValid("model tidak valid");
  if (!EFFORT.includes(o.effort)) throw tidakValid("effort tidak valid");
  if (o.alatDiizinkan.length === 0) throw tidakValid("alatDiizinkan kosong");
  for (const a of o.alatDiizinkan) {
    if (typeof a !== "string" || a.length > 200 || !RE_ALAT.test(a)) {
      throw tidakValid("nama alat tidak valid");
    }
  }
  const skema = bangunSkema(o.skemaJson);
  const p = validasiPembatas(o.pembatas);
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--model",
    o.model,
    "--effort",
    o.effort,
    "--allowedTools",
    o.alatDiizinkan.join(","),
    "--setting-sources",
    "user",
    "--strict-mcp-config",
    "--mcp-config",
    p.mcpConfig,
    "--add-dir",
    p.clone,
    ...skema,
    o.sesi.jenis === "baru" ? "--session-id" : "--resume",
    o.sesi.id,
  ];
}
