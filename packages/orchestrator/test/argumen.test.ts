import { mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bangunArgumen, GalatRunner, isiConfigMcp, tulisConfigMcp } from "../src/index.js";
import { siapkanDir, UUID_A } from "./helpers.js";

function dasar() {
  const d = siapkanDir();
  const mcpConfig = tulisConfigMcp(d.dirLog, "mcp.json");
  return {
    d,
    opsi: {
      model: "sonnet",
      effort: "high" as const,
      alatDiizinkan: ["Read", "Bash(git diff:*)"],
      sesi: { jenis: "baru" as const, id: UUID_A },
      pembatas: { cwdNetral: d.cwd, clone: d.clone, mcpConfig },
    },
  };
}

const kode = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return e instanceof GalatRunner ? e.kode : "BUKAN_GALAT_RUNNER";
  }
  return undefined;
};

describe("bangunArgumen", () => {
  it("giliran pertama: argv persis, pembatas sesi selalu ada, --session-id bukan --resume", () => {
    const { opsi } = dasar();
    const a = bangunArgumen(opsi);
    expect(a).toEqual([
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--model",
      "sonnet",
      "--effort",
      "high",
      "--allowedTools",
      "Read,Bash(git diff:*)",
      "--setting-sources",
      "user",
      "--strict-mcp-config",
      "--mcp-config",
      opsi.pembatas.mcpConfig,
      "--add-dir",
      opsi.pembatas.clone,
      "--session-id",
      UUID_A,
    ]);
    expect(a).not.toContain("--resume");
  });

  it("giliran berikutnya: --resume, bukan --session-id; pembatas tetap ada", () => {
    const { opsi } = dasar();
    const a = bangunArgumen({ ...opsi, sesi: { jenis: "lanjut", id: UUID_A } });
    expect(a).toContain("--resume");
    expect(a).not.toContain("--session-id");
    expect(a).toContain("--strict-mcp-config");
    expect(a.slice(a.indexOf("--setting-sources"), a.indexOf("--setting-sources") + 2)).toEqual([
      "--setting-sources",
      "user",
    ]);
  });

  it("--json-schema hanya dari objek bertipe, satu nilai argv utuh", () => {
    const { opsi } = dasar();
    const skema = {
      type: "object",
      properties: { x: { const: "--dangerously-skip-permissions" } },
    };
    const a = bangunArgumen({ ...opsi, skemaJson: skema });
    const i = a.indexOf("--json-schema");
    expect(JSON.parse(a[i + 1] as string)).toEqual(skema);
    expect(a.filter((x) => x === "--json-schema")).toHaveLength(1);
    for (const salah of ["--x", 5, null, [1]] as never[]) {
      expect(kode(() => bangunArgumen({ ...opsi, skemaJson: salah }))).toBe("ARGUMEN_TIDAK_VALID");
    }
    const siklik: Record<string, unknown> = {};
    siklik.diri = siklik;
    expect(kode(() => bangunArgumen({ ...opsi, skemaJson: siklik }))).toBe("ARGUMEN_TIDAK_VALID");
    const raksasa = { x: "a".repeat(40_000) };
    expect(kode(() => bangunArgumen({ ...opsi, skemaJson: raksasa }))).toBe("ARGUMEN_TIDAK_VALID");
  });

  it("tidak ada jalan menimpa flag sesi: properti asing diabaikan, flag tetap muncul sekali", () => {
    const { opsi } = dasar();
    const jahat = {
      ...opsi,
      tambahan: ["--output-format", "text", "--permission-mode", "bypassPermissions", "--", "x"],
      outputFormat: "text",
      permissionMode: "bypassPermissions",
    } as never;
    const a = bangunArgumen(jahat);
    for (const f of [
      "--output-format",
      "--allowedTools",
      "--setting-sources",
      "--strict-mcp-config",
      "--mcp-config",
      "--add-dir",
    ]) {
      expect(
        a.filter((x) => x === f),
        f,
      ).toHaveLength(1);
    }
    expect(a).not.toContain("--permission-mode");
    expect(a).not.toContain("--");
    expect(a.some((x) => x.startsWith("--dangerously"))).toBe(false);
    expect(a[a.indexOf("--output-format") + 1]).toBe("stream-json");
  });

  it.each([
    ["uuid", { sesi: { jenis: "baru" as const, id: "bukan-uuid" } }],
    ["uuid huruf besar", { sesi: { jenis: "baru" as const, id: UUID_A.toUpperCase() } }],
    ["model berawalan --", { model: "--dangerously-skip-permissions" }],
    ["model spasi", { model: "a b" }],
    ["effort", { effort: "ultra" as never }],
    ["alat kosong", { alatDiizinkan: [] }],
    ["alat berawalan -", { alatDiizinkan: ["--x"] }],
    ["alat berkoma", { alatDiizinkan: ["Read,Bash"] }],
    ["alat bersepasi", { alatDiizinkan: ["Read Bash"] }],
    ["alat newline", { alatDiizinkan: ["Edit\nWrite"] }],
    ["alat newline di dalam kurung", { alatDiizinkan: ["Bash(git\nstatus)"] }],
    ["alat tab di dalam kurung", { alatDiizinkan: ["Bash(git\tstatus)"] }],
    ["alat spasi di ujung", { alatDiizinkan: ["Read "] }],
    ["alat kurung bersarang", { alatDiizinkan: ["Bash(a(b))"] }],
    ["alat kurung tak tertutup", { alatDiizinkan: ["Bash(a"] }],
    ["alat kosong string", { alatDiizinkan: [""] }],
    ["alat bukan string", { alatDiizinkan: [5 as never] }],
    ["alat mcp bersepasi", { alatDiizinkan: ["mcp__a b"] }],
  ])("menolak %s tidak valid", (_n, ubah) => {
    const { opsi } = dasar();
    expect(kode(() => bangunArgumen({ ...opsi, ...ubah }))).toBe("ARGUMEN_TIDAK_VALID");
  });
});

describe("nama alat", () => {
  it.each([
    ["Read"],
    ["Bash(git diff:*)"],
    ["Bash(npm run test)"],
    ["WebFetch(domain:example.com)"],
    ["mcp__cairn"],
    ["mcp__cairn__*"],
    ["mcp__cairn__lihat_task"],
  ])("menerima %s", (nama) => {
    const { opsi } = dasar();
    expect(bangunArgumen({ ...opsi, alatDiizinkan: [nama] })).toContain(nama);
  });
});

describe("validasi pembatas", () => {
  const tolak = (ubah: (d: ReturnType<typeof dasar>) => Record<string, unknown>) => {
    const x = dasar();
    const p = { ...x.opsi.pembatas, ...ubah(x) };
    return kode(() => bangunArgumen({ ...x.opsi, pembatas: p as never }));
  };

  it("clone: absolut, ada, direktori, bukan symlink", () => {
    expect(tolak(() => ({ clone: "relatif/clone" }))).toBe("ARGUMEN_TIDAK_VALID");
    expect(tolak((x) => ({ clone: join(x.d.akar, "tak-ada") }))).toBe("ARGUMEN_TIDAK_VALID");
    expect(tolak((x) => ({ clone: x.opsi.pembatas.mcpConfig }))).toBe("ARGUMEN_TIDAK_VALID");
    expect(
      tolak((x) => {
        const s = join(x.d.akar, "tautan-clone");
        symlinkSync(x.d.clone, s);
        return { clone: s };
      }),
    ).toBe("ARGUMEN_TIDAK_VALID");
    expect(
      tolak((x) => {
        const s = join(x.d.akar, "induk-tautan");
        symlinkSync(x.d.akar, s); // symlink di komponen tengah juga ditolak
        return { clone: join(s, "clone") };
      }),
    ).toBe("ARGUMEN_TIDAK_VALID");
    expect(tolak(() => ({ clone: 42 }))).toBe("ARGUMEN_TIDAK_VALID");
    expect(tolak(() => ({ clone: "/tmp/a\0b" }))).toBe("ARGUMEN_TIDAK_VALID");
  });

  it("Z18 cloneSesi: jalur sesi diperiksa bentuknya saja (belum ada di host); tumpang tindih tetap ditolak", () => {
    const sesi = (c: unknown) => () => ({ clone: c, cloneSesi: true });
    expect(tolak(sesi("/var/spool/seneschal/sesi/x/kerja"))).toBeUndefined();
    for (const c of [
      "relatif/kerja",
      "/a/../kerja",
      "/a/./kerja",
      "/a//kerja",
      "/a/kerja/",
      "",
      42,
      "/a\0b",
    ])
      expect([c, tolak(sesi(c))]).toEqual([c, "ARGUMEN_TIDAK_VALID"]);
    // cwd netral / config MCP di dalam clone sesi tetap ditolak.
    expect(tolak((x) => ({ clone: x.d.akar, cloneSesi: true }))).toBe("ARGUMEN_TIDAK_VALID");
    // Tanpa flag: jalur yang tak ada di host ditolak seperti biasa.
    expect(tolak(() => ({ clone: "/var/spool/seneschal/sesi/x/kerja" }))).toBe(
      "ARGUMEN_TIDAK_VALID",
    );
  });

  it("config MCP: absolut, berkas biasa, bukan symlink, bukan di dalam clone", () => {
    expect(tolak(() => ({ mcpConfig: "mcp.json" }))).toBe("ARGUMEN_TIDAK_VALID");
    expect(tolak((x) => ({ mcpConfig: x.d.dirLog }))).toBe("ARGUMEN_TIDAK_VALID");
    expect(
      tolak((x) => {
        const s = join(x.d.akar, "tautan.json");
        symlinkSync(x.opsi.pembatas.mcpConfig, s);
        return { mcpConfig: s };
      }),
    ).toBe("ARGUMEN_TIDAK_VALID");
    expect(
      tolak((x) => {
        const dalam = join(x.d.clone, ".mcp.json");
        writeFileSync(dalam, "{}");
        return { mcpConfig: dalam };
      }),
    ).toBe("ARGUMEN_TIDAK_VALID");
  });

  it("cwd netral: absolut, direktori, bukan symlink, bukan clone, tidak di dalam clone", () => {
    expect(tolak(() => ({ cwdNetral: "." }))).toBe("ARGUMEN_TIDAK_VALID");
    expect(tolak((x) => ({ cwdNetral: x.d.clone }))).toBe("ARGUMEN_TIDAK_VALID");
    expect(
      tolak((x) => {
        const dalam = join(x.d.clone, "sub");
        mkdirSync(dalam);
        return { cwdNetral: dalam };
      }),
    ).toBe("ARGUMEN_TIDAK_VALID");
    expect(
      tolak((x) => {
        const s = join(x.d.akar, "tautan-cwd");
        symlinkSync(x.d.cwd, s);
        return { cwdNetral: s };
      }),
    ).toBe("ARGUMEN_TIDAK_VALID");
    expect(tolak((x) => ({ cwdNetral: x.opsi.pembatas.mcpConfig }))).toBe("ARGUMEN_TIDAK_VALID");
  });

  it("nama berawalan `..` di dalam clone tetap di dalam (bukan di luar)", () => {
    expect(
      tolak((x) => {
        const dalam = join(x.d.clone, "..netral");
        mkdirSync(dalam);
        return { cwdNetral: dalam };
      }),
    ).toBe("ARGUMEN_TIDAK_VALID");
    expect(
      tolak((x) => {
        const dalam = join(x.d.clone, "..mcp.json");
        writeFileSync(dalam, "{}");
        return { mcpConfig: dalam };
      }),
    ).toBe("ARGUMEN_TIDAK_VALID");
  });

  it("nama saudara berawalan `..` (di luar clone) tetap diterima", () => {
    // `..netral` sejajar dengan clone, bukan di dalamnya
    expect(
      tolak((x) => {
        const sejajar = join(x.d.akar, "..netral");
        mkdirSync(sejajar);
        return { cwdNetral: sejajar };
      }),
    ).toBeUndefined();
  });

  it("cwd netral dan clone harus saling lepas: clone di dalam cwd, cwd = clone, cwd di dalam clone", () => {
    expect(
      tolak((x) => {
        const dalam = join(x.d.cwd, "repo");
        mkdirSync(dalam);
        return { clone: dalam };
      }),
    ).toBe("ARGUMEN_TIDAK_VALID");
    expect(tolak((x) => ({ cwdNetral: x.d.clone }))).toBe("ARGUMEN_TIDAK_VALID");
    expect(
      tolak((x) => {
        const dalam = join(x.d.clone, "netral");
        mkdirSync(dalam);
        return { cwdNetral: dalam };
      }),
    ).toBe("ARGUMEN_TIDAK_VALID");
  });
});

describe("config MCP milik daemon", () => {
  it("tanpa server = mcpServers kosong; berkas baru 0600, tidak menimpa", () => {
    const d = siapkanDir();
    expect(JSON.parse(isiConfigMcp())).toEqual({ mcpServers: {} });
    const p = tulisConfigMcp(d.dirLog, "a.json", {
      cairn: { command: "/usr/bin/shim", args: ["x"] },
    });
    expect(JSON.parse(readFileSync(p, "utf8"))).toEqual({
      mcpServers: { cairn: { command: "/usr/bin/shim", args: ["x"] } },
    });
    expect(statSync(p).mode & 0o777).toBe(0o600);
    expect(kode(() => tulisConfigMcp(d.dirLog, "a.json"))).toBe("ARGUMEN_TIDAK_VALID");
    expect(kode(() => tulisConfigMcp(d.dirLog, "../a.json"))).toBe("ARGUMEN_TIDAK_VALID");
  });
});
