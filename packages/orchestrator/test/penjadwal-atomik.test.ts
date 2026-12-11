import { constants } from "node:fs";
import { describe, expect, it, vi } from "vitest";

// Bungkus fs (tetap memanggil aslinya) agar urutan dan flag pemanggilan bisa diperiksa.
vi.mock("node:fs", async (asli) => {
  const a = await asli<typeof import("node:fs")>();
  return {
    ...a,
    openSync: vi.fn(a.openSync),
    fsyncSync: vi.fn(a.fsyncSync),
    renameSync: vi.fn(a.renameSync),
  };
});

import { fsyncSync, openSync, renameSync } from "node:fs";
import { bacaAman, tulisAtomik } from "../src/index.js";
import { dirSementara, pasangBersih } from "./penjadwal-bantu.js";

pasangBersih();

describe("tulisAtomik: syarat durabilitas dan keamanan (terukur lewat fs)", () => {
  it("tmp dibuka O_CREAT|O_EXCL|O_NOFOLLOW 0600; fsync berkas → rename → fsync direktori", () => {
    const d = dirSementara();
    vi.mocked(openSync).mockClear();
    vi.mocked(fsyncSync).mockClear();
    vi.mocked(renameSync).mockClear();
    tulisAtomik(d, "x.json", "{}\n");

    const buka = vi.mocked(openSync).mock;
    const iTmp = buka.calls.findIndex(
      ([p]) => String(p).includes(".x.json.") && String(p).endsWith(".tmp"),
    );
    expect(iTmp).toBeGreaterThanOrEqual(0);
    const [pathTmp, flagTmp, modeTmp] = buka.calls[iTmp] as [string, number, number];
    const wajib = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
    expect(flagTmp & wajib).toBe(wajib);
    expect(modeTmp).toBe(0o600);
    expect(pathTmp.startsWith(`${d}/`)).toBe(true); // direktori yang sama dengan target

    const iDir = buka.calls.findIndex(([p]) => p === d);
    expect(iDir).toBeGreaterThanOrEqual(0);
    expect((buka.calls[iDir]?.[1] as number) & constants.O_DIRECTORY).toBe(constants.O_DIRECTORY);

    const fdTmp = buka.results[iTmp]?.value;
    const fdDir = buka.results[iDir]?.value;
    const fs = vi.mocked(fsyncSync).mock;
    // fd dipakai ulang oleh kernel (tmp ditutup sebelum direktori dibuka): cocokkan dari depan/belakang.
    const urutFsyncTmp = fs.invocationCallOrder[fs.calls.findIndex(([fd]) => fd === fdTmp)];
    const urutFsyncDir = fs.invocationCallOrder[fs.calls.findLastIndex(([fd]) => fd === fdDir)];
    const urutRename = vi.mocked(renameSync).mock.invocationCallOrder[0];
    expect(urutFsyncTmp).toBeDefined();
    expect(urutFsyncDir).toBeDefined();
    expect(urutRename).toBeDefined();
    expect(urutFsyncTmp as number).toBeLessThan(urutRename as number);
    expect(urutRename as number).toBeLessThan(urutFsyncDir as number);
    expect(vi.mocked(renameSync).mock.calls[0]).toEqual([pathTmp, `${d}/x.json`]);
  });

  it("baca membuka dengan O_NOFOLLOW", () => {
    const d = dirSementara();
    tulisAtomik(d, "x.json", "{}");
    vi.mocked(openSync).mockClear();
    expect(bacaAman(d, "x.json").jenis).toBe("ada");
    const panggil = vi.mocked(openSync).mock.calls.find(([p]) => p === `${d}/x.json`);
    expect((panggil?.[1] as number) & constants.O_NOFOLLOW).toBe(constants.O_NOFOLLOW);
  });
});
