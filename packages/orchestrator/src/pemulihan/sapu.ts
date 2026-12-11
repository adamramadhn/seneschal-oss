import { lstatSync, readdirSync, type Stats, unlinkSync } from "node:fs";
import { join } from "node:path";
import { RE_UUID } from "../argumen.js";
import { GalatRunner } from "../galat.js";
import { periksaDirStatus } from "../penjadwal/statusatomik.js";

/**
 * Sapuan sisa crash saat daemon start (M5a3-4, §10.3 Q4/U2). Dipanggil SESUDAH `kunciInstansDaemon` (tak
 * ada daemon lain yang sedang menulis) dan sebelum siklus menyalakan giliran baru. Hanya berkas biasa dengan
 * pola persis; symlink/direktori/pola lain tak disentuh. Kembalian = jumlah terhapus.
 */

const tolak = (pesan: string) => new GalatRunner("ARGUMEN_TIDAK_VALID", pesan);
/** `<task>.<sesi>.<giliran>.mcp.json` buatan runner (`kerjakanGiliran`, `RE_ID_GILIRAN`). */
const RE_MCP = /^([TP]-[1-9][0-9]*)\.([0-9a-f-]{36})\.([A-Za-z0-9-]{1,64})\.mcp\.json$/;
/** `.<nama>.<pid>.<hex12>.tmp` buatan `tulisAtomik` (`RE_NAMA` + pid + 6 byte acak). */
const RE_TMP = /^\.[a-z0-9][a-z0-9-]{0,40}\.json\.[1-9][0-9]{0,9}\.[0-9a-f]{12}\.tmp$/;

function berkasBiasa(p: string): Stats | null {
  try {
    const st = lstatSync(p);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

/**
 * Q4: config MCP per giliran yang tertinggal karena crash (pembersih per giliran `bersihkanConfigMcpGiliran`
 * hanya berjalan bila giliran selesai). Dihapus bila sesinya TIDAK ada di `sesiHidup` (sesi yang unitnya
 * masih berjalan menurut systemd/StatusDaemon; giliran hidup masih memakai config-nya).
 */
export function sapuConfigMcpYatim(dirLog: string, sesiHidup: ReadonlySet<string>): number {
  if (!(sesiHidup instanceof Set)) throw tolak("sesiHidup bukan Set");
  let st: Stats;
  try {
    st = lstatSync(dirLog);
  } catch {
    throw tolak("dirLog tak terbaca");
  }
  if (!st.isDirectory()) throw tolak("dirLog bukan direktori");
  let n = 0;
  for (const nama of readdirSync(dirLog)) {
    const m = RE_MCP.exec(nama);
    // Pola task = `RE_TASK_SESI` (di RE_MCP); sesi wajib UUID huruf kecil yang sah.
    if (!m || !RE_UUID.test(m[2] as string)) continue;
    if (sesiHidup.has(m[2] as string)) continue;
    const p = join(dirLog, nama);
    if (!berkasBiasa(p)) continue;
    try {
      unlinkSync(p);
      n++;
    } catch {}
  }
  return n;
}

/**
 * U2: berkas `.tmp` sisa `tulisAtomik` yang crash sebelum rename (tak pernah dibaca sebagai status, tetapi
 * menumpuk). Hanya yang lebih tua dari `umurMinMs` (bawaan 60 dtk): CLI pemilik (`seneschal jeda`, dll.)
 * boleh sedang menulis bersamaan, dan tmp-nya yang masih baru tak boleh dihapus di tengah tulis.
 */
export function sapuTmpStatus(
  dir: string,
  o: { umurMinMs?: number; jam?: () => number } = {},
): number {
  const umur = o.umurMinMs ?? 60_000;
  if (!Number.isSafeInteger(umur) || umur < 1000) throw tolak("umurMinMs tidak valid");
  periksaDirStatus(dir);
  const sekarang = (o.jam ?? Date.now)();
  let n = 0;
  for (const nama of readdirSync(dir)) {
    if (!RE_TMP.test(nama)) continue;
    const p = join(dir, nama);
    const st = berkasBiasa(p);
    if (!st || !(sekarang - st.mtimeMs >= umur)) continue;
    try {
      unlinkSync(p);
      n++;
    } catch {}
  }
  return n;
}
