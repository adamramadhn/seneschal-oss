import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { EFFORT, type Effort, RE_UUID } from "./argumen.js";
import { jalankanDaemonCli } from "./daemon/masuk.js";
import { perakitanProduksi } from "./daemon/perakitan.js";
import { GalatRunner } from "./galat.js";
import { jalankanKendali, PERINTAH_KENDALI } from "./penjadwal/cli.js";
import { kerjakanGiliran, RE_TASK } from "./runner.js";

const OPSI = {
  brief: { type: "string" },
  cwd: { type: "string" },
  clone: { type: "string" },
  "mcp-config": { type: "string" },
  "log-dir": { type: "string" },
  model: { type: "string", default: "sonnet" },
  effort: { type: "string", default: "medium" },
  "allowed-tools": { type: "string", default: "Read,Glob,Grep" },
  timeout: { type: "string", default: "3600" },
  session: { type: "string" },
  resume: { type: "boolean", default: false },
} as const;

const BANTUAN = `pemakaian: seneschal kerjakan T-<n> --brief <berkas> --log-dir <dir> --cwd <dir netral> --clone <dir>
  [--mcp-config <berkas milik daemon>] [--model <m>] [--effort <e>] [--allowed-tools <a,b>] [--timeout <detik>] [--session <uuid> [--resume]]`;

/**
 * Kode yang membuat `result` stream tak dipercaya: CLI menyembunyikan `subtype`/`ringkasan`/biaya/turn.
 * `STREAM_TERPOTONG`: result yang terbaca bisa palsu (result asli sesudah titik potong; review #82 S3).
 */
export const KODE_HASIL_TAK_DIPERCAYA = Object.freeze([
  "SESI_TIDAK_COCOK",
  "PENULIS_TERSISA",
  "HASIL_GANDA",
  "STREAM_TERPOTONG",
] as const);

export interface IoCli {
  env: Readonly<Record<string, string | undefined>>;
  keluar(teks: string): void;
  galat(teks: string): void;
  /** Abort (mis. SIGINT/SIGTERM ke CLI) → giliran dihentikan bersama grup prosesnya. */
  sinyal?: AbortSignal;
  /** Sinyal kedua → SIGKILL grup seketika. */
  sinyalPaksa?: AbortSignal;
}

/** Mengembalikan kode keluar proses: 0 selesai, 1 giliran gagal, 2 salah pakai. */
export async function jalankanCli(argv: readonly string[], io: IoCli): Promise<number> {
  // M5a2→M5b: titik masuk daemon (`seneschal.service`); sinyal pertama = henti bersih.
  if (argv[0] === "daemon") return jalankanDaemonCli(argv.slice(1), io, perakitanProduksi());
  const kendali = PERINTAH_KENDALI.find((p) => p === argv[0]);
  if (kendali) return jalankanKendali(kendali, argv.slice(1), io); // M5a1: jeda/lanjut/status/reset
  try {
    let urai: ReturnType<typeof parseArgs<{ options: typeof OPSI; allowPositionals: true }>>;
    try {
      urai = parseArgs({ args: [...argv], allowPositionals: true, options: OPSI });
    } catch {
      throw new GalatRunner("ARGUMEN_TIDAK_VALID", "opsi tidak dikenal atau tidak lengkap");
    }
    const { values: v, positionals: p } = urai;
    const [perintah, task, ...sisa] = p;
    if (perintah !== "kerjakan" || sisa.length > 0 || !task || !RE_TASK.test(task)) {
      throw new GalatRunner("ARGUMEN_TIDAK_VALID", "perintah/id task tidak valid");
    }
    if (!v.brief || !v["log-dir"] || !v.cwd || !v.clone) {
      throw new GalatRunner("ARGUMEN_TIDAK_VALID", "--brief, --log-dir, --cwd, --clone wajib");
    }
    const sesi = v.session?.toLowerCase();
    if (sesi !== undefined && !RE_UUID.test(sesi))
      throw new GalatRunner("ARGUMEN_TIDAK_VALID", "--session bukan UUID");
    if (v.resume && sesi === undefined)
      throw new GalatRunner("ARGUMEN_TIDAK_VALID", "--resume butuh --session");
    if (!EFFORT.includes(v.effort as Effort))
      throw new GalatRunner("ARGUMEN_TIDAK_VALID", "effort tidak valid");
    if (!/^[1-9][0-9]*$/.test(v.timeout)) {
      throw new GalatRunner("ARGUMEN_TIDAK_VALID", "--timeout harus bilangan bulat detik > 0");
    }
    let brief: string;
    try {
      brief = readFileSync(v.brief, "utf8");
    } catch {
      throw new GalatRunner("ARGUMEN_TIDAK_VALID", "berkas brief tidak terbaca");
    }
    const sesiId = sesi ?? randomUUID();
    const h = await kerjakanGiliran({
      task,
      brief,
      cwdNetral: v.cwd,
      clone: v.clone,
      mcpConfig: v["mcp-config"],
      dirLog: v["log-dir"],
      model: v.model,
      effort: v.effort as Effort,
      alatDiizinkan: v["allowed-tools"].split(","),
      sesiId,
      lanjut: v.resume,
      batasWaktuDetik: Number(v.timeout),
      claudeConfigDir: io.env.CLAUDE_CONFIG_DIR,
      envSumber: io.env,
      sinyal: io.sinyal,
      sinyalPaksa: io.sinyalPaksa,
      catat: (e) => io.galat(`${JSON.stringify({ waktu: new Date().toISOString(), ...e })}\n`),
    });
    // Hanya field ringkas; teks stream mentah tidak pernah diteruskan.
    const dipercaya = !(KODE_HASIL_TAK_DIPERCAYA as readonly string[]).includes(h.kode ?? "");
    const hasil = dipercaya ? h.stream?.hasil : undefined;
    io.keluar(
      `${JSON.stringify({
        task: h.task,
        session_id: h.sessionId,
        status: h.status,
        kode_galat: h.kode ?? null,
        biaya_usd: hasil?.biayaUsd ?? null,
        subtype: hasil?.subtype ?? null,
        num_turns: hasil?.numTurns ?? null,
        durasi_ms: h.durasiMs,
        ringkasan: hasil?.hasil?.slice(0, 500) ?? null,
        berkas_stream: h.berkasStream,
        berkas_stderr: h.berkasStderr,
      })}\n`,
    );
    return h.status === "selesai" ? 0 : 1;
  } catch (e) {
    // Non-GalatRunner = bug/galat tak terduga: kode internal tetap, tanpa membocorkan pesan mentah.
    const kode = e instanceof GalatRunner ? e.kode : "GALAT_INTERNAL";
    const pesan = e instanceof GalatRunner ? e.message : "galat internal";
    io.galat(`${JSON.stringify({ kode_galat: kode, pesan })}\n${BANTUAN}\n`);
    return kode === "ARGUMEN_TIDAK_VALID" ? 2 : 1;
  }
}
