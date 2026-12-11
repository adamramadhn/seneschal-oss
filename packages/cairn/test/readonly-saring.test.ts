import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, test, vi } from "vitest";
import { CairnError } from "../src/domain/errors.js";
import { buatApp } from "../src/http/app.js";
import { peranDariHeader, validasiToken } from "../src/http/auth.js";
import { bacaKonfig } from "../src/http/config.js";
import { saringNilai, saringTeks } from "../src/http/saring.js";
import { KlienCairn } from "../src/mcp/client.js";
import { buatServerMcp } from "../src/mcp/server.js";
import { Ledger } from "../src/service/ledger.js";
import { events, majukan } from "./helpers.js";

const TOKEN = {
  owner: "owner-token-0123456789abcdef0123456789",
  system: "system-token-0123456789abcdef012345678",
  agent: "agent-token-0123456789abcdef0123456789",
};
const RO = "readonly-token-0123456789abcdef01234567";

afterEach(() => vi.restoreAllMocks());

function siap(token: Parameters<typeof buatApp>[0]["token"] = { ...TOKEN, readonly: RO }) {
  const ledger = Ledger.buka(":memory:");
  const app = buatApp({ ledger, token });
  const minta = async (auth: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: {
        authorization: `Bearer ${auth}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const teks = await res.text();
    return { status: res.status, teks, body: JSON.parse(teks) };
  };
  return { ledger, minta };
}

describe("peran readonly: konfigurasi token", () => {
  test("opsional; bila ada wajib ≥ 32 karakter dan berbeda dari token lain", () => {
    expect(validasiToken(TOKEN).readonly).toBeUndefined();
    expect(validasiToken({ ...TOKEN, readonly: RO }).readonly).toBe(RO);
    expect(() => validasiToken({ ...TOKEN, readonly: "pendek" })).toThrow(/readonly minimal 32/);
    expect(() => validasiToken({ ...TOKEN, readonly: TOKEN.owner })).toThrow(
      /readonly harus berbeda/,
    );
    const pesan = (() => {
      try {
        validasiToken({ ...TOKEN, readonly: TOKEN.agent });
      } catch (e) {
        return (e as Error).message;
      }
    })();
    expect(pesan).not.toContain(TOKEN.agent);
  });

  test("CAIRN_TOKEN_READONLY dari env; kosong berarti tidak aktif", () => {
    const env = {
      CAIRN_TOKEN_OWNER: TOKEN.owner,
      CAIRN_TOKEN_SYSTEM: TOKEN.system,
      CAIRN_TOKEN_AGENT: TOKEN.agent,
    };
    expect(bacaKonfig(env).token.readonly).toBeUndefined();
    expect(bacaKonfig({ ...env, CAIRN_TOKEN_READONLY: "" }).token.readonly).toBeUndefined();
    expect(bacaKonfig({ ...env, CAIRN_TOKEN_READONLY: RO }).token.readonly).toBe(RO);
  });

  test("peran readonly hanya dikenali bila dikonfigurasi", () => {
    expect(peranDariHeader(`Bearer ${RO}`, { ...TOKEN, readonly: RO })).toBe("readonly");
    expect(peranDariHeader(`Bearer ${RO}`, TOKEN)).toBeNull();
    expect(peranDariHeader(`Bearer ${TOKEN.owner}`, { ...TOKEN, readonly: RO })).toBe("owner");
  });
});

describe("peran readonly: hanya GET", () => {
  test("semua rute GET boleh; semua POST 403 tanpa mengubah ledger", async () => {
    const { ledger, minta } = siap();
    const p = await minta(TOKEN.agent, "POST", "/ledger/projects", {
      nama: "K",
      tujuan: "x",
      repo: "a/b",
    });
    const t = await minta(TOKEN.agent, "POST", "/ledger/tasks", { project: p.body.id, judul: "T" });
    majukan(ledger, t.body.id, "review");
    const a = await minta(TOKEN.agent, "POST", "/ledger/approvals", {
      task: t.body.id,
      jenis: "sensitif",
      kartu: "x",
    });
    const pnd = await minta(TOKEN.agent, "POST", "/ledger/pending", {
      project: p.body.id,
      task_asal: t.body.id,
      judul: "j",
      alasan: "a",
      blocking_for: "rilis",
    });

    for (const path of [
      "/ledger/projects",
      `/ledger/projects/${p.body.id}`,
      `/ledger/projects/${p.body.id}/digest`,
      `/ledger/projects/${p.body.id}/release-gate`,
      "/ledger/tasks",
      `/ledger/tasks/${t.body.id}`,
      "/ledger/approvals?status=waiting",
      `/ledger/approvals/${a.body.id}`,
      "/ledger/pending",
      `/ledger/pending/${pnd.body.id}`,
      "/ledger/queue",
      "/ledger/locks",
      "/ledger/events?since=0",
    ]) {
      expect((await minta(RO, "GET", path)).status, path).toBe(200);
    }

    const sebelum = events(ledger).length;
    for (const [path, body] of [
      ["/ledger/projects", { nama: "x", tujuan: "y" }],
      ["/ledger/tasks", { project: p.body.id, judul: "x" }],
      [`/ledger/tasks/${t.body.id}/transition`, { status: "build" }],
      ["/ledger/approvals", { task: t.body.id, jenis: "spec", kartu: "x" }],
      [`/ledger/approvals/${a.body.id}/decide`, { keputusan: "setuju" }],
      [
        "/ledger/pending",
        { project: p.body.id, task_asal: t.body.id, judul: "j", alasan: "a", blocking_for: "none" },
      ],
      [`/ledger/pending/${pnd.body.id}/resolve`, { pr: "#1" }],
      ["/ledger/queue", { task: t.body.id, branch: "b", base: "main" }],
      [`/ledger/queue/${t.body.id}/transition`, { status: "ci" }],
      [`/ledger/queue/${t.body.id}/requeue`, {}],
      ["/ledger/locks/acquire", { repo: "a/b", holder: "h" }],
      ["/ledger/locks/heartbeat", { repo: "a/b", token: "x" }],
      ["/ledger/locks/release", { repo: "a/b", token: "x" }],
    ] as const) {
      const r = await minta(RO, "POST", path, body);
      expect(r.status, path).toBe(403);
      expect(r.body.error.kode).toBe("TERLARANG");
    }
    for (const m of ["PUT", "PATCH", "DELETE"]) {
      expect((await minta(RO, m, "/ledger/projects")).status).toBe(403);
    }
    expect(events(ledger)).toHaveLength(sebelum);
    expect(ledger.core.db.prepare("SELECT COUNT(*) AS n FROM idempotency").get()).toEqual({ n: 0 });
    expect(ledger.approvals.get(a.body.id).status).toBe("waiting");
  });

  test("izin juga dicek di service (bukan hanya HTTP)", () => {
    const ledger = Ledger.buka(":memory:");
    const ro = { peran: "readonly" as const, pelaku: "dasbor" };
    expect(() => ledger.projects.create(ro, { nama: "x", tujuan: "y" })).toThrow(CairnError);
    expect(ledger.projects.list()).toEqual([]);
  });

  test("tanpa CAIRN_TOKEN_READONLY, token apa pun selain tiga peran → 401", async () => {
    const { minta } = siap(TOKEN);
    expect((await minta(RO, "GET", "/ledger/projects")).status).toBe(401);
  });
});

describe("penyaring pesan galat", () => {
  test("menghapus URL, IP, host:port, localhost, path sistem, dan stack", () => {
    const kotor = [
      "gagal ke http://cairn.internal:7420/ledger x",
      "connect ECONNREFUSED 127.0.0.1:7420",
      "connect ECONNREFUSED [::1]:7420 dan ::1",
      "host db.subnet1.contoh.vcn:5432 mati",
      "resolve db.subnet1.contoh.vcn gagal",
      "resolve db.subnet1.contoh.oraclevcn.com gagal",
      "localhost:3000 tidak menjawab",
      "SQLITE_CANTOPEN: /opt/seneschal/data/cairn.db dan /var/lib/cairn/x.db",
      "file:///etc/cairn/env.conf",
      "Error: boom\n    at fn (/root/wt/x/src/a.ts:1:2)\n    at node:internal/process:3:4",
    ].join(" | ");
    const bersih = saringTeks(kotor);
    for (const bocor of [
      "cairn.internal",
      "127.0.0.1",
      "::1",
      "7420",
      "db.subnet1.contoh.vcn",
      "contoh.oraclevcn.com",
      "5432",
      "localhost",
      "/opt",
      "/var/lib",
      "/etc/cairn",
      "/root",
      "node:internal",
      "a.ts",
    ]) {
      expect(bersih, bocor).not.toContain(bocor);
    }
    expect(bersih).toContain("Error: boom");
  });

  test("data domain tidak tersentuh", () => {
    const pesan =
      "repo adamramadhn/kerangka-api, blocking_for: task:T-1, PND-3, APR-12 oleh a@b.id " +
      "pada 2026-12-04T00:00:00.000Z; rute GET /ledger/approvals/APR-1 tidak ada";
    expect(saringTeks(pesan)).toBe(pesan);
    expect(saringNilai({ a: ["10.1.2.3:80", { b: "PRJ-1" }], n: 3 })).toEqual({
      a: ["[host]", { b: "PRJ-1" }],
      n: 3,
    });
  });

  test("galat tak terduga: klien hanya dapat 500 + ref; log server tetap rinci", async () => {
    const { ledger, minta } = siap();
    const asli =
      "SQLITE_IOERR /opt/seneschal/cairn.db di 127.0.0.1:7420\n    at Statement.run (/opt/seneschal/node_modules/x.js:1:1)";
    vi.spyOn(ledger.projects, "list").mockImplementation(() => {
      throw new Error(asli);
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await minta(TOKEN.agent, "GET", "/ledger/projects");
    expect(r.status).toBe(500);
    expect(r.body.error).toMatchObject({ kode: "INTERNAL", pesan: "kesalahan internal" });
    expect(r.body.error.detail.ref).toMatch(/^[0-9a-f-]{36}$/);
    for (const bocor of ["/opt", "127.0.0.1", "7420", "SQLITE", "Statement"]) {
      expect(r.teks).not.toContain(bocor);
    }
    const dicatat = JSON.stringify(log.mock.calls.map((c) => c.map(String)));
    expect(dicatat).toContain(r.body.error.detail.ref);
    expect(dicatat).toContain("/opt/seneschal/cairn.db");
  });

  test("CairnError yang memuat alamat internal ikut disaring (pesan + detail)", async () => {
    const { ledger, minta } = siap();
    vi.spyOn(ledger.locks, "list").mockImplementation(() => {
      throw new CairnError(
        "KONFLIK",
        "upstream http://10.0.0.5:7420/x gagal, lihat /var/log/cairn.log",
        {
          host: "cairn.vcn.internal:7420",
          repo: "adamramadhn/kerangka-api",
        },
      );
    });
    const r = await minta(TOKEN.agent, "GET", "/ledger/locks");
    expect(r.status).toBe(409);
    expect(r.body.error.pesan).toBe("upstream [url] gagal, lihat [path]");
    expect(r.body.error.detail).toEqual({ host: "[host]", repo: "adamramadhn/kerangka-api" });
  });

  test("MCP: galat jaringan tidak membocorkan URL/host/port Cairn ke agent", async () => {
    const galatJaringan = Object.assign(new TypeError("fetch failed"), {
      cause: new Error("connect ECONNREFUSED 127.0.0.1:7420"),
    });
    const klien = new KlienCairn({
      url: "http://cairn.internal:7420",
      token: TOKEN.agent,
      jedaMs: 1,
      fetch: async () => {
        throw galatJaringan;
      },
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const [a, b] = InMemoryTransport.createLinkedPair();
    await buatServerMcp(klien).connect(a);
    const c = new Client({ name: "uji", version: "0" });
    await c.connect(b);
    const r = (await c.callTool({ name: "cairn_get_digest", arguments: { project: "PRJ-1" } })) as {
      content: { text: string }[];
      isError?: boolean;
    };
    expect(r.isError).toBe(true);
    const teks = r.content[0]?.text ?? "";
    expect(teks).toMatch(/gagal menghubungi Cairn/);
    for (const bocor of ["cairn.internal", "7420", "127.0.0.1", TOKEN.agent]) {
      expect(teks).not.toContain(bocor);
    }
    expect(log).toHaveBeenCalled();
    await c.close();
  });

  test("MCP: pesan GalatCairn dari server lama yang bocor tetap disaring", async () => {
    const klien = new KlienCairn({
      url: "http://127.0.0.1:1",
      token: TOKEN.agent,
      fetch: async () =>
        Response.json(
          {
            error: { kode: "INTERNAL", pesan: "gagal buka /opt/seneschal/cairn.db", detail: null },
          },
          { status: 500 },
        ),
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await buatServerMcp(klien).connect(a);
    const c = new Client({ name: "uji", version: "0" });
    await c.connect(b);
    const r = (await c.callTool({ name: "cairn_get_digest", arguments: { project: "PRJ-1" } })) as {
      content: { text: string }[];
    };
    expect(JSON.parse(r.content[0]?.text ?? "{}")).toMatchObject({ pesan: "gagal buka [path]" });
    await c.close();
  });
});
