import { closeSync, constants, lstatSync, openSync, realpathSync, writeSync } from "node:fs";
import { isAbsolute, join, normalize, relative } from "node:path";
import { GalatRunner } from "./galat.js";

/** Tiga path milik daemon yang membatasi sesi (§4.1, §4.3). Semuanya divalidasi, tak ada yang bebas. */
export interface Pembatas {
  /** cwd proses `claude`: direktori netral milik daemon, BUKAN clone dan tidak di dalamnya. */
  cwdNetral: string;
  /** Clone kerja; hanya masuk lewat `--add-dir`. */
  clone: string;
  /** Berkas config MCP milik daemon (`--strict-mcp-config --mcp-config`); bukan `.mcp.json` clone. */
  mcpConfig: string;
  /**
   * Z18 (M5b-5): `clone` adalah jalur SESI (`<spool>/sesi/<id>/kerja`) yang baru ada di namespace kotak saat
   * unit start (helper pra); wrapper kotak membangun `--add-dir`-nya sendiri dari `pohonSesi`. Hanya bentuknya
   * yang diperiksa (absolut, ternormalisasi, tanpa `..`), bukan keberadaan/symlink di host.
   */
  cloneSesi?: boolean;
}

const tidakValid = (pesan: string) => new GalatRunner("ARGUMEN_TIDAK_VALID", pesan);

/**
 * Path mutlak, kanonik (`realpath` sama dengan path: tak ada symlink di komponen mana pun), jenis sesuai.
 * Pemeriksaan ini sesaat; yang menjamin isinya tetap milik daemon adalah uid/izin direktori induk (MS1a).
 */
export function periksaPath(nama: string, p: unknown, jenis: "dir" | "berkas"): string {
  if (typeof p !== "string" || p.length === 0 || p.length > 4096 || p.includes("\0")) {
    throw tidakValid(`${nama} bukan path yang valid`);
  }
  if (!isAbsolute(p)) throw tidakValid(`${nama} harus path absolut`);
  let st: ReturnType<typeof lstatSync>;
  let nyata: string;
  try {
    st = lstatSync(p);
    nyata = realpathSync(p);
  } catch {
    throw tidakValid(`${nama} tidak ada`);
  }
  if (st.isSymbolicLink() || nyata !== p) throw tidakValid(`${nama} bukan path kanonik (symlink)`);
  if (jenis === "dir" ? !st.isDirectory() : !st.isFile()) {
    throw tidakValid(`${nama} bukan ${jenis === "dir" ? "direktori" : "berkas biasa"}`);
  }
  return p;
}

/** Per segmen: `..x` adalah nama biasa di dalam `induk`; hanya `..` atau `../…` yang keluar. */
export const didalam = (induk: string, p: string) => {
  const r = relative(induk, p);
  if (r === "") return true;
  return !(r === ".." || r.startsWith("../") || isAbsolute(r));
};

/** Jalur sesi (Z18): absolut, ternormalisasi (tanpa `.`/`..`/`//`/garis miring akhir), tanpa NUL. */
export function periksaJalurSesi(nama: string, p: unknown): string {
  if (typeof p !== "string" || p.length === 0 || p.length > 4096 || p.includes("\0"))
    throw tidakValid(`${nama} bukan path yang valid`);
  if (!isAbsolute(p) || normalize(p) !== p || (p.length > 1 && p.endsWith("/")))
    throw tidakValid(`${nama} harus path absolut ternormalisasi`);
  return p;
}

export function validasiPembatas(b: Pembatas): Pembatas {
  const clone =
    b.cloneSesi === true
      ? periksaJalurSesi("clone", b.clone)
      : periksaPath("clone", b.clone, "dir");
  const cwdNetral = periksaPath("cwd netral", b.cwdNetral, "dir");
  const mcpConfig = periksaPath("config MCP", b.mcpConfig, "berkas");
  // cwd dan clone harus saling lepas: Claude memuat CLAUDE.md/.claude bersarang di subpohon cwd.
  if (didalam(clone, cwdNetral)) throw tidakValid("cwd netral tidak boleh clone atau di dalamnya");
  if (didalam(cwdNetral, clone)) throw tidakValid("clone tidak boleh di dalam cwd netral");
  if (didalam(clone, mcpConfig)) throw tidakValid("config MCP tidak boleh berada di dalam clone");
  return { cwdNetral, clone, mcpConfig };
}

export interface ServerMcp {
  command: string;
  args?: readonly string[];
  env?: Readonly<Record<string, string>>;
}

/** Isi config MCP milik daemon; tanpa server → `{"mcpServers":{}}` (MB menambah jembatan Cairn). */
export function isiConfigMcp(servers: Readonly<Record<string, ServerMcp>> = {}): string {
  return `${JSON.stringify({ mcpServers: servers })}\n`;
}

/** Tulis config MCP baru (`O_EXCL|O_NOFOLLOW`, 0600) di direktori milik daemon; kembalikan path-nya. */
export function tulisConfigMcp(
  dir: string,
  nama: string,
  servers?: Readonly<Record<string, ServerMcp>>,
): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/.test(nama)) throw tidakValid("nama config MCP salah");
  const path = join(periksaPath("direktori config MCP", dir, "dir"), nama);
  const flag = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
  let fd: number;
  try {
    fd = openSync(path, flag, 0o600);
  } catch {
    throw tidakValid("config MCP tidak bisa dibuat (sudah ada?)");
  }
  try {
    writeSync(fd, isiConfigMcp(servers));
  } finally {
    closeSync(fd);
  }
  return path;
}
