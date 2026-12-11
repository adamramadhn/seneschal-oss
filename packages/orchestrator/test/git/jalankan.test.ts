import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  envGit,
  GalatGit,
  gitOk,
  jalankanGit,
  jalankanProses,
  keGalatGit,
  konfigGit,
  opsiKonfigGit,
} from "../../src/index.js";
import { dirBaru, g } from "./helpers.js";

const k = konfigGit({ batasWaktuMs: 10_000 });

describe("env dan konfigurasi git tetap (N3a, L8)", () => {
  afterEach(() => {
    delete process.env.GITHUB_TOKEN;
  });

  it("env = allowlist tetap; process.env (token) tidak diwarisi", () => {
    process.env.GITHUB_TOKEN = "rahasia";
    const env = envGit(k);
    expect(env).toMatchObject({
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_LFS_SKIP_SMUDGE: "1",
      GIT_TERMINAL_PROMPT: "0",
    });
    expect(Object.keys(env).sort()).not.toContain("GITHUB_TOKEN");
    expect(JSON.stringify(env)).not.toContain("rahasia");
    expect(env.HOME).toBeUndefined();
  });

  it("-c tetap: hooksPath kosong, helper kredensial dikosongkan, batas mmap pack sesuai memori", () => {
    const c = opsiKonfigGit(konfigGit({ batasMemoriMb: 512 }));
    expect(c).toContain("core.hooksPath=/dev/null");
    expect(c).toContain("credential.helper=");
    expect(c).toContain("core.packedGitLimit=128m");
    expect(c).toContain("core.packedGitWindowSize=16m");
    expect(c).toContain("pack.windowMemory=32m");
    expect(c.some((x) => x.startsWith("credential.https://"))).toBe(false);
  });

  it("helper kredensial hanya dicakup ke https://github.com", () => {
    const c = opsiKonfigGit(konfigGit({ helperKredensial: "!f() { :; }; f" }));
    expect(c).toContain("credential.https://github.com.helper=!f() { :; }; f");
  });
});

describe("jalankanGit", () => {
  it("hook dari repo tidak berjalan (core.hooksPath=/dev/null)", async () => {
    const d = dirBaru();
    const repo = join(d, "r.git");
    g(d, "init", "-q", "-b", "main", "--bare", repo);
    const hook = join(repo, "hooks/reference-transaction");
    const pasang = (tanda: string) => {
      writeFileSync(hook, `#!/bin/sh\ntouch ${tanda}\n`);
      chmodSync(hook, 0o755);
    };
    mkdirSync(join(repo, "hooks"), { recursive: true });
    pasang(join(d, "kontrol"));
    g(repo, "symbolic-ref", "HEAD", "refs/heads/x"); // kontrol: git biasa MEMANGGIL hook
    expect(existsSync(join(d, "kontrol"))).toBe(true);
    pasang(join(d, "daemon"));
    await gitOk(k, ["symbolic-ref", "HEAD", "refs/heads/z"], "GIT_GAGAL", { gitDir: repo });
    expect(existsSync(join(d, "daemon"))).toBe(false);
  });

  it("batas waktu membunuh grup proses → GIT_BATAS_WAKTU", async () => {
    const t0 = Date.now();
    await expect(
      jalankanGit(k, ["-c", "alias.tidur=!sleep 30", "tidur"], { batasWaktuMs: 200 }),
    ).rejects.toMatchObject({ kode: "GIT_BATAS_WAKTU" });
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("batas keluaran → GIT_KELUARAN_TERLALU_BESAR", async () => {
    await expect(
      jalankanGit(k, ["-c", "alias.banjir=!yes", "banjir"], { batasKeluaranByte: 4096 }),
    ).rejects.toMatchObject({ kode: "GIT_KELUARAN_TERLALU_BESAR" });
  });

  it("biner tak ada → GIT_GAGAL; keluar non-nol dilaporkan ke gitOk dengan kode yang diminta", async () => {
    await expect(
      jalankanGit({ ...k, git: "/tidak/ada", prlimit: null }, ["--version"]),
    ).rejects.toBeInstanceOf(GalatGit);
    await expect(gitOk(k, ["tidak-ada-subperintah"], "BUNDLE_RUSAK")).rejects.toMatchObject({
      kode: "BUNDLE_RUSAK",
    });
  });

  it.skipIf(!konfigGit().prlimit)("RLIMIT_AS diterapkan lewat prlimit", async () => {
    expect((await jalankanGit(k, ["--version"])).kode).toBe(0);
    const h = await jalankanGit(konfigGit({ batasMemoriMb: 4 }), ["--version"]);
    expect(h.kode).not.toBe(0); // 4 MB tak cukup untuk memuat git → batas terbukti berlaku
  });
});

describe("konfigurasi dan proses anak (perbaikan review)", () => {
  it("nilai undefined eksplisit tidak menimpa bawaan", () => {
    const c = konfigGit({ prlimit: undefined, batasWaktuMs: undefined, batasMemoriMb: undefined });
    expect(c.batasWaktuMs).toBe(60_000);
    expect(c.batasMemoriMb).toBe(1024);
    expect(c.prlimit).toBe(konfigGit().prlimit);
  });

  it("tanpa prlimit semua git ditolak (BATAS_MEMORI_TIDAK_ADA); opt-out eksplisit berjalan", async () => {
    const tanpa = { ...k, prlimit: null };
    await expect(jalankanGit(tanpa, ["--version"])).rejects.toMatchObject({
      kode: "BATAS_MEMORI_TIDAK_ADA",
    });
    const h = await jalankanGit({ ...tanpa, tanpaBatasMemoriHanyaTes: true }, ["--version"]);
    expect(h.kode).toBe(0);
  });

  it("proses anak benar-benar tidak mewarisi process.env (env dicetak oleh anak)", async () => {
    process.env.GITHUB_TOKEN = "rahasia-xyz";
    process.env.HOME = process.env.HOME ?? "/tmp";
    try {
      const h = await jalankanGit(k, ["-c", "alias.cetak=!env", "cetak"]);
      expect(h.stdout).not.toContain("rahasia-xyz");
      expect(h.stdout).not.toContain("GITHUB_TOKEN");
      expect(h.stdout).not.toMatch(/^HOME=/m);
      expect(h.stdout).toMatch(/^GIT_CONFIG_NOSYSTEM=1$/m);
      expect(h.stdout).toMatch(/^GIT_NO_REPLACE_OBJECTS=1$/m);
    } finally {
      delete process.env.GITHUB_TOKEN;
    }
  });

  it("NUL di argumen → GIT_GAGAL tanpa memuat argumen di pesan", async () => {
    const e = await jalankanGit(k, ["rahasia\0x"]).catch((x) => x);
    expect(e).toBeInstanceOf(GalatGit);
    expect(e.kode).toBe("GIT_GAGAL");
    expect(`${e.message}${e.detail}`).not.toContain("rahasia");
    const mentah = keGalatGit(new TypeError("memuat argv rahasia"));
    expect(mentah).toMatchObject({ kode: "GIT_GAGAL", detail: "TypeError", message: "GIT_GAGAL" });
  });

  it("ekorByte: tepat di batas tidak dipotong; lebih satu byte dipotong ke EKOR", async () => {
    const env = { PATH: k.path };
    const jalan = (n: number) =>
      jalankanProses("/bin/sh", ["-c", `head -c ${n} /dev/zero | tr '\\0' a; printf Z`], env, k, {
        ekorByte: 100,
      });
    const pas = await jalan(99); // 99 'a' + 'Z' = 100 byte
    expect(pas).toMatchObject({ terpotong: false });
    expect(pas.stdout).toBe(`${"a".repeat(99)}Z`);
    const lebih = await jalan(5000);
    expect(lebih.terpotong).toBe(true);
    expect(lebih.stdout).toBe(`${"a".repeat(99)}Z`); // ekor persis 100 byte, akhirnya terjaga
  });
});
