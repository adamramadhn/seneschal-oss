import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { jalankanCli, KODE_HASIL_TAK_DIPERCAYA } from "../src/index.js";
import { BINER_PALSU, matiDalam2Detik, siapkanDir, tungguBerkas, UUID_A } from "./helpers.js";

async function cli(
  args: string[],
  env: Record<string, string | undefined> = {},
  io: { sinyal?: AbortSignal; keluar?: (t: string) => void } = {},
) {
  let keluar = "";
  let galat = "";
  const kode = await jalankanCli(args, {
    env: { PATH: process.env.PATH, SENESCHAL_CLAUDE_BIN: BINER_PALSU, ...env },
    sinyal: io.sinyal,
    keluar: io.keluar ?? ((t) => (keluar += t)),
    galat: (t) => (galat += t),
  });
  return { kode, keluar, galat };
}

describe("seneschal kerjakan", () => {
  it("giliran sukses: JSON ringkas di stdout, log JSON di stderr", async () => {
    const d = siapkanDir();
    writeFileSync(join(d.akar, "brief.md"), "sukses\nisi");
    const r = await cli([
      "kerjakan",
      "T-12",
      "--brief",
      join(d.akar, "brief.md"),
      "--log-dir",
      d.dirLog,
      "--cwd",
      d.cwd,
      "--clone",
      d.clone,
      "--session",
      UUID_A,
      "--timeout",
      "10",
    ]);
    expect(r.kode).toBe(0);
    const o = JSON.parse(r.keluar);
    expect(o).toMatchObject({
      task: "T-12",
      session_id: UUID_A,
      status: "selesai",
      kode_galat: null,
      biaya_usd: 0.0123,
      num_turns: 2,
    });
    expect(o.berkas_stream).toContain(d.dirLog);
    const log = r.galat
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(log.map((l) => l.kejadian)).toEqual(["giliran_mulai", "giliran_selesai"]);
    expect(r.galat).not.toContain("isi");
  });

  it("tanpa --session membuat UUID baru; gagal → kode keluar 1 + kode galat", async () => {
    const d = siapkanDir();
    writeFileSync(join(d.akar, "b"), "non-nol");
    const r = await cli([
      "kerjakan",
      "T-1",
      "--brief",
      join(d.akar, "b"),
      "--log-dir",
      d.dirLog,
      "--cwd",
      d.cwd,
      "--clone",
      d.clone,
    ]);
    expect(r.kode).toBe(1);
    const o = JSON.parse(r.keluar);
    expect(o.kode_galat).toBe("KELUAR_NON_NOL");
    expect(o.session_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it.each([
    ["ganda-sebelum", "HASIL_GANDA"],
    ["penulis-luar", "PENULIS_TERSISA"],
    ["sesi-beda", "SESI_TIDAK_COCOK"],
  ])(
    "%s → %s: ringkasan, subtype, biaya dan turn dari stream tak dipercaya disembunyikan",
    async (skenario, kodeGalat) => {
      const d = siapkanDir();
      writeFileSync(join(d.akar, "b"), skenario);
      const r = await cli([
        "kerjakan",
        "T-3",
        "--brief",
        join(d.akar, "b"),
        "--log-dir",
        d.dirLog,
        "--cwd",
        d.cwd,
        "--clone",
        d.clone,
        "--session",
        UUID_A,
      ]);
      try {
        expect(r.kode).toBe(1);
        const o = JSON.parse(r.keluar);
        expect(o.kode_galat).toBe(kodeGalat);
        expect(o).toMatchObject({
          ringkasan: null,
          subtype: null,
          biaya_usd: null,
          num_turns: null,
        });
        expect(r.keluar).not.toMatch(/ASLI|PALSU/);
      } finally {
        try {
          process.kill(Number(readFileSync(join(d.cwd, "penulis.pid"), "utf8")), "SIGKILL");
        } catch {}
      }
    },
  );

  it("--cwd dan --clone wajib (tanpa cwd bawaan = clone/proses induk)", async () => {
    const d = siapkanDir();
    writeFileSync(join(d.akar, "b"), "sukses");
    for (const kurang of [
      ["--clone", d.clone],
      ["--cwd", d.cwd],
    ]) {
      const r = await cli([
        "kerjakan",
        "T-3",
        "--brief",
        join(d.akar, "b"),
        "--log-dir",
        d.dirLog,
        ...kurang,
      ]);
      expect(r.kode).toBe(2);
      expect(r.keluar).toBe("");
    }
  });

  it("SIGINT/SIGTERM (AbortSignal) menghentikan giliran: DIBATALKAN, claude dan cucu mati", async () => {
    const d = siapkanDir();
    writeFileSync(join(d.akar, "b"), "dormir");
    const ac = new AbortController();
    const p = cli(
      [
        "kerjakan",
        "T-2",
        "--brief",
        join(d.akar, "b"),
        "--log-dir",
        d.dirLog,
        "--cwd",
        d.cwd,
        "--clone",
        d.clone,
      ],
      {},
      { sinyal: ac.signal },
    );
    const cucu = Number(await tungguBerkas(join(d.cwd, "cucu.pid")));
    ac.abort();
    const r = await p;
    expect(r.kode).toBe(1);
    expect(JSON.parse(r.keluar).kode_galat).toBe("DIBATALKAN");
    expect(await matiDalam2Detik(cucu)).toBe(true);
  });

  it("exception non-GalatRunner → GALAT_INTERNAL, kode keluar 1 (bukan ARGUMEN_TIDAK_VALID)", async () => {
    const d = siapkanDir();
    writeFileSync(join(d.akar, "b"), "sukses");
    const r = await cli(
      [
        "kerjakan",
        "T-2",
        "--brief",
        join(d.akar, "b"),
        "--log-dir",
        d.dirLog,
        "--cwd",
        d.cwd,
        "--clone",
        d.clone,
      ],
      {},
      {
        keluar: () => {
          throw new Error("rahasia-internal");
        },
      },
    );
    expect(r.kode).toBe(1);
    expect(r.galat).toContain("GALAT_INTERNAL");
    expect(r.galat).not.toContain("rahasia-internal");
  });

  it.each([["0"], ["-5"], ["1.5"], ["1e9"], ["abc"], [" 5"], ["99999999999"], ["86401"]])(
    "--timeout %j ditolak (kode keluar 2)",
    async (t) => {
      const d = siapkanDir();
      writeFileSync(join(d.akar, "b"), "sukses");
      const r = await cli([
        "kerjakan",
        "T-2",
        "--brief",
        join(d.akar, "b"),
        "--log-dir",
        d.dirLog,
        "--cwd",
        d.cwd,
        "--clone",
        d.clone,
        `--timeout=${t}`,
      ]);
      expect(r.kode).toBe(2);
      expect(r.galat).toContain("ARGUMEN_TIDAK_VALID");
    },
  );

  it.each([
    [["kerjakan", "T-0"]],
    [["kerjakan", "T-01"]],
    [["kerjakan", "t-1"]],
    [["kerjakan", "T-1x"]],
    [["kerjakan"]],
    [["lain", "T-1"]],
    [["kerjakan", "T-1", "--brief", "b", "--log-dir", "d", "--resume"]],
    [["kerjakan", "T-1", "--brief", "b", "--log-dir", "d", "--session", "bukan-uuid"]],
    [["kerjakan", "T-1", "--brief", "b", "--log-dir", "d", "--effort", "ultra"]],
    [["kerjakan", "T-1", "--brief", "/tidak/ada", "--log-dir", "d"]],
  ])("salah pakai %j → kode keluar 2, tanpa stdout", async (args) => {
    const r = await cli(args);
    expect(r.kode).toBe(2);
    expect(r.keluar).toBe("");
    expect(r.galat).toContain("ARGUMEN_TIDAK_VALID");
  });
});

describe("kode hasil tak dipercaya (review #82 S3)", () => {
  it("STREAM_TERPOTONG ikut disembunyikan seperti HASIL_GANDA", () => {
    expect([...KODE_HASIL_TAK_DIPERCAYA]).toEqual([
      "SESI_TIDAK_COCOK",
      "PENULIS_TERSISA",
      "HASIL_GANDA",
      "STREAM_TERPOTONG",
    ]);
    expect(Object.isFrozen(KODE_HASIL_TAK_DIPERCAYA)).toBe(true);
  });
});
