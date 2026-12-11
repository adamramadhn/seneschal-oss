import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll } from "vitest";
import { kerjakanGiliran, type OpsiGiliran } from "../src/index.js";

export const BINER_PALSU = join(dirname(fileURLToPath(import.meta.url)), "claude-palsu.mjs");
export const UUID_A = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";

/** Direktori siapkanDir() berkas tes ini; dibersihkan (beserta proses palsu yang tertinggal) di afterAll. */
const dibuat: string[] = [];
afterAll(() => {
  for (const akar of dibuat.splice(0)) {
    bunuhSisa(akar);
    rmSync(akar, { recursive: true, force: true });
  }
});

/**
 * Bunuh proses yang dicatat biner palsu (pemimpin/cucu/penulis) bila masih hidup DAN cwd-nya masih di dalam
 * `akar` (pid yang sudah dipakai ulang proses lain tidak tersentuh).
 */
function bunuhSisa(akar: string) {
  for (const f of ["pemimpin.pid", "cucu.pid", "penulis.pid"]) {
    const p = join(akar, "kerja", f);
    if (!existsSync(p)) continue;
    const pid = Number(readFileSync(p, "utf8"));
    if (!Number.isInteger(pid) || pid <= 1) continue;
    try {
      if (!readlinkSync(`/proc/${pid}/cwd`).startsWith(akar)) continue;
      process.kill(pid, "SIGKILL");
    } catch {
      // sudah mati atau bukan milik kita
    }
  }
}

export function siapkanDir() {
  const akar = mkdtempSync(join(tmpdir(), "seneschal-orch-"));
  dibuat.push(akar);
  const dirLog = join(akar, "log");
  const cwd = join(akar, "kerja");
  const clone = join(akar, "clone");
  mkdirSync(dirLog, { mode: 0o700 });
  mkdirSync(cwd);
  mkdirSync(clone);
  return { akar, dirLog, cwd, clone };
}

/** Jalankan satu giliran dengan biner palsu; `skenario` menjadi prompt. */
export function giliran(
  skenario: string,
  d: ReturnType<typeof siapkanDir>,
  o: Partial<OpsiGiliran> = {},
) {
  return kerjakanGiliran({
    task: "T-7",
    brief: `${skenario}\nisi brief`,
    cwdNetral: d.cwd,
    clone: d.clone,
    dirLog: d.dirLog,
    model: "sonnet",
    effort: "medium",
    alatDiizinkan: ["Read", "Grep"],
    sesiId: UUID_A,
    lanjut: false,
    batasWaktuDetik: 10,
    biner: BINER_PALSU,
    ...o,
  });
}

export const bacaEcho = (d: { cwd: string }) =>
  JSON.parse(readFileSync(join(d.cwd, "echo.json"), "utf8")) as {
    argv: string[];
    stdin: string;
    env: Record<string, string>;
    cwd: string;
  };

/** Tunggu berkas muncul (mis. pid cucu) tanpa bergantung pada waktu tetap. */
export async function tungguBerkas(path: string, maksMs = 5000): Promise<string> {
  for (const akhir = Date.now() + maksMs; Date.now() < akhir; ) {
    if (existsSync(path)) {
      const isi = readFileSync(path, "utf8");
      if (isi) return isi;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`berkas tidak muncul: ${path}`);
}

/** Proses dianggap mati bila hilang atau zombie (belum di-reap); sinyal diantar asinkron, jadi poll. */
export async function matiDalam2Detik(pid: number, maksMs = 2000): Promise<boolean> {
  for (let i = 0; i < maksMs / 50; i++) {
    try {
      if (readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /, "")[0] === "Z") return true;
    } catch {
      return true;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}
