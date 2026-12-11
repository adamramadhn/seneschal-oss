import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bangunArgumen, tulisConfigMcp } from "../src/index.js";
import { dirSementara, ID, kodeGalat, type LibSesi, muat } from "./deploy-helpers.js";

const L = await muat<LibSesi>("sesi-lib.mjs");
const tmp = dirSementara();
afterAll(tmp.bersihkan);

const param = (o: Record<string, unknown> = {}) =>
  JSON.stringify({
    versi: 1,
    jenis: "pekerja",
    model: "sonnet",
    effort: "medium",
    giliran: 1,
    sesi: ID,
    ...o,
  });

describe("validasiSlotId", () => {
  it("menerima slot dikenal + UUID huruf kecil", () => {
    for (const s of ["p1", "p2", "rev", "plan"])
      expect(kodeGalat(() => L.validasiSlotId(s, ID))).toBe(undefined);
  });

  it.each(["p3", "", "P1", "p1\n", "__proto__", "constructor", "hasOwnProperty", "../p1", null, 1])(
    "slot %j ditolak",
    (s) => expect(kodeGalat(() => L.validasiSlotId(s, ID))).toBe("SLOT_TIDAK_VALID"),
  );

  it.each([
    "../x",
    "..",
    ".",
    "",
    ID.toUpperCase(),
    `${ID}\n`,
    `\n${ID}`,
    `${ID}\0`,
    `${ID}/..`,
    `${ID}x`,
    "0b5c1d2e-3f40-0a51-8b62-7c83d94ea5f6",
    "0b5c1d2e-3f40-4a51-cb62-7c83d94ea5f6",
    "0b5c1d2e3f404a518b627c83d94ea5f6",
    "a-b-c",
    ["x"],
    undefined,
  ])("id %j ditolak", (id) =>
    expect(kodeGalat(() => L.validasiSlotId("p1", id))).toBe("ID_TIDAK_VALID"),
  );
});

describe("validasiParameter", () => {
  it("parameter sah", () => {
    expect(L.validasiParameter(param(), "p1", ID)).toEqual({
      jenis: "pekerja",
      model: "sonnet",
      effort: "medium",
      giliran: 1,
      skema: undefined,
    });
    const r = L.validasiParameter(
      param({ jenis: "reviewer", model: "claude-opus-5-5", skema: { type: "object" } }),
      "rev",
      ID,
    );
    expect(r.skema).toBe('{"type":"object"}');
  });

  it.each([
    ["bukan JSON", "{", "PARAMETER_TIDAK_VALID"],
    ["larik", "[]", "PARAMETER_TIDAK_VALID"],
    ["null", "null", "PARAMETER_TIDAK_VALID"],
    [
      "kunci tak dikenal",
      param({ argv: ["--dangerously-skip-permissions"] }),
      "PARAMETER_TIDAK_VALID",
    ],
    ["__proto__", param().replace("{", '{"__proto__":{"x":1},'), "PARAMETER_TIDAK_VALID"],
    ["versi 2", param({ versi: 2 }), "PARAMETER_TIDAK_VALID"],
    ["jenis bukan milik slot", param({ jenis: "reviewer" }), "JENIS_TIDAK_VALID"],
    ["model di luar allowlist", param({ model: "gpt-4" }), "MODEL_TIDAK_VALID"],
    [
      "model dengan flag",
      param({ model: "opus --dangerously-skip-permissions" }),
      "MODEL_TIDAK_VALID",
    ],
    ["model newline", param({ model: "opus\n" }), "MODEL_TIDAK_VALID"],
    ["model NUL", param({ model: "opus\u0000" }), "MODEL_TIDAK_VALID"],
    ["model ../", param({ model: "../opus" }), "MODEL_TIDAK_VALID"],
    ["effort salah", param({ effort: "ultra" }), "EFFORT_TIDAK_VALID"],
    ["giliran 0", param({ giliran: 0 }), "GILIRAN_TIDAK_VALID"],
    ["giliran pecahan", param({ giliran: 1.5 }), "GILIRAN_TIDAK_VALID"],
    ["giliran string", param({ giliran: "1" }), "GILIRAN_TIDAK_VALID"],
    ["sesi lain", param({ sesi: "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b" }), "SESI_TIDAK_COCOK"],
    ["skema untuk pekerja", param({ skema: { type: "object" } }), "SKEMA_TIDAK_VALID"],
  ])("%s ditolak", (_, teks, kode) => {
    expect(kodeGalat(() => L.validasiParameter(teks, "p1", ID))).toBe(kode);
  });

  it("skema reviewer: bukan objek polos atau terlalu besar ditolak", () => {
    const v = (skema: unknown) =>
      kodeGalat(() => L.validasiParameter(param({ jenis: "reviewer", skema }), "rev", ID));
    expect(v(["x"])).toBe("SKEMA_TIDAK_VALID");
    expect(v("{}")).toBe("SKEMA_TIDAK_VALID");
    expect(v({ d: "x".repeat(33 * 1024) })).toBe("SKEMA_TIDAK_VALID");
  });
});

describe("bangunArgv / bangunEnv", () => {
  const pohon = L.pohonSesi("/var/spool/seneschal", ID);

  it("selaras bangunArgumen M1b (urutan dan flag sama)", () => {
    const masuk = join(tmp.akar, "masuk");
    const kerja = join(tmp.akar, "kerja");
    const netral = join(tmp.akar, "netral");
    for (const d of [masuk, kerja, netral]) mkdirSync(d);
    const mcpConfig = tulisConfigMcp(masuk, "mcp.json");
    const p = { ...pohon, siap: dirname(mcpConfig), kerja };
    for (const [jenis, giliran] of [
      ["pekerja", 1],
      ["reviewer", 3],
    ] as const) {
      const prm = { jenis, model: "opus", effort: "high", giliran, skema: undefined };
      const m1b = bangunArgumen({
        model: "opus",
        effort: "high",
        alatDiizinkan: L.ALAT[jenis] as string[],
        sesi: { jenis: giliran === 1 ? "baru" : "lanjut", id: ID },
        pembatas: { cwdNetral: netral, clone: kerja, mcpConfig },
      });
      expect(L.bangunArgv(prm, p, ID)).toEqual(m1b);
    }
  });

  it("riset ToS M5b: argv TANPA --bare (mode bare tak membaca OAuth); settings tanpa env/apiKeyHelper", () => {
    for (const jenis of Object.keys(L.ALAT)) {
      for (const giliran of [1, 2]) {
        const a = L.bangunArgv(
          { jenis, model: "opus", effort: "high", giliran, skema: undefined },
          pohon,
          ID,
        );
        expect(a).not.toContain("--bare");
        expect(a.join(" ")).not.toMatch(/--bare|--api-key|apiKeyHelper/);
      }
    }
    const s = JSON.parse(
      readFileSync(join(import.meta.dirname, "../../../deploy/claude/settings.json"), "utf8"),
    );
    expect(Object.keys(s).sort()).toEqual(["disableAllHooks", "enableAllProjectMcpServers"]);
  });

  it("json-schema hanya bila ada; resume untuk giliran > 1", () => {
    const a = L.bangunArgv(
      { jenis: "reviewer", model: "opus", effort: "max", giliran: 2, skema: '{"a":1}' },
      pohon,
      ID,
    );
    expect(a.slice(-4)).toEqual(["--json-schema", '{"a":1}', "--resume", ID]);
    expect(a).toContain(`${pohon.siap}/mcp.json`);
    expect(a[a.indexOf("--add-dir") + 1]).toBe(pohon.kerja);
  });

  it("env = allowlist persis", () => {
    expect(L.bangunEnv("rev", pohon)).toEqual({
      PATH: "/usr/local/bin:/usr/bin:/bin",
      HOME: "/home/sesi",
      TMPDIR: "/tmp",
      LANG: "C.UTF-8",
      CLAUDE_CONFIG_DIR: pohon.config,
      ANTHROPIC_UNIX_SOCKET: "/run/seneschal/egress/rev/api.sock",
      ANTHROPIC_BASE_URL: "http://localhost",
      CLAUDE_CODE_OAUTH_TOKEN: "ssh-placeholder",
      DISABLE_AUTOUPDATER: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      GIT_AUTHOR_NAME: "Seneschal Pekerja",
      GIT_AUTHOR_EMAIL: "seneschal@localhost",
      GIT_COMMITTER_NAME: "Seneschal Pekerja",
      GIT_COMMITTER_EMAIL: "seneschal@localhost",
    });
  });
});

describe("validasiDeps (manifest deps offline dari main)", () => {
  const V = L as unknown as {
    validasiDeps(t: string, arch?: string): { kanonis: string; kunci: string; jalur: string[] };
    VERSI_RESEP_DEPS: number;
  };
  const berkas = {
    "pnpm-lock.yaml": "x",
    "package.json": "{}",
    "packages/a/package.json": "{}",
    "@s/b-c.d/package.json": "{}",
  };
  const t = (b: Record<string, unknown>, x: Record<string, unknown> = {}) =>
    JSON.stringify({ versi: 1, berkas: b, ...x });

  it("pilot: manifest sah (registry, workspace:*, npm: alias, lockfile integrity) diterima", () => {
    const sah = {
      "package.json":
        '{"packageManager":"pnpm@12.21.0","dependencies":{"a":"^1.2.3","b":"workspace:*","c":"npm:@x/y@^1.0.0","d":"latest"},"pnpm":{"onlyBuiltDependencies":["esbuild"]}}',
      "pnpm-lock.yaml":
        "packages:\n  a@1.2.3:\n    resolution: {integrity: sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==}\n",
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\nallowBuilds:\n  esbuild: true\n',
    };
    expect(V.validasiDeps(t(sah)).jalur.length).toBe(3);
  });

  it("kanonis (jalur terurut) → kunci sama untuk urutan berbeda; isi/arsitektur mengubah kunci", () => {
    const a = V.validasiDeps(t(berkas));
    const urut = Object.fromEntries(Object.entries(berkas).reverse());
    expect(V.validasiDeps(t(urut))).toEqual(a);
    expect(a.jalur).toEqual([
      "@s/b-c.d/package.json",
      "package.json",
      "packages/a/package.json",
      "pnpm-lock.yaml",
    ]);
    expect(a.kunci).toMatch(/^[0-9a-f]{64}$/);
    expect(V.validasiDeps(t({ ...berkas, "pnpm-lock.yaml": "y" })).kunci).not.toBe(a.kunci);
    expect(V.validasiDeps(t(berkas), "x64").kunci).not.toBe(
      V.validasiDeps(t(berkas), "arm64").kunci,
    );
    expect(V.VERSI_RESEP_DEPS).toBe(5);
  });

  it.each([
    ["bukan JSON", "{"],
    ["versi 2", JSON.stringify({ versi: 2, berkas })],
    ["kunci tambahan", t(berkas, { x: 1 })],
    ["tanpa lockfile", t({ "package.json": "{}" })],
    ["tanpa package.json akar", t({ "pnpm-lock.yaml": "x" })],
    ["../", t({ ...berkas, "../package.json": "{}" })],
    ["segmen ..", t({ ...berkas, "a/../package.json": "{}" })],
    ["absolut", t({ ...berkas, "/package.json": "{}" })],
    ["node_modules", t({ ...berkas, "node_modules/x/package.json": "{}" })],
    ["segmen bertitik", t({ ...berkas, ".github/package.json": "{}" })],
    // Review #128 S2: manifest yang bisa mengeksekusi kode/mengalihkan unduhan di unit build.
    [
      "packageManager URL",
      t({ ...berkas, "package.json": '{"packageManager":"pnpm@https://x/p.tgz"}' }),
    ],
    [
      "packageManager bukan pnpm",
      t({ ...berkas, "package.json": '{"packageManager":"yarn@4.0.0"}' }),
    ],
    [
      "pnpm.configDependencies",
      t({ ...berkas, "packages/a/package.json": '{"pnpm":{"configDependencies":{}}}' }),
    ],
    ["pnpm.pnpmfile", t({ ...berkas, "package.json": '{"pnpm":{"pnpmfile":"x.cjs"}}' })],
    ["package.json bukan JSON", t({ ...berkas, "package.json": "{" })],
    [
      "workspace configDependencies",
      t({ ...berkas, "pnpm-workspace.yaml": "packages: []\nconfigDependencies:\n  x: 1\n" }),
    ],
    [
      "workspace registry",
      t({ ...berkas, "pnpm-workspace.yaml": "registry: http://127.0.0.1:1/\n" }),
    ],
    [
      "workspace registry ber-scope",
      t({ ...berkas, "pnpm-workspace.yaml": '"@a:registry": http://x/\n' }),
    ],
    // Review #128 r1: daftar izin YAML (flow/merge/escape/kunci kompleks/tag/anchor/kunci lain) + spes deps.
    [
      "workspace flow mapping",
      t({ ...berkas, "pnpm-workspace.yaml": '{packages: ["."], registry: x}\n' }),
    ],
    [
      "workspace merge",
      t({ ...berkas, "pnpm-workspace.yaml": "packages: []\n<<: {configDependencies: {a: 1}}\n" }),
    ],
    ["workspace kunci ber-escape", t({ ...berkas, "pnpm-workspace.yaml": '"regi\\x73try": x\n' })],
    ["workspace kunci kompleks", t({ ...berkas, "pnpm-workspace.yaml": "? registry\n: x\n" })],
    ["workspace tag", t({ ...berkas, "pnpm-workspace.yaml": "!!str registry: x\n" })],
    [
      "workspace anchor",
      t({ ...berkas, "pnpm-workspace.yaml": "packages: &a []\nallowBuilds: *a\n" }),
    ],
    ["workspace kunci lain", t({ ...berkas, "pnpm-workspace.yaml": "packages: []\nfoo: 1\n" })],
    ["dep file:", t({ ...berkas, "package.json": '{"dependencies":{"apt":"file:/etc/apt"}}' })],
    ["dep link:", t({ ...berkas, "package.json": '{"devDependencies":{"a":"link:../x"}}' })],
    ["dep git", t({ ...berkas, "package.json": '{"dependencies":{"a":"git+https://x/y.git"}}' })],
    ["dep URL", t({ ...berkas, "package.json": '{"dependencies":{"a":"https://x/y.tgz"}}' })],
    [
      "dep github shorthand",
      t({ ...berkas, "package.json": '{"dependencies":{"a":"user/repo"}}' }),
    ],
    [
      "pnpm.overrides file:",
      t({ ...berkas, "package.json": '{"pnpm":{"overrides":{"a":"file:/etc"}}}' }),
    ],
    // Review #128 r2: YAML ber-indentasi/CR/tab/catalog, lockfile non-registry, kunci pnpm lain, spes jalur.
    [
      "workspace ber-indentasi",
      t({ ...berkas, "pnpm-workspace.yaml": "  packages:\n    - .\n  registry: x\n" }),
    ],
    [
      "workspace CR saja",
      t({ ...berkas, "pnpm-workspace.yaml": "packages:\r  - a\rregistry: x\n" }),
    ],
    ["workspace tab", t({ ...berkas, "pnpm-workspace.yaml": "\tregistry: x\n" })],
    [
      "workspace catalog",
      t({ ...berkas, "pnpm-workspace.yaml": "packages:\n  - a\ncatalog:\n  a: file:/etc\n" }),
    ],
    [
      "lock directory",
      t({
        ...berkas,
        "pnpm-lock.yaml": "  foo@1.0.0:\n    resolution: {directory: /run/x, type: directory}\n",
      }),
    ],
    [
      "lock tarball",
      t({
        ...berkas,
        "pnpm-lock.yaml": "  foo@1.0.0:\n    resolution: {tarball: https://x/y.tgz}\n",
      }),
    ],
    ["lock file:", t({ ...berkas, "pnpm-lock.yaml": "      foo:\n        version: file:/abs\n" })],
    [
      "pnpm.packageExtensions",
      t({ ...berkas, "package.json": '{"pnpm":{"packageExtensions":{}}}' }),
    ],
    [
      "pnpm.patchedDependencies",
      t({ ...berkas, "package.json": '{"pnpm":{"patchedDependencies":{}}}' }),
    ],
    ["spes .", t({ ...berkas, "package.json": '{"dependencies":{"a":"."}}' })],
    ["spes ..", t({ ...berkas, "package.json": '{"dependencies":{"a":".."}}' })],
    ["spes arsip", t({ ...berkas, "package.json": '{"dependencies":{"a":"x.tgz"}}' })],
    [
      "spes workspace:..",
      t({ ...berkas, "package.json": '{"dependencies":{"a":"workspace:.."}}' }),
    ],
    // Review #128 r3: PoC kunci berkutip + escape YAML di lockfile, kunci kompleks, arsip huruf besar/lain.
    [
      "lock kunci berkutip",
      t({
        ...berkas,
        "pnpm-lock.yaml": "  x@1.0.0:\n    'resolution': {type: directory, 'directory': /x}\n",
      }),
    ],
    [
      "lock escape",
      t({ ...berkas, "pnpm-lock.yaml": '      x:\n        version: "fil\\x65:/x"\n' }),
    ],
    ["lock kunci kompleks", t({ ...berkas, "pnpm-lock.yaml": "? x\n: y\n" })],
    [
      "lock link absolut",
      t({ ...berkas, "pnpm-lock.yaml": "      x:\n        version: link:/etc\n" }),
    ],
    ["spes arsip huruf besar", t({ ...berkas, "package.json": '{"dependencies":{"a":"x.TGZ"}}' })],
    ["spes tar.bz2", t({ ...berkas, "package.json": '{"dependencies":{"a":"x.tar.bz2"}}' })],
    ["berkas lain", t({ ...berkas, "packages/a/index.js": "x" })],
    ["lockfile di subdir", t({ ...berkas, "packages/a/pnpm-lock.yaml": "x" })],
    ["isi bukan string", t({ ...berkas, "packages/a/package.json": {} })],
    [
      "> 200 berkas",
      t({
        ...berkas,
        ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`p${i}/package.json`, "{}"])),
      }),
    ],
  ])("%s → DEPS_TIDAK_VALID", (_n, x) => {
    expect(kodeGalat(() => V.validasiDeps(x))).toBe("DEPS_TIDAK_VALID");
  });
});

describe("validasiToken", () => {
  const T = "sk-ant-oat01-AbC_dEf-123456789";
  it("satu baris, newline akhir dibuang", () => {
    expect(L.validasiToken(Buffer.from(`${T}\n`))).toBe(T);
  });
  it.each([
    "",
    "pendek",
    `${T}\n\n`,
    `${T} x`,
    `${T}\nx`,
    `${T}\0`,
    `\n${T}`,
    "x".repeat(2049),
    `${T};id`,
  ])("%j ditolak", (t) =>
    expect(kodeGalat(() => L.validasiToken(Buffer.from(t)))).toBe("TOKEN_TIDAK_VALID"),
  );
});

describe("bacaBerkas", () => {
  it("berkas biasa ≤ maks dibaca; lebih dari maks ditolak", () => {
    const p = join(tmp.akar, "b.txt");
    writeFileSync(p, "12345");
    expect(L.bacaBerkas(p, 5).toString()).toBe("12345");
    expect(kodeGalat(() => L.bacaBerkas(p, 4, "X"))).toBe("X");
  });

  it("symlink, direktori, FIFO (tanpa memblok), dan berkas hilang ditolak", () => {
    const asli = join(tmp.akar, "asli");
    writeFileSync(asli, "rahasia");
    symlinkSync(asli, join(tmp.akar, "tautan"));
    execFileSync("mkfifo", [join(tmp.akar, "fifo")]);
    for (const n of ["tautan", "fifo", "tidak-ada", "."]) {
      expect(kodeGalat(() => L.bacaBerkas(join(tmp.akar, n), 100))).toBe("BERKAS_TIDAK_VALID");
    }
    expect(L.berkasBiasa(join(tmp.akar, "tautan"))).toBeNull();
    expect(L.berkasBiasa(asli)).not.toBeNull();
  });
});

describe("mountDi", () => {
  const MI = [
    "22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw",
    "40 22 0:50 / /var/spool/seneschal rw,nosuid,nodev - xfs /dev/loop0 rw,prjquota",
    "41 40 0:51 / /var/spool/seneschal ro,nosuid - tmpfs tmpfs ro",
    "42 41 0:50 /sesi/x/config/settings.json /a\\040b ro shared:9 master:2 - ext4 /dev/sda1 rw",
  ].join("\n");
  it("mount teratas dipakai; escape oktal diurai; field opsional dilewati", () => {
    expect(L.mountDi(MI, "/var/spool/seneschal")).toEqual({
      opsi: ["ro", "nosuid"],
      fstype: "tmpfs",
      superOpsi: ["ro"],
    });
    expect(L.mountDi(MI, "/a b")).toEqual({ opsi: ["ro"], fstype: "ext4", superOpsi: ["rw"] });
    expect(L.mountDi(MI.replace(" rw,prjquota", ""), "/var/spool/seneschal")?.fstype).toBe("tmpfs");
    expect(L.mountDi(MI, "/tidak")).toBeNull();
    expect(L.mountDi("sampah\n\n1 2 3", "/")).toBeNull();
  });
});

describe("rencanaBersih", () => {
  it("hanya bind root dan direktori transkrip/status yang tersisa", () => {
    const entri = [
      ...["settings.json", "CLAUDE.md", "agents", "commands", "skills"].map((nama) => ({
        nama,
        dir: false,
      })),
      { nama: "projects", dir: true },
      { nama: "todos", dir: true },
      { nama: "statsig", dir: false },
      { nama: "session-env", dir: true },
      { nama: "shell-snapshots", dir: true },
      { nama: ".claude.json", dir: false },
      { nama: "rules", dir: true },
      { nama: "plugins", dir: true },
      { nama: "settings.local.json", dir: false },
      { nama: ".credentials.json", dir: false },
      { nama: "output-styles", dir: true },
    ];
    expect(L.rencanaBersih(entri).sort()).toEqual(
      [
        ".claude.json",
        ".credentials.json",
        "output-styles",
        "plugins",
        "rules",
        "settings.local.json",
        "statsig",
        "session-env",
        "shell-snapshots",
      ].sort(),
    );
  });
});

describe("barisStatus", () => {
  it("nilai systemd yang dikenal dicatat, sisanya null", () => {
    const ok = { SERVICE_RESULT: "timeout", EXIT_CODE: "killed", EXIT_STATUS: "TERM" };
    expect(JSON.parse(L.barisStatus(ok, "t"))).toEqual({
      waktu: "t",
      hasil: "timeout",
      kode: "killed",
      status: "TERM",
    });
    const jahat = {
      SERVICE_RESULT: 'x"\n{"hasil":"success"}',
      EXIT_CODE: "exited\n",
      EXIT_STATUS: 0,
    };
    const baris = L.barisStatus(jahat, "t");
    expect(baris.split("\n")).toHaveLength(2);
    expect(JSON.parse(baris)).toEqual({ waktu: "t", hasil: null, kode: null, status: null });
  });
});

describe("isiMcpSesi (templat tetap, L6)", () => {
  it("hanya shim root, socket slot, kapabilitas di siap/; tanpa kapabilitas → kosong", () => {
    const p = L.pohonSesi("/var/spool/seneschal", ID);
    expect(JSON.parse(L.isiMcpSesi("rev", p, true))).toEqual({
      mcpServers: {
        cairn: {
          command: "/usr/local/lib/seneschal/bin/seneschal-mcp-shim",
          args: [
            "--socket",
            "/run/seneschal/jembatan/rev/sock",
            "--kap-file",
            `/var/spool/seneschal/sesi/${ID}/siap/jembatan.kap`,
          ],
        },
      },
    });
    expect(L.isiMcpSesi("rev", p, false)).toBe('{"mcpServers":{}}\n');
  });
});
