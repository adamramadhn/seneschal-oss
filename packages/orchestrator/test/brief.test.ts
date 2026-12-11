import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { bacaBriefDariMirror, ENV_GIT, GalatRunner } from "../src/index.js";

const AUTOR = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      ...AUTOR,
    },
  });

let akar: string;
let mirror: string;
let sha: string;
const REF = "refs/heads/main";

beforeAll(() => {
  akar = mkdtempSync(join(tmpdir(), "seneschal-brief-"));
  const kerja = join(akar, "kerja");
  mkdirSync(join(kerja, "docs"), { recursive: true });
  git(kerja, "init", "-q", "-b", "main");
  writeFileSync(join(kerja, "README.md"), "# Aturan repo\nJangan deploy.\n");
  writeFileSync(join(kerja, "docs/AGENTS.md"), "aturan agen\n");
  writeFileSync(join(kerja, "BESAR.md"), "x".repeat(300_000));
  writeFileSync(join(kerja, ".gitattributes"), "*.md filter=jahat\n");
  symlinkSync("README.md", join(kerja, "TAUTAN.md")); // symlink sebagai berkas akhir
  symlinkSync("docs", join(kerja, "tautan-dir")); // symlink sebagai komponen tengah
  git(kerja, "add", "-A");
  // gitlink (submodule) tanpa .gitmodules: entri 160000 ke commit yang tak ada di repo ini
  git(kerja, "update-index", "--add", "--cacheinfo", `160000,${"a".repeat(40)},sub`);
  git(kerja, "commit", "-q", "-m", "awal");
  sha = git(kerja, "rev-parse", "HEAD").trim();
  mirror = join(akar, "mirror.git");
  git(akar, "clone", "-q", "--bare", kerja, mirror);
  // filter jahat di config mirror: tidak boleh pernah jalan saat membaca blob
  git(mirror, "config", "filter.jahat.smudge", `touch ${join(akar, "FILTER-JALAN")}`);
  git(mirror, "config", "filter.jahat.process", `touch ${join(akar, "FILTER-JALAN")}`);
});

const baca = (berkas: string, o: Record<string, unknown> = {}) =>
  bacaBriefDariMirror({ mirror, ref: REF, berkas, ...o });
const kode = async (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e) => (e instanceof GalatRunner ? e.kode : `BUKAN_GALAT_RUNNER:${e}`),
  );

describe("bacaBriefDariMirror", () => {
  it("README biasa dibaca sebagai blob (juga lewat SHA dan path bersarang)", async () => {
    expect(await baca("README.md")).toBe("# Aturan repo\nJangan deploy.\n");
    expect(await baca("docs/AGENTS.md")).toBe("aturan agen\n");
    expect(await baca("README.md", { ref: sha })).toBe("# Aturan repo\nJangan deploy.\n");
  });

  it("filter/smudge di config mirror dan .gitattributes tidak pernah berjalan", async () => {
    await baca("README.md");
    expect(existsSync(join(akar, "FILTER-JALAN"))).toBe(false);
  });

  it("symlink sebagai berkas akhir → BRIEF_SYMLINK", async () => {
    expect(await kode(baca("TAUTAN.md"))).toBe("BRIEF_SYMLINK");
  });

  it("symlink sebagai komponen tengah → BRIEF_SYMLINK (tidak diikuti)", async () => {
    expect(await kode(baca("tautan-dir/AGENTS.md"))).toBe("BRIEF_SYMLINK");
  });

  it("gitlink (submodule) sebagai berkas atau komponen → BRIEF_GITLINK", async () => {
    expect(await kode(baca("sub"))).toBe("BRIEF_GITLINK");
    expect(await kode(baca("sub/README.md"))).toBe("BRIEF_GITLINK");
  });

  it("blob melebihi batas → BRIEF_TERLALU_BESAR; di bawah batas lolos", async () => {
    expect(await kode(baca("BESAR.md"))).toBe("BRIEF_TERLALU_BESAR"); // 300 KB > bawaan 256 KB
    expect(await kode(baca("README.md", { maksByte: 5 }))).toBe("BRIEF_TERLALU_BESAR");
    expect((await baca("BESAR.md", { maksByte: 400_000 })).length).toBe(300_000);
  });

  it("tidak ada / direktori → BRIEF_TIDAK_ADA / BRIEF_BUKAN_BLOB", async () => {
    expect(await kode(baca("tidak-ada.md"))).toBe("BRIEF_TIDAK_ADA");
    expect(await kode(baca("docs/tidak-ada.md"))).toBe("BRIEF_TIDAK_ADA");
    expect(await kode(baca("README.md/dalam"))).toBe("BRIEF_BUKAN_BLOB");
    expect(await kode(baca("docs"))).toBe("BRIEF_BUKAN_BLOB");
  });

  it("ref tak ada atau mirror bukan repo → BRIEF_GIT_GAGAL, tanpa stderr git", async () => {
    expect(await kode(baca("README.md", { ref: "refs/heads/tidak-ada" }))).toBe("BRIEF_GIT_GAGAL");
    const kosong = mkdtempSync(join(akar, "kosong-"));
    expect(await kode(baca("README.md", { mirror: kosong }))).toBe("BRIEF_GIT_GAGAL");
    const e = (await baca("README.md", { mirror: kosong }).catch((x) => x)) as GalatRunner;
    expect(e.message).toBe("git gagal membaca mirror");
  });

  it.each([
    ["ref berawalan -", { ref: "--output=/tmp/x" }],
    ["ref singkat", { ref: "main" }],
    ["ref ..", { ref: "refs/heads/a..b" }],
    ["ref spasi", { ref: "refs/heads/a b" }],
    ["berkas ..", { berkas: "../x" }],
    ["berkas absolut", { berkas: "/etc/passwd" }],
    ["berkas .", { berkas: "./README.md" }],
    ["berkas kosong", { berkas: "" }],
    ["berkas segmen kosong", { berkas: "docs//AGENTS.md" }],
    ["berkas pathspec magic", { berkas: ":(glob)*" }],
    ["berkas glob", { berkas: "*.md" }],
    ["berkas berawalan -", { berkas: "--foo" }],
    ["maksByte 0", { maksByte: 0 }],
    ["maksByte pecahan", { maksByte: 1.5 }],
    ["maksByte raksasa", { maksByte: 2 ** 40 }],
    ["batas waktu NaN", { batasWaktuMs: Number.NaN }],
    ["mirror relatif", { mirror: "mirror.git" }],
    ["mirror tak ada", { mirror: "/tidak/ada/mirror.git" }],
    ["mirror bukan string", { mirror: 5 }],
  ])("menolak %s sebagai ARGUMEN_TIDAK_VALID", async (_n, o) => {
    expect(await kode(baca("README.md", o))).toBe("ARGUMEN_TIDAK_VALID");
  });
});

describe("mirror kanonik", () => {
  it("mirror berupa symlink, atau lewat symlink di komponen tengah, ditolak", async () => {
    const tautan = join(akar, "mirror-tautan.git");
    symlinkSync(mirror, tautan);
    expect(await kode(baca("README.md", { mirror: tautan }))).toBe("ARGUMEN_TIDAK_VALID");
    const induk = join(akar, "induk-tautan");
    symlinkSync(akar, induk);
    expect(await kode(baca("README.md", { mirror: join(induk, "mirror.git") }))).toBe(
      "ARGUMEN_TIDAK_VALID",
    );
  });
});

describe("pemanggilan git", () => {
  /** git palsu (skrip sh): mencatat argv dan env lalu gagal; atau tidur untuk uji batas waktu. */
  function gitPalsu(badan: string) {
    const dir = mkdtempSync(join(akar, "gitpalsu-"));
    const biner = join(dir, "git");
    writeFileSync(biner, `#!/bin/sh\n${badan}\n`);
    chmodSync(biner, 0o755);
    return { dir, biner };
  }

  it("argv array tanpa shell dan env persis N3a (process.env tidak diwarisi)", async () => {
    process.env.RAHASIA_PALSU = "token-rahasia";
    process.env.GIT_CONFIG_PARAMETERS = "'core.pager=evil'";
    try {
      const g = gitPalsu('env > "$0.env"; printf "%s\\n" "$@" > "$0.argv"; exit 1');
      expect(await kode(baca("README.md", { git: g.biner }))).toBe("BRIEF_GIT_GAGAL");
      const env = Object.fromEntries(
        readFileSync(`${g.biner}.env`, "utf8")
          .trim()
          .split("\n")
          .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
      );
      delete env.PWD; // ditambahkan sh sendiri
      delete env.SHLVL;
      delete env._;
      expect(env).toEqual({ ...ENV_GIT });
      expect(ENV_GIT).toMatchObject({
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_LFS_SKIP_SMUDGE: "1",
        GIT_TERMINAL_PROMPT: "0",
        GIT_NO_LAZY_FETCH: "1",
      });
      const argv = readFileSync(`${g.biner}.argv`, "utf8").trim().split("\n");
      expect(argv.slice(0, 4)).toEqual(["--git-dir", mirror, "-c", "core.hooksPath=/dev/null"]);
      expect(argv[4]).toBe("ls-tree");
    } finally {
      delete process.env.RAHASIA_PALSU;
      delete process.env.GIT_CONFIG_PARAMETERS;
    }
  });

  it("git yang menggantung dibunuh pada batas waktu → BRIEF_GIT_GAGAL", async () => {
    const g = gitPalsu("exec sleep 30");
    const t0 = Date.now();
    expect(await kode(baca("README.md", { git: g.biner, batasWaktuMs: 300 }))).toBe(
      "BRIEF_GIT_GAGAL",
    );
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("git yang membanjiri stdout dibunuh → BRIEF_GIT_GAGAL", async () => {
    const g = gitPalsu("exec yes x");
    expect(await kode(baca("README.md", { git: g.biner, batasWaktuMs: 5000 }))).toBe(
      "BRIEF_GIT_GAGAL",
    );
  });
});
