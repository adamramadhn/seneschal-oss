import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Modul `deploy/lib/*.mjs` (JS milik root, tanpa tipe) dimuat dinamis dengan tipe minimal di sini. */
export const DIR_LIB = join(import.meta.dirname, "../../../deploy/lib");

export interface Pohon {
  akar: string;
  masuk: string;
  siap: string;
  kerja: string;
  keluar: string;
  config: string;
}
export interface Param {
  jenis: string;
  model: string;
  effort: string;
  giliran: number;
  skema?: string;
}
export interface LibSesi {
  SLOT: Record<string, string>;
  ALAT: Record<string, readonly string[]>;
  CONFIG_RO: readonly string[];
  JALUR: Record<string, string>;
  GalatSesi: new (kode: string) => Error & { kode: string };
  validasiSlotId(slot: unknown, id: unknown): void;
  pohonSesi(spool: string, id: string): Pohon;
  validasiParameter(teks: string, slot: string, id: string): Param;
  bangunArgv(param: Param, pohon: Pohon, id: string): string[];
  bangunEnv(slot: string, pohon: Pohon): Record<string, string>;
  validasiToken(buf: Buffer): string;
  berkasBiasa(path: string): unknown;
  bacaBerkas(path: string, maks: number, kode?: string): Buffer;
  mountDi(mountinfo: string, titik: string): { opsi: string[]; fstype: string } | null;
  rencanaBersih(entri: { nama: string; dir: boolean }[]): string[];
  barisStatus(env: Record<string, unknown>, waktu: string): string;
  isiMcpSesi(slot: string, pohon: Pohon, adaKapabilitas: boolean): string;
}

export const muat = async <T>(nama: string): Promise<T> =>
  (await import(pathToFileURL(join(DIR_LIB, nama)).href)) as T;

/** Kode GalatSesi dari fungsi yang melempar; `undefined` bila tidak melempar. */
export function kodeGalat(f: () => unknown): string | undefined {
  try {
    f();
  } catch (e) {
    return (e as { kode?: string }).kode ?? `BUKAN_GALAT_SESI:${String(e)}`;
  }
  return undefined;
}

export const ID = "0b5c1d2e-3f40-4a51-8b62-7c83d94ea5f6";

/** Direktori sementara yang dihapus `bersihkan()`. */
export function dirSementara(): { akar: string; bersihkan: () => void } {
  const akar = mkdtempSync(join(tmpdir(), "seneschal-deploy-"));
  return { akar, bersihkan: () => rmSync(akar, { recursive: true, force: true }) };
}

export function buatDir(...p: string[]): string {
  const d = join(...p);
  mkdirSync(d, { recursive: true });
  return d;
}
