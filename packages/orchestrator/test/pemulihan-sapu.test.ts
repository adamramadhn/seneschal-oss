import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { KendaliJeda, sapuConfigMcpYatim, sapuTmpStatus } from "../src/index.js";
import { UUID_A } from "./helpers.js";
import { dirSementara, hapusDirSementara } from "./sementara.js";

// biome-ignore lint/suspicious/noExplicitAny: masukan rusak
type Apa = any;

const LAIN = "11111111-1111-4111-8111-111111111111";
const dir = () => dirSementara("seneschal-sapu-");

afterAll(hapusDirSementara);

describe("sapuConfigMcpYatim (Q4): config MCP giliran yang crash", () => {
  it("menghapus config sesi yang tak hidup; sesi hidup, pola lain, symlink, direktori dibiarkan", () => {
    const d = dir();
    const luar = join(dir(), "milik-daemon.json");
    writeFileSync(luar, "{}");
    const berkas = {
      yatim: `T-12.${UUID_A}.lx2-ab12.mcp.json`,
      yatimP: `P-3.${UUID_A}.g1.mcp.json`,
      hidup: `T-12.${LAIN}.g2.mcp.json`,
      configDaemon: "mcp.json",
      stream: `T-12.${UUID_A}.g1.stream.jsonl`,
      uuidBesar: `T-12.${UUID_A.toUpperCase()}.g1.mcp.json`,
      taskNol: `T-0.${UUID_A}.g1.mcp.json`,
      bukanUuid: `T-12.${"0".repeat(36)}.g1.mcp.json`,
    };
    for (const n of Object.values(berkas)) writeFileSync(join(d, n), "{}");
    symlinkSync(luar, join(d, `T-13.${UUID_A}.s.mcp.json`));
    mkdirSync(join(d, `T-14.${UUID_A}.d.mcp.json`));
    expect(sapuConfigMcpYatim(d, new Set([LAIN]))).toBe(2);
    const sisa = readdirSync(d).sort();
    expect(sisa).not.toContain(berkas.yatim);
    expect(sisa).not.toContain(berkas.yatimP);
    for (const n of [
      berkas.hidup,
      berkas.configDaemon,
      berkas.stream,
      berkas.uuidBesar,
      berkas.taskNol,
      berkas.bukanUuid,
    ])
      expect(sisa).toContain(n);
    expect(sisa).toContain(`T-13.${UUID_A}.s.mcp.json`);
    expect(sisa).toContain(`T-14.${UUID_A}.d.mcp.json`);
    expect(existsSync(luar)).toBe(true);
  });

  it.each([
    ["dirLog tak ada", () => join(dir(), "tidak-ada"), new Set<string>()],
    [
      "dirLog berkas",
      () => {
        const p = join(dir(), "f");
        writeFileSync(p, "");
        return p;
      },
      new Set<string>(),
    ],
    ["sesiHidup bukan Set", dir, [UUID_A]],
  ] as [string, () => string, Apa][])("%s → ARGUMEN_TIDAK_VALID", (_, d, hidup) => {
    expect(() => sapuConfigMcpYatim(d(), hidup)).toThrow(
      expect.objectContaining({ kode: "ARGUMEN_TIDAK_VALID" }),
    );
  });
});

describe("sapuTmpStatus (U2): sisa `.tmp` tulis atomik", () => {
  const tua = (p: string, detik: number) => {
    const t = (Date.now() - detik * 1000) / 1000;
    utimesSync(p, t, t);
  };

  it("hanya tmp berpola yang lebih tua dari umurMin; status asli & tmp baru dibiarkan", () => {
    const d = dir();
    new KendaliJeda(d).jeda();
    const lama = join(d, ".jeda.json.4242.0123456789ab.tmp");
    const baru = join(d, ".harian.json.77.abcdefabcdef.tmp");
    const asing = join(d, ".jeda.json.4242.xyz.tmp");
    for (const p of [lama, baru, asing]) writeFileSync(p, "x", { mode: 0o600 });
    tua(lama, 120);
    tua(asing, 120);
    symlinkSync(join(dir(), "luar"), join(d, ".harian.json.1.0123456789ab.tmp"));
    expect(sapuTmpStatus(d)).toBe(1);
    expect(existsSync(lama)).toBe(false);
    expect(existsSync(baru)).toBe(true);
    expect(existsSync(asing)).toBe(true);
    expect(new KendaliJeda(d).baca()).toMatchObject({ terjeda: true });
    // Jam pemanggil menentukan umur: 2 menit kemudian tmp "baru" ikut tersapu.
    expect(sapuTmpStatus(d, { jam: () => Date.now() + 120_000 })).toBe(1);
    expect(existsSync(baru)).toBe(false);
  });

  it.each([
    ["umurMin < 1 dtk", { umurMinMs: 10 }],
    ["umurMin NaN", { umurMinMs: Number.NaN }],
  ])("%s → ARGUMEN_TIDAK_VALID", (_, o) => {
    expect(() => sapuTmpStatus(dir(), o)).toThrow(
      expect.objectContaining({ kode: "ARGUMEN_TIDAK_VALID" }),
    );
  });

  it("direktori status longgar → ditolak (tak menyapu di direktori asing)", () => {
    const d = dir();
    chmodSync(d, 0o755);
    expect(() => sapuTmpStatus(d)).toThrow();
  });
});
