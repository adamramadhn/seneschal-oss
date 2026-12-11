import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BINER_PALSU, matiDalam2Detik, siapkanDir, tungguBerkas } from "./helpers.js";

const PAKET = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Jalankan bin sungguhan (lewat tsx) sebagai proses terpisah supaya sinyal OS nyata bisa dikirim. */
function jalankanBin(skenario: string, d: ReturnType<typeof siapkanDir>) {
  writeFileSync(join(d.akar, "b"), skenario);
  const anak = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      join(PAKET, "src/bin/seneschal.ts"),
      "kerjakan",
      "T-5",
      "--brief",
      join(d.akar, "b"),
      "--log-dir",
      d.dirLog,
      "--cwd",
      d.cwd,
      "--clone",
      d.clone,
      "--timeout",
      "60",
    ],
    {
      cwd: PAKET,
      env: { PATH: process.env.PATH, SENESCHAL_CLAUDE_BIN: BINER_PALSU },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let keluar = "";
  anak.stdout.on("data", (c) => (keluar += c));
  const selesai = new Promise<{ kode: number | null; keluar: string }>((r) =>
    anak.on("close", (kode) => r({ kode, keluar })),
  );
  return { anak, selesai };
}

describe("bin seneschal: sinyal OS nyata", () => {
  it("SIGHUP → DIBATALKAN, claude dan cucu mati", async () => {
    const d = siapkanDir();
    const { anak, selesai } = jalankanBin("dormir", d);
    const cucu = Number(await tungguBerkas(join(d.cwd, "cucu.pid")));
    anak.kill("SIGHUP");
    const h = await selesai;
    expect(h.kode).toBe(1);
    expect(JSON.parse(h.keluar).kode_galat).toBe("DIBATALKAN");
    expect(await matiDalam2Detik(cucu)).toBe(true);
  }, 30000);

  it("sinyal kedua saat pemimpin mengabaikan SIGTERM → SIGKILL grup sinkron lalu keluar", async () => {
    const d = siapkanDir();
    const { anak, selesai } = jalankanBin("bandel", d);
    const pemimpin = Number(await tungguBerkas(join(d.cwd, "pemimpin.pid")));
    await tungguBerkas(join(d.cwd, "cucu.pid"));
    anak.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 500));
    expect(await matiDalam2Detik(pemimpin, 100)).toBe(false); // masih menunggu tenggang 5 dtk
    anak.kill("SIGTERM");
    const h = await selesai;
    expect(h.kode).toBe(1);
    // Kontrak keluaran: satu baris JSON berkode galat juga pada jalur sinyal kedua (M5a3).
    expect(JSON.parse(h.keluar.trim().split("\n").at(-1) as string)).toEqual({
      status: "gagal",
      kode_galat: "DIBATALKAN",
      paksa: true,
    });
    expect(await matiDalam2Detik(pemimpin)).toBe(true);
    expect(await matiDalam2Detik(Number(await tungguBerkas(join(d.cwd, "cucu.pid"))))).toBe(true);
  }, 30000);
});
