import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ENV_TERLARANG } from "../src/daemon/masuk.js";
import { HELPER_PEER_BAWAAN } from "../src/jembatan/peer.js";
import { DIR_SPOOL_BAWAAN, DIR_STATUS_BAWAAN } from "../src/penjadwal/sumberdaya.js";
import { BATAS_SYSTEMCTL_JOB_MS } from "../src/penjadwal/systemd.js";
import { BATAS_PWA_BAWAAN } from "../src/pwa/server.js";

/**
 * Penjaga regresi isi unit MS1a (§4.2): properti sandbox wajib ada dengan nilai persis. Verifikasi
 * sintaks/semantik systemd = `deploy/periksa-unit.sh` (systemd-analyze verify, tanpa root).
 */
const DEPLOY = join(import.meta.dirname, "../../../deploy");
const baca = (p: string) => readFileSync(join(DEPLOY, p), "utf8");

/** Pasangan kunci=nilai (tanpa komentar); kunci berulang dikumpulkan berurutan. */
function urai(isi: string): Map<string, string[]> {
  const peta = new Map<string, string[]>();
  for (const baris of isi.split("\n")) {
    const b = baris.trim();
    if (b === "" || b.startsWith("#") || b.startsWith("[")) continue;
    const i = b.indexOf("=");
    const k = b.slice(0, i);
    peta.set(k, [...(peta.get(k) ?? []), b.slice(i + 1)]);
  }
  return peta;
}

const DROPIN = urai(baca("systemd/seneschal-kotak-.service.d/10-sandbox.conf"));
const LUAR = urai(baca("systemd/seneschal-sesi-.service.d/10-luar.conf"));
const DAEMON = urai(baca("systemd/seneschal.service"));
const satu = (k: string) => {
  const v = DROPIN.get(k);
  expect(v, k).toHaveLength(1);
  return (v as string[])[0];
};

describe("drop-in sandbox unit kotak", () => {
  it.each([
    ["NoNewPrivileges", "yes"],
    ["RestrictSUIDSGID", "yes"],
    ["CapabilityBoundingSet", ""],
    ["AmbientCapabilities", ""],
    ["PrivatePIDs", "yes"],
    ["PrivateUsers", "identity"],
    ["ProtectProc", "invisible"],
    ["ProtectSystem", "strict"],
    ["ProtectHome", "tmpfs"],
    ["PrivateTmp", "no"],
    ["PrivateDevices", "yes"],
    ["PrivateIPC", "yes"],
    ["RestrictNamespaces", "yes"],
    ["SystemCallFilter", "@system-service"],
    ["SystemCallErrorNumber", "EPERM"],
    ["SystemCallArchitectures", "native"],
    ["ProtectKernelTunables", "yes"],
    ["ProtectKernelModules", "yes"],
    ["ProtectKernelLogs", "yes"],
    ["ProtectControlGroups", "strict"],
    ["PrivateNetwork", "yes"],
    ["TimeoutStopSec", "60"],
    // Susulan #100: dipatok; pindaian angka di docs memakai nilai ini untuk sebutan "kotak".
    ["TimeoutStartSec", "60"],
    ["ProtectClock", "yes"],
    ["ProtectHostname", "yes"],
    ["LockPersonality", "yes"],
    ["RestrictRealtime", "yes"],
    ["MemoryDenyWriteExecute", "no"],
    ["RestrictAddressFamilies", "AF_UNIX AF_INET AF_INET6 AF_NETLINK"],
    ["UMask", "0077"],
    ["LimitCORE", "0"],
    ["LimitNOFILE", "16384"],
    ["RuntimeMaxSec", "3600"],
    ["KillMode", "control-group"],
    ["Slice", "seneschal.slice"],
    ["Type", "exec"],
    ["Restart", "no"],
    ["StandardOutput", "append:/var/log/seneschal/sesi/%i.stream.jsonl"],
    ["StandardError", "append:/var/log/seneschal/sesi/%i.stderr.log"],
    ["IPAddressAllow", "localhost"],
    ["IPAddressDeny", "any"],
    ["WorkingDirectory", "/usr/local/share/seneschal/netral"],
  ])("%s=%s", (k, v) => {
    expect(satu(k)).toBe(v);
  });

  it("batas memori/CPU per sesi ada", () => {
    for (const k of ["MemoryMax", "MemoryHigh", "CPUQuota", "TasksMax", "MemorySwapMax"]) satu(k);
  });

  it("tmpfs ber-size untuk HOME, /tmp, /dev/shm; /run dan spool kosong read-only", () => {
    const tmp = DROPIN.get("TemporaryFileSystem") ?? [];
    for (const p of ["/home/sesi:", "/tmp:", "/dev/shm:"]) {
      const v = tmp.find((t) => t.startsWith(p));
      expect(v, p).toMatch(/(^|[:,])size=\d+[KMG]\b/);
      expect(v).toMatch(/nosuid/);
    }
    expect(tmp).toContain("/run:ro");
    expect(tmp).toContain("/var:ro");
    expect(tmp).toContain("/var/tmp:ro");
    // /var seluruhnya allowlist: tak ada TemporaryFileSystem lain di bawah /var selain /var/tmp.
    expect(tmp.filter((t) => t.startsWith("/var")).sort()).toEqual(["/var/tmp:ro", "/var:ro"]);
  });

  it("InaccessiblePaths = himpunan persis (penghapusan satu jalur pun tertangkap)", () => {
    const semua = (DROPIN.get("InaccessiblePaths") ?? []).join(" ").split(/\s+/);
    expect(new Set(semua).size).toBe(semua.length);
    expect([...semua].sort()).toEqual(
      [
        "/etc/cairn",
        "/etc/seneschal",
        "/etc/seneschal-sesi",
        "/etc/credstore",
        "/etc/credstore.encrypted",
        "/etc/letsencrypt",
        "/etc/ssh",
        "/etc/sudoers.d",
        "/etc/postgresql",
        "/etc/redis",
        "/etc/nginx",
        "/etc/docker",
        "/etc/containerd",
        "/etc/cloud",
        "/etc/oracle-cloud-agent",
        "/etc/insta-waker",
        "/opt",
        "/root",
        "/srv",
        "/srv.log",
        "/snap",
        "/boot",
        "/media",
        "/mnt",
        "/lost+found",
        "/.local",
        "/node_modules",
        "/restarts",
      ]
        .map((p) => `-${p}`)
        .sort(),
    );
  });

  it("bind hanya pohon sesi %i dan socket slot %j; tanpa sumber milik daemon (masuk tak di-bind)", () => {
    const ro = (DROPIN.get("BindReadOnlyPaths") ?? []).join(" ").split(/\s+/);
    const rw = (DROPIN.get("BindPaths") ?? []).join(" ").split(/\s+/);
    const S = "/var/spool/seneschal/sesi/%i";
    // W1 r2: sumber siap/kerja/keluar/config di akar/%j/%i (root; daemon tak bisa membuat entri). S-1
    // review #56: masuk/ milik daemon tak di-bind sama sekali (salinan root di siap/).
    const A = "/var/spool/seneschal/akar/%j/%i";
    expect([...ro, ...rw].some((p) => p.includes("masuk"))).toBe(false);
    expect(ro).toContain(`${A}/siap:${S}/siap`);
    // Tanpa "-": kotak start sesudah pra membuat semua sumber (sumber hilang = gagal, bukan dilewati). Satu-
    // satunya pengecualian: deps offline (tautan root opsional dari pra slot pekerja), read-only, bukan di kerja/.
    expect([...ro, ...rw].filter((p) => p.startsWith("-"))).toEqual([`-${A}/deps:${S}/deps`]);
    expect(rw.some((p) => p.includes("deps"))).toBe(false);
    expect(ro).toContain("/run/seneschal/jembatan/%j");
    expect(ro).toContain("/run/seneschal/egress/%j");
    expect(rw.sort()).toEqual([
      `${A}/config:${S}/config`,
      `${A}/keluar:${S}/keluar`,
      `${A}/kerja:${S}/kerja`,
    ]);
    for (const p of [...ro, ...rw]) {
      const sumber = (p.split(":")[0] as string).replace(/^-/, "");
      if (sumber.startsWith("/var/spool/")) expect(sumber.startsWith(`${A}/`)).toBe(true);
    }
    // Tanpa CollectMode: kotak gagal tetap termuat sampai pasca membaca hasilnya (S2).
    expect(DROPIN.has("CollectMode")).toBe(false);
    for (const n of ["settings.json", "CLAUDE.md", "agents", "commands", "skills"]) {
      expect(ro).toContain(`/usr/local/share/seneschal/claude/${n}:${S}/config/${n}`);
    }
    for (const p of [...ro, ...rw]) {
      const tujuan = p.split(":").at(-1) as string;
      expect(
        tujuan.startsWith(`${S}/`) ||
          tujuan === "/run/seneschal/jembatan/%j" ||
          tujuan === "/run/seneschal/egress/%j",
      ).toBe(true);
    }
  });

  it('kotak: tanpa perintah "+" dan tanpa helper (namespace hanya sesudah pra); ExecStart lewat tini', () => {
    expect(DROPIN.has("ExecStartPre")).toBe(false);
    expect(DROPIN.has("ExecStopPost")).toBe(false);
    expect(satu("ExecStart")).toBe(
      "/usr/bin/tini -g -- /usr/bin/node /usr/local/lib/seneschal/sesi-wrapper.mjs %j %i",
    );
    expect(satu("BindsTo")).toBe("seneschal-sesi-%j@%i.service");
    expect(satu("After")).toBe("seneschal-sesi-%j@%i.service");
    // Review #123: pembaca status daemon menerima kotak ExecMainCode "0" (sudah di-GC) sebagai sukses hanya
    // karena kotak tanpa SuccessExitStatus/CollectMode (gagal tetap termuat) dan PID 1 = tini.
    expect(DROPIN.has("SuccessExitStatus")).toBe(false);
    expect(DROPIN.has("CollectMode")).toBe(false);
  });

  it("L6: sesi tidak memuat kredensial apa pun (token hanya di seneschal-egress)", () => {
    expect(DROPIN.has("LoadCredential")).toBe(false);
    expect(DROPIN.has("LoadCredentialEncrypted")).toBe(false);
    expect(DROPIN.has("SetCredential")).toBe(false);
    expect(baca("systemd/seneschal-kotak-.service.d/10-sandbox.conf")).not.toMatch(
      /^[^#]*\/etc\/seneschal-sesi\/claude-oauth/m,
    );
  });
});

describe("unit luar seneschal-sesi-* (W1 MS1b-5: tanpa namespace, pra → kotak → pasca)", () => {
  const H = "/usr/bin/node /usr/local/lib/seneschal/sesi-helper.mjs";
  const satuL = (k: string) => {
    const v = LUAR.get(k);
    expect(v, k).toHaveLength(1);
    return (v as string[])[0];
  };
  it('helper root tanpa "+"/nsenter; kotak di-start sesudah pra dan ditunggu', () => {
    expect(satuL("ExecStartPre")).toBe(`${H} pra %j %i`);
    expect(satuL("ExecStart")).toBe(
      "/usr/bin/systemctl --no-ask-password start --wait seneschal-kotak-%j@%i.service",
    );
    // S1: kotak dihentikan (dan ditunggu) dulu, juga bila unit luar di-stop dengan ignore-dependencies;
    // gagal → pasca tak jalan (tanpa "-").
    expect(LUAR.get("ExecStopPost")).toEqual([
      "/usr/bin/systemctl --no-ask-password stop seneschal-kotak-%j@%i.service",
      `${H} pasca %j %i`,
    ]);
  });
  it("kunci = himpunan persis tanpa opsi namespace apa pun (systemd me-resolve bind sebagai root)", () => {
    expect([...LUAR.keys()].sort()).toEqual(
      [
        "CollectMode",
        "ExecStart",
        "ExecStartPre",
        "ExecStopPost",
        "IPAddressDeny",
        "KillMode",
        "LimitCORE",
        "NoNewPrivileges",
        "RequiresMountsFor",
        "RestrictAddressFamilies",
        "Restart",
        "RuntimeMaxSec",
        "Slice",
        "StandardError",
        "StandardInput",
        "StandardOutput",
        "TimeoutStartSec",
        "TimeoutStopSec",
        "Type",
        "UMask",
        "UnsetEnvironment",
      ].sort(),
    );
    expect(satuL("StandardError")).toBe("append:/var/log/seneschal/sesi/%i.stderr.log");
    // S3 review #88: git/pra/pasca tanpa jaringan IP (eBPF + seccomp; bukan namespace mount).
    expect(satuL("IPAddressDeny")).toBe("any");
    expect(satuL("RestrictAddressFamilies")).toBe("AF_UNIX");
    // S2: mencakup salin bundle + anggaran git clone (BATAS_KLON_MS 240 dtk) + langkah pra lain.
    expect(satuL("TimeoutStartSec")).toBe("300");
  });
});

describe("templat per slot", () => {
  it.each(["p1", "p2", "rev", "plan"])("kotak %s hanya berbeda di User/Group", (slot) => {
    const t = urai(baca(`systemd/seneschal-kotak-${slot}@.service`));
    expect(t.get("User")).toEqual([`seneschal-agent-${slot}`]);
    expect(t.get("Group")).toEqual([`seneschal-agent-${slot}`]);
    expect([...t.keys()].sort()).toEqual(["Description", "Documentation", "Group", "User"]);
  });
  it.each(["p1", "p2", "rev", "plan"])(
    "luar %s tanpa User (root) dan tanpa properti sendiri",
    (slot) => {
      const t = urai(baca(`systemd/seneschal-sesi-${slot}@.service`));
      expect([...t.keys()].sort()).toEqual(["Description", "Documentation"]);
    },
  );
});

describe("seneschal.slice", () => {
  const s = urai(baca("systemd/seneschal.slice"));
  it.each([
    ["CPUQuota", "200%"],
    ["MemoryMax", "8G"],
    ["ManagedOOMMemoryPressure", "kill"],
  ])("%s=%s", (k, v) => {
    expect(s.get(k)).toEqual([v]);
  });
});

describe("tmpfiles.d/seneschal.conf (invarian K6/N2/J4)", () => {
  it("baris persis: socket per slot setgid grup pribadi, log milik root", () => {
    const baris = baca("tmpfiles.d/seneschal.conf")
      .split("\n")
      .map((b) => b.trim().replace(/\s+/g, " "))
      .filter((b) => b !== "" && !b.startsWith("#"));
    expect(baris).toEqual([
      "d /run/seneschal 0755 root root -",
      "d /run/seneschal/jembatan 0755 root root -",
      "d /run/seneschal/jembatan/p1 2750 seneschal seneschal-agent-p1 -",
      "d /run/seneschal/jembatan/p2 2750 seneschal seneschal-agent-p2 -",
      "d /run/seneschal/jembatan/rev 2750 seneschal seneschal-agent-rev -",
      "d /run/seneschal/jembatan/plan 2750 seneschal seneschal-agent-plan -",
      "d /run/seneschal/egress 0755 root root -",
      "d /run/seneschal/egress/p1 2750 seneschal-egress seneschal-agent-p1 -",
      "d /run/seneschal/egress/p2 2750 seneschal-egress seneschal-agent-p2 -",
      "d /run/seneschal/egress/rev 2750 seneschal-egress seneschal-agent-rev -",
      "d /run/seneschal/egress/plan 2750 seneschal-egress seneschal-agent-plan -",
      // Bacaan kuota 7 hari: ditulis egress, dibaca daemon lewat grup `seneschal` (setgid: berkas bergrup seneschal).
      "d /run/seneschal/kuota 2750 seneschal-egress seneschal -",
      "d /var/log/seneschal 0750 root seneschal -",
      "d /var/log/seneschal/sesi 0750 root seneschal 30d",
      "d /var/lib/seneschal 0700 seneschal seneschal -",
      // Cache deps offline: milik root, tanpa umur (entri yang di-bind sesi tak boleh disapu tmpfiles).
      "d /var/cache/seneschal 0755 root root -",
      "d /var/cache/seneschal/deps 0755 root root -",
    ]);
  });
  it("seneschal-pwa.conf terpisah (A2): grup hermes-pwa baru ada setelah MG/PWA", () => {
    const baris = baca("tmpfiles.d/seneschal-pwa.conf")
      .split("\n")
      .map((b) => b.trim().replace(/\s+/g, " "))
      .filter((b) => b !== "" && !b.startsWith("#"));
    expect(baris).toEqual(["d /run/seneschal/pwa 2750 seneschal hermes-pwa -"]);
  });
});

describe("penagihan (riset ToS M5b): tak ada jalur autentikasi API berbayar dari env systemd", () => {
  it("unit daemon UnsetEnvironment ⊇ ENV_TERLARANG (nama persis, #107); awalan ANTHROPIC_*/CLAUDE_CODE_* lain tak di-unset → daemon gagal-tertutup RAHASIA_DI_ENV", () => {
    const u = (DAEMON.get("UnsetEnvironment") ?? []).join(" ").split(" ");
    for (const k of ENV_TERLARANG) expect(u, k).toContain(k);
  });
  const WAJIB = [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
  ];
  it.each([
    ["kotak 10-sandbox.conf", DROPIN],
    ["unit luar 10-luar.conf", LUAR],
    ["daemon seneschal.service", DAEMON],
    ["egress seneschal-egress.service", urai(baca("systemd/seneschal-egress.service"))],
  ])(
    "%s: UnsetEnvironment memuat variabel penagihan bernama (awalan lain = gagal-tertutup di daemon/matriks); tanpa Environment ANTHROPIC_/CLAUDE_",
    (_n, u) => {
      expect((u.get("UnsetEnvironment") ?? []).join(" ").split(" ")).toEqual(
        expect.arrayContaining(WAJIB),
      );
      for (const v of [...(u.get("Environment") ?? []), ...(u.get("PassEnvironment") ?? [])])
        expect(v).not.toMatch(/ANTHROPIC_|CLAUDE_/);
      expect(u.get("EnvironmentFile")).toBeUndefined();
    },
  );
});

describe("seneschal.service (daemon M5b: user seneschal, hardening, LoadCredential)", () => {
  const satuD = (k: string) => {
    const v = DAEMON.get(k);
    expect(v, k).toHaveLength(1);
    return (v as string[])[0] as string;
  };
  it.each([
    ["Type", "exec"],
    ["User", "seneschal"],
    ["Group", "seneschal"],
    ["Restart", "on-failure"],
    ["UMask", "0077"],
    ["LimitCORE", "0"],
    ["KillMode", "mixed"],
    ["NoNewPrivileges", "yes"],
    ["RestrictSUIDSGID", "yes"],
    ["CapabilityBoundingSet", ""],
    ["AmbientCapabilities", ""],
    ["ProtectSystem", "strict"],
    ["ProtectHome", "yes"],
    ["PrivateTmp", "yes"],
    ["PrivateDevices", "yes"],
    ["PrivateIPC", "yes"],
    ["ProtectKernelTunables", "yes"],
    ["ProtectKernelModules", "yes"],
    ["ProtectKernelLogs", "yes"],
    ["ProtectControlGroups", "yes"],
    ["ProtectClock", "yes"],
    ["ProtectHostname", "yes"],
    ["LockPersonality", "yes"],
    ["RestrictRealtime", "yes"],
    ["RestrictNamespaces", "yes"],
    ["RemoveIPC", "yes"],
    ["SystemCallArchitectures", "native"],
    ["SystemCallFilter", "@system-service"],
    ["SystemCallErrorNumber", "EPERM"],
    ["RestrictAddressFamilies", "AF_UNIX AF_INET AF_INET6"],
  ])("%s=%s", (k, v) => {
    expect(satuD(k)).toBe(v);
  });
  it("ExecStart: node + titik masuk `daemon --status-dir` = DIR_STATUS_BAWAAN", () => {
    expect(satuD("ExecStart")).toBe(
      `/usr/bin/node --max-old-space-size=1024 /usr/local/lib/seneschal/orkestrator/dist/bin/seneschal.js daemon --status-dir ${DIR_STATUS_BAWAAN}`,
    );
  });
  it("S13: rahasia hanya lewat LoadCredential dari /etc/seneschal (bukan env/berkas env)", () => {
    expect(DAEMON.get("LoadCredential")).toEqual([
      "github-token:/etc/seneschal/github-token",
      "cairn-agent-token:/etc/seneschal/cairn-agent-token",
      "cairn-system-token:/etc/seneschal/cairn-system-token",
    ]);
    for (const k of ["Environment", "EnvironmentFile", "PassEnvironment", "SetCredential"])
      expect(DAEMON.get(k), k).toBeUndefined();
  });
  it("L5/U2: tanpa ProtectProc/ProcSubset; tanpa PrivateUsers (polkit/uid); tanpa PrivateNetwork", () => {
    for (const k of ["ProtectProc", "ProcSubset", "PrivateUsers", "PrivateNetwork", "DynamicUser"])
      expect(DAEMON.get(k), k).toBeUndefined();
  });
  it("J1: helper peer bisa dieksekusi dari unit (tanpa NoExecPaths/ExecPaths, lib tak tertutup, seccomp @system-service)", () => {
    expect(HELPER_PEER_BAWAAN).toBe("/usr/local/lib/seneschal/seneschal-peer");
    for (const k of ["NoExecPaths", "ExecPaths", "TemporaryFileSystem", "PrivatePIDs"])
      expect(DAEMON.get(k), k).toBeUndefined();
    const tutup = (DAEMON.get("InaccessiblePaths") ?? []).join(" ").split(" ");
    for (const x of tutup) {
      const j = x.replace(/^-/, "");
      expect(HELPER_PEER_BAWAAN.startsWith(`${j}/`) || HELPER_PEER_BAWAAN === j, x).toBe(false);
    }
    // getsockopt (@network-io), poll (@io-event), execve (@process), openat/read (@file-system/@basic-io).
    expect(DAEMON.get("SystemCallFilter")).toEqual(["@system-service"]);
    expect(baca("systemd/seneschal.service")).toContain("J1: daemon men-spawn helper");
  });
  it("tulis hanya status, spool sesi, karantina, socket jembatan/PWA; rahasia tak terjangkau", () => {
    // W2 review #101: karantina bundle (seneschal 0700, project 1000) wajib bisa ditulis daemon.
    expect(satuD("ReadWritePaths").split(" ")).toEqual([
      DIR_STATUS_BAWAAN,
      `${DIR_SPOOL_BAWAAN}/sesi`,
      `${DIR_SPOOL_BAWAAN}/karantina`,
      "/run/seneschal/jembatan",
      "-/run/seneschal/pwa",
    ]);
    const tak = satuD("InaccessiblePaths").split(" ");
    for (const x of ["-/etc/seneschal", "-/etc/seneschal-sesi", "-/etc/cairn"])
      expect(tak).toContain(x);
    // W1 review #101: daemon membaca keluar/ dan HEAD clone di akar/<slot>/<id> → akar read-only, bukan
    // tertutup, dan bukan tulis.
    const akar = `${DIR_SPOOL_BAWAAN}/akar`;
    for (const x of [...tak, ...satuD("ReadWritePaths").split(" ")])
      expect(x.replace(/^-/, "").startsWith(akar), x).toBe(false);
    expect(tak.map((x) => x.replace(/^-/, ""))).not.toContain(DIR_SPOOL_BAWAAN);
    expect(satuD("RequiresMountsFor").split(" ")).toEqual(
      expect.arrayContaining([DIR_SPOOL_BAWAAN, DIR_STATUS_BAWAAN, "/var/log/seneschal"]),
    );
  });
  it("IPAddressDeny menutup metadata/privat tetapi tidak loopback (Cairn 127.0.0.1, stub DNS)", () => {
    const d = satuD("IPAddressDeny").split(" ");
    for (const x of [
      "link-local",
      "multicast",
      "10.0.0.0/8",
      "172.16.0.0/12",
      "192.168.0.0/16",
      "100.64.0.0/10",
      "fc00::/7",
    ])
      expect(d).toContain(x);
    expect(d).not.toContain("localhost");
    expect(d).not.toContain("any");
  });
  it("TimeoutStopSec >= plafon kendali PWA (> BATAS_SYSTEMCTL_JOB_MS); restart berbatas", () => {
    const stop = dtkSystemd(satuD("TimeoutStopSec"));
    expect(stop).toBeGreaterThanOrEqual(BATAS_PWA_BAWAAN.plafonKendaliMs);
    expect(stop).toBeGreaterThan(BATAS_SYSTEMCTL_JOB_MS);
    expect(Number(satuD("StartLimitBurst"))).toBeGreaterThan(0);
    expect(dtkSystemd(satuD("StartLimitIntervalSec"))).toBeGreaterThan(0);
  });
});

describe("seneschal-egress.service (L6, N4)", () => {
  const e = urai(baca("systemd/seneschal-egress.service"));
  it.each([
    ["User", "seneschal-egress"],
    ["LoadCredential", "claude-oauth:/etc/seneschal-sesi/claude-oauth"],
    ["ExecStart", "/usr/bin/node --max-old-space-size=256 /usr/local/lib/seneschal/egress.mjs"],
    ["NoNewPrivileges", "yes"],
    ["CapabilityBoundingSet", ""],
    ["ProtectSystem", "strict"],
    ["ReadWritePaths", "/run/seneschal/egress -/run/seneschal/kuota"],
    ["RestrictAddressFamilies", "AF_UNIX AF_INET AF_INET6"],
    ["LimitCORE", "0"],
    ["LimitNOFILE", "4096"],
  ])("%s=%s", (k, v) => {
    expect(e.get(k)).toEqual([v]);
  });
  it("tanpa NODE_ENV/Environment: opsi khusus tes egress (ujiIzinkanPipelining) tak pernah aktif", () => {
    expect(e.get("Environment")).toBeUndefined();
    expect(e.get("EnvironmentFile")).toBeUndefined();
    const kode = readFileSync(join(import.meta.dirname, "../../../deploy/lib/egress.mjs"), "utf8");
    expect(kode.match(/ujiIzinkanPipelining/g)?.length).toBe(1);
    expect(kode).toContain('o.ujiIzinkanPipelining === true && process.env.NODE_ENV === "test"');
  });
  it("crash berulang tidak membuat unit gagal permanen (StartLimitIntervalSec=0, Restart)", () => {
    expect(e.get("StartLimitIntervalSec")).toEqual(["0"]);
    expect(e.get("Restart")).toEqual(["on-failure"]);
  });
  it("IPAddressAllow hanya stub resolver 127.0.0.53 (DNS hulu), tak ada alamat lain", () => {
    expect(e.get("IPAddressAllow")).toEqual(["127.0.0.53/32"]);
  });
  it("IPAddressDeny menutup loopback/privat/link-local/CGNAT/ULA", () => {
    const d = (e.get("IPAddressDeny") ?? []).join(" ").split(/\s+/);
    for (const x of [
      "localhost",
      "link-local",
      "10.0.0.0/8",
      "172.16.0.0/12",
      "192.168.0.0/16",
      "100.64.0.0/10",
      "fc00::/7",
    ]) {
      expect(d).toContain(x);
    }
  });
  it("daemon/sesi tak bisa membaca state seneschal dari proxy (InaccessiblePaths)", () => {
    const d = (e.get("InaccessiblePaths") ?? []).join(" ");
    for (const x of ["/etc/seneschal", "/var/lib/seneschal", "/var/spool/seneschal"])
      expect(d).toContain(x);
  });
});

/** Rentang waktu systemd sederhana ("300", "300s", "5min", "5min 30s") → ms; bentuk lain → galat (tes gagal). */
function dtkSystemd(v: string): number {
  let ms = 0;
  for (const b of v.trim().split(/\s+/)) {
    const m = /^(\d+)(s|sec|min)?$/.exec(b);
    if (!m) throw new Error(`rentang waktu tak didukung: ${v}`);
    ms += Number(m[1] as string) * (m[2] === "min" ? 60_000 : 1000);
  }
  return ms;
}

describe("batas klien systemctl daemon selaras dengan unit luar (#87 × #88)", () => {
  const nilai = (k: string) => {
    const v = LUAR.get(k);
    expect(v, k).toHaveLength(1);
    return dtkSystemd((v as string[])[0] as string);
  };
  const mulai = nilai("TimeoutStartSec");
  const henti = nilai("TimeoutStopSec");

  it("BATAS_SYSTEMCTL_JOB_MS > TimeoutStartSec dan > TimeoutStopSec unit luar", () => {
    expect(BATAS_SYSTEMCTL_JOB_MS).toBeGreaterThan(mulai);
    expect(BATAS_SYSTEMCTL_JOB_MS).toBeGreaterThan(henti);
  });

  it("job start yang pranya gagal (pra + pasca di ExecStopPost) tak terpotong klien", () => {
    // Job `start` baru selesai saat unit inactive/failed, jadi pasca ikut dihitung; margin >= 30 dtk.
    expect(BATAS_SYSTEMCTL_JOB_MS).toBeGreaterThanOrEqual(mulai + henti + 30_000);
  });

  it("plafonKendaliMs PWA > BATAS_SYSTEMCTL_JOB_MS", () => {
    expect(BATAS_PWA_BAWAAN.plafonKendaliMs).toBeGreaterThan(BATAS_SYSTEMCTL_JOB_MS);
  });

  it("pengurai rentang waktu: bentuk tak dikenal ditolak", () => {
    expect(dtkSystemd("300")).toBe(300_000);
    expect(dtkSystemd("5min 30s")).toBe(330_000);
    expect(() => dtkSystemd("infinity")).toThrow();
    expect(() => dtkSystemd("1h")).toThrow();
  });

  // Susulan #88: angka di dokumen/komentar (dibaca manusia dan hermes-client, docs/api-pwa.md) tak boleh basi
  // ketika BATAS_SYSTEMCTL_JOB_MS / plafon PWA / TimeoutStopSec berubah.
  it("angka timeout di docs, README, dan komentar src sama dengan konstanta dan 10-luar.conf", () => {
    const AKAR = join(DEPLOY, "..");
    const ORK = join(AKAR, "packages/orchestrator");
    const berkas = [
      ...readdirSync(join(AKAR, "docs"))
        .filter((n) => n.endsWith(".md"))
        .map((n) => join(AKAR, "docs", n)),
      join(ORK, "README.md"),
      join(DEPLOY, "README.md"),
      ...readdirSync(join(DEPLOY, "lib"))
        .filter((n) => n.endsWith(".mjs") || n.endsWith(".cjs"))
        .map((n) => join(DEPLOY, "lib", n)),
      ...readdirSync(join(ORK, "src"), { recursive: true })
        .map(String)
        .filter((n) => n.endsWith(".ts"))
        .map((n) => join(ORK, "src", n)),
    ];
    const ATURAN: [string, RegExp, number][] = [
      ["plafon kendali", /plafon[^.|\n]{0,40}?(\d+) dtk/gi, BATAS_PWA_BAWAAN.plafonKendaliMs],
      [
        "BATAS_SYSTEMCTL_JOB_MS",
        /BATAS_SYSTEMCTL_JOB_MS`\)?\s*(?:=\s*|\()?(\d+) dtk/g,
        BATAS_SYSTEMCTL_JOB_MS,
      ],
      ["klien systemctl", /klien `?systemctl[^.|\n]{0,30}?(\d+) dtk/g, BATAS_SYSTEMCTL_JOB_MS],
      ["TimeoutStopSec unit luar", /TimeoutStopSec` unit(?: luar)? \((\d+) dtk/g, henti],
      ["BATAS + 60 = plafon", /\+ 60 = (\d+) dtk/g, BATAS_PWA_BAWAAN.plafonKendaliMs],
    ];
    const salah: string[] = [];
    const jumlah = new Map<string, number>();
    for (const f of berkas) {
      const isi = readFileSync(f, "utf8");
      for (const [nama, re, ms] of ATURAN) {
        for (const m of isi.matchAll(re)) {
          jumlah.set(nama, (jumlah.get(nama) ?? 0) + 1);
          if (Number(m[1]) * 1000 !== ms)
            salah.push(`${f.slice(AKAR.length)}: ${m[0]} (harus ${ms / 1000} dtk)`);
        }
      }
    }
    // Bentuk `TimeoutStopSec=N`/`TimeoutStartSec=N`: unit yang dimaksud = kata kunci terdekat sebelumnya di
    // baris yang sama ("kotak" → 10-sandbox.conf; "unit daemon"/"seneschal.service" → seneschal.service;
    // "luar"/"sesi" atau tanpa kata kunci → 10-luar.conf).
    const nilaiKotak = (k: string) => dtkSystemd(satu(k) as string);
    // Unit daemon tanpa TimeoutStartSec = bawaan systemd 90 dtk.
    const nilaiDaemon = (k: string, bawaan: number) => {
      const v = DAEMON.get(k);
      return v ? dtkSystemd(v[0] as string) : bawaan;
    };
    const UNIT = {
      TimeoutStartSec: {
        kotak: nilaiKotak("TimeoutStartSec"),
        luar: mulai,
        daemon: nilaiDaemon("TimeoutStartSec", 90_000),
      },
      TimeoutStopSec: {
        kotak: nilaiKotak("TimeoutStopSec"),
        luar: henti,
        daemon: nilaiDaemon("TimeoutStopSec", 90_000),
      },
    };
    const jumlahUnit = { kotak: 0, luar: 0, daemon: 0 };
    for (const f of berkas) {
      for (const baris of readFileSync(f, "utf8").split("\n")) {
        for (const m of baris.matchAll(/(TimeoutSt(?:art|op)Sec)=(\d+)/g)) {
          const awal = baris.slice(0, m.index).toLowerCase();
          const pos = {
            kotak: awal.lastIndexOf("kotak"),
            daemon: Math.max(
              awal.lastIndexOf("unit daemon"),
              awal.lastIndexOf("seneschal.service"),
            ),
            luar: Math.max(awal.lastIndexOf("luar"), awal.lastIndexOf("sesi")),
          };
          const unit =
            (["kotak", "daemon"] as const).find(
              (u) => pos[u] >= 0 && pos[u] === Math.max(pos.kotak, pos.daemon, pos.luar),
            ) ?? "luar";
          jumlahUnit[unit]++;
          const harus = UNIT[m[1] as keyof typeof UNIT][unit];
          if (Number(m[2]) * 1000 !== harus)
            salah.push(`${f.slice(AKAR.length)}: ${m[0]} (unit ${unit}, harus ${harus / 1000})`);
        }
      }
    }
    expect(salah).toEqual([]);
    expect(jumlahUnit.kotak).toBeGreaterThan(0);
    expect(jumlahUnit.daemon).toBeGreaterThan(0);
    expect(jumlahUnit.luar).toBeGreaterThanOrEqual(5);
    // Pola masih menemukan sebutannya (bukan lolos karena tak ada yang cocok).
    for (const [nama] of ATURAN) expect(jumlah.get(nama) ?? 0, nama).toBeGreaterThan(0);
    expect(jumlah.get("plafon kendali")).toBeGreaterThanOrEqual(3);
    expect(jumlah.get("BATAS_SYSTEMCTL_JOB_MS")).toBeGreaterThanOrEqual(4);
  });
});
