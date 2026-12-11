import { lstatSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { RE_TASK_SESI } from "../runner.js";
import { GalatPenjadwal } from "./galat.js";

const RE_SESI = /^[A-Za-z0-9-]{1,64}$/;

/**
 * Q4: hapus config MCP buatan runner (`<task>.<sesi>.<giliran>.mcp.json`) untuk task+sesi ini di direktori
 * log milik daemon. Hanya berkas biasa dengan pola persis itu; symlink/direktori tak disentuh. Kembalian =
 * jumlah terhapus. Pemanggil (M5a2): setelah tiap `kerjakanGiliran` selesai, dan saat pemulihan (M5a3) untuk
 * sisa giliran yang crash. Config milik daemon (`opsi.mcpConfig`) tak berpola ini dan tak dihapus.
 */
export function bersihkanConfigMcpGiliran(dirLog: string, task: string, sesiId: string): number {
  if (!RE_TASK_SESI.test(task) || !RE_SESI.test(sesiId)) {
    throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "task/sesi tidak valid");
  }
  if (!lstatSync(dirLog).isDirectory())
    throw new GalatPenjadwal("KONFIG_TIDAK_VALID", "dirLog bukan direktori");
  const awal = `${task}.${sesiId}.`;
  let n = 0;
  for (const nama of readdirSync(dirLog)) {
    const idGiliran = nama.slice(awal.length, -".mcp.json".length);
    if (!nama.startsWith(awal) || !nama.endsWith(".mcp.json") || !RE_SESI.test(idGiliran)) continue;
    const p = join(dirLog, nama);
    if (!lstatSync(p).isFile()) continue;
    unlinkSync(p);
    n++;
  }
  return n;
}
