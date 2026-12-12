// Wrapper sesi Seneschal (MS1a, §4.2): ExecStart unit seneschal-sesi-<slot>@<id>.service, di bawah
// tini (PID 1). Berjalan sebagai seneschal-agent-<slot> DI DALAM sandbox. Memvalidasi parameter dari
// siap/ (salinan root helper pra; masuk/ milik daemon tak di-bind), membersihkan CLAUDE_CONFIG_DIR,
// memastikan berkas pengendali read-only,
// lalu exec biner claude ter-pin. Argumen: <slot> <id> (dari %j %i unit, milik root).
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  bacaBerkas,
  bangunArgv,
  bangunEnv,
  berkasBiasa,
  CONFIG_RO,
  GalatSesi,
  isiMcpSesi,
  JALUR,
  JENIS_PROBE,
  MAKS,
  mountDi,
  PROMPT_PROBE,
  pohonSesi,
  rencanaBersih,
  validasiParameter,
  validasiSlotId,
} from "./sesi-lib.mjs";

/** stdin claude = prompt (bukan argv). Nilai hanya lewat parameter posisi; skrip tetap. */
const SKRIP_EXEC = 'b=$1; p=$2; shift 2; exec "$b" "$@" <"$p"';

/** Hapus entri CLAUDE_CONFIG_DIR di luar allowlist (berjalan sebagai uid sesi: tak ada eskalasi). */
export function bersihkanConfig(config) {
  const entri = readdirSync(config, { withFileTypes: true }).map((e) => ({
    nama: e.name,
    dir: e.isDirectory(),
  }));
  for (const nama of rencanaBersih(entri))
    rmSync(`${config}/${nama}`, { recursive: true, force: true });
}

/**
 * siap dan berkas pengendali config harus mount read-only (bind dari unit), bukan berkas biasa. masuk/ milik
 * daemon TIDAK di-bind sama sekali (S-1 review #56): semua masukan datang lewat salinan root di siap/.
 */
export function periksaBindRo(mountinfo, pohon) {
  if (mountDi(mountinfo, pohon.masuk)) throw new GalatSesi("MASUK_TERPASANG");
  const titikRo = [pohon.siap, ...CONFIG_RO.map((n) => `${pohon.config}/${n}`)];
  for (const titik of titikRo) {
    if (!mountDi(mountinfo, titik)?.opsi.includes("ro")) throw new GalatSesi("BIND_RO_HILANG");
  }
  // deps (opsional, `-` di unit: tanpa tautan pra = tak terpasang): bila terpasang harus read-only.
  const deps = mountDi(mountinfo, pohon.deps);
  if (deps && !deps.opsi.includes("ro")) throw new GalatSesi("BIND_RO_HILANG");
  // kerja/keluar/config (sumber akar/<slot>/<id> buatan helper pra): wajib terpasang sebagai bind tulis.
  for (const titik of [pohon.kerja, pohon.keluar, pohon.config]) {
    const m = mountDi(mountinfo, titik);
    if (!m || m.opsi.includes("ro")) throw new GalatSesi("BIND_HILANG");
  }
}

/**
 * Siapkan exec: kembalikan {berkas, argv, env} atau null bila sesi ditandai akhir (helper pasca
 * menghapus pohonnya). `o` = {spool, mountinfo, uid, uidRoot (pemilik wajib siap/*)} agar bisa
 * diuji tanpa sandbox.
 */
export function siapkan(slot, id, o) {
  validasiSlotId(slot, id);
  if (o.uid === 0) throw new GalatSesi("ROOT_DITOLAK");
  const pohon = pohonSesi(o.spool, id);
  // Semua masukan dari siap/ (salinan root helper pra; S-1): penanda akhir dan parameter juga.
  const milikRoot = (nama) => {
    const st = berkasBiasa(`${pohon.siap}/${nama}`);
    return st && st.uid === o.uidRoot && st.nlink === 1 ? st : null;
  };
  if (milikRoot("akhir")) return null;
  if (!milikRoot("parameter.json")) throw new GalatSesi("PARAMETER_TIDAK_VALID");
  const param = validasiParameter(
    bacaBerkas(`${pohon.siap}/parameter.json`, MAKS.parameter, "PARAMETER_TIDAK_VALID").toString(
      "utf8",
    ),
    slot,
    id,
  );
  // L6: prompt dan config MCP hanya dari siap/ (milik root, dibuat helper pra), bukan dari masuk/ milik
  // daemon: sh membuka prompt dengan mengikuti symlink dan claude menjalankan perintah di config MCP.
  for (const [nama, maks, kode] of [
    ["prompt.txt", MAKS.prompt, "PROMPT_TIDAK_VALID"],
    ["mcp.json", MAKS.parameter, "MCP_TIDAK_VALID"],
  ]) {
    const st = berkasBiasa(`${pohon.siap}/${nama}`);
    if (!st || st.uid !== o.uidRoot || st.nlink !== 1) throw new GalatSesi(kode);
    bacaBerkas(`${pohon.siap}/${nama}`, maks, kode);
  }
  // Lapis kedua: config MCP harus persis salah satu keluaran templat (shim jembatan atau kosong).
  const mcp = bacaBerkas(`${pohon.siap}/mcp.json`, MAKS.parameter, "MCP_TIDAK_VALID").toString(
    "utf8",
  );
  if (mcp !== isiMcpSesi(slot, pohon, true) && mcp !== isiMcpSesi(slot, pohon, false)) {
    throw new GalatSesi("MCP_TIDAK_VALID");
  }
  // Probe kuota: prompt WAJIB persis konstanta root (daemon hanya menyalinnya ke masuk/; yang berlaku = kode ini).
  if (
    param.jenis === JENIS_PROBE &&
    bacaBerkas(`${pohon.siap}/prompt.txt`, MAKS.prompt, "PROMPT_TIDAK_VALID").toString("utf8") !==
      PROMPT_PROBE
  )
    throw new GalatSesi("PROMPT_TIDAK_VALID");
  periksaBindRo(o.mountinfo, pohon);
  bersihkanConfig(pohon.config);
  return {
    berkas: "/bin/sh",
    argv: [
      "sh",
      "-c",
      SKRIP_EXEC,
      "sh",
      JALUR.claude,
      `${pohon.siap}/prompt.txt`,
      ...bangunArgv(param, pohon, id),
    ],
    env: bangunEnv(slot, pohon),
  };
}

function utama() {
  try {
    const arg = process.argv.slice(2);
    if (arg.length !== 2) throw new GalatSesi("ARGUMEN_TIDAK_VALID");
    const [slot, id] = arg;
    validasiSlotId(slot, id);
    const rencana = siapkan(slot, id, {
      spool: JALUR.spool,
      mountinfo: readFileSync("/proc/self/mountinfo", "utf8"),
      uid: process.getuid(),
      uidRoot: 0,
    });
    if (rencana === null) process.exit(0);
    if (typeof process.execve !== "function") throw new GalatSesi("EXECVE_TIDAK_ADA");
    process.execve(rencana.berkas, rencana.argv, rencana.env);
  } catch (e) {
    const kode = e instanceof GalatSesi ? e.kode : "GALAT_INTERNAL";
    process.stderr.write(`${JSON.stringify({ wrapper: kode, errno: e?.code ?? null })}\n`);
    process.exit(2);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) utama();
