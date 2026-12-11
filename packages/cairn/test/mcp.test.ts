import type { AddressInfo } from "node:net";
import { type ServerType, serve } from "@hono/node-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buatApp } from "../src/http/app.js";
import { KlienCairn } from "../src/mcp/client.js";
import { buatServerMcp } from "../src/mcp/server.js";
import { Ledger } from "../src/service/ledger.js";
import { AGENT, events, majukan } from "./helpers.js";

const TOKEN = {
  owner: "owner-token-0123456789abcdef0123456789",
  system: "system-token-0123456789abcdef012345678",
  agent: "agent-token-0123456789abcdef0123456789",
};

let server: ServerType;
let url: string;
const ledger = Ledger.buka(":memory:");

beforeAll(async () => {
  await new Promise<void>((siap) => {
    server = serve(
      { fetch: buatApp({ ledger, token: TOKEN }).fetch, port: 0, hostname: "127.0.0.1" },
      () => siap(),
    );
  });
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});

async function klienMcp(opsi: { fetch?: typeof fetch } = {}) {
  const klien = new KlienCairn({
    url,
    token: TOKEN.agent,
    pelaku: "claude-uji",
    jedaMs: 1,
    ...opsi,
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buatServerMcp(klien).connect(a);
  const c = new Client({ name: "uji", version: "0" });
  await c.connect(b);
  const panggil = async (name: string, args: Record<string, unknown>) => {
    const r = (await c.callTool({ name, arguments: args })) as {
      content: { text: string }[];
      isError?: boolean;
    };
    return { isError: r.isError ?? false, data: JSON.parse(r.content[0]?.text ?? "null") };
  };
  return { c, panggil };
}

function dataAwal() {
  const p = ledger.projects.create(AGENT, {
    nama: "MCP",
    tujuan: "Uji MCP",
    repo: "adamramadhn/mcp",
  });
  const t = ledger.tasks.create(AGENT, { project: p.id, judul: "Login" });
  return { project: p.id, task: t.id };
}

describe("server MCP Cairn", () => {
  test("hanya lima tool, semuanya berawalan cairn_", async () => {
    const { c } = await klienMcp();
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "cairn_create_pending",
      "cairn_enqueue_pr",
      "cairn_get_digest",
      "cairn_list_waiting_approvals",
      "cairn_resolve_pending",
    ]);
  });

  test("cairn_list_waiting_approvals", async () => {
    const { project, task } = dataAwal();
    const a = ledger.approvals.create(AGENT, {
      task,
      jenis: "spec",
      kartu: { keputusan: "Setujui spec?" },
    });
    const { panggil } = await klienMcp();
    const r = await panggil("cairn_list_waiting_approvals", { project });
    expect(r.data.map((x: { id: string }) => x.id)).toEqual([a.id]);
    expect(r.data[0].kartu).toEqual({ keputusan: "Setujui spec?" });
  });

  test("cairn_create_pending lalu cairn_resolve_pending", async () => {
    const { project, task } = dataAwal();
    const { panggil } = await klienMcp();
    const p = await panggil("cairn_create_pending", {
      project,
      task_asal: task,
      judul: "Rate limit",
      alasan: "Butuh Redis",
      blocking_for: "rilis",
    });
    expect(p.isError).toBe(false);
    expect(p.data.id).toMatch(/^PND-\d+$/);
    const r = await panggil("cairn_resolve_pending", {
      pending_id: p.data.id,
      pr: "adamramadhn/mcp#1",
    });
    expect(r.data).toMatchObject({ status: "resolved", resolved_oleh: "adamramadhn/mcp#1" });
    const e = ledger.core.db
      .prepare("SELECT pelaku, peran FROM event WHERE aksi = 'pending.dibuat' AND rujukan = ?")
      .get(p.data.id);
    expect(e).toEqual({ pelaku: "claude-uji", peran: "agent" });
  });

  test("galat aturan dikembalikan sebagai isError dengan kode dan detail", async () => {
    const { project, task } = dataAwal();
    const { panggil } = await klienMcp();
    const r = await panggil("cairn_create_pending", {
      project,
      task_asal: task,
      judul: "x",
      alasan: "",
      blocking_for: "rilis",
    });
    expect(r.isError).toBe(true);
    expect(r.data).toMatchObject({ status: 422, kode: "VALIDASI" });
    const q = await panggil("cairn_enqueue_pr", { task, branch: "feat/x", base: "main" });
    expect(q.data).toMatchObject({ status: 409, kode: "GERBANG" });
  });

  test("cairn_enqueue_pr dan cairn_get_digest", async () => {
    const { project, task } = dataAwal();
    majukan(ledger, task, "review");
    const { panggil } = await klienMcp();
    const q = await panggil("cairn_enqueue_pr", { task, branch: "feat/login", base: "main" });
    expect(q.data).toMatchObject({ task, status: "ready", repo: "adamramadhn/mcp" });
    const d = await panggil("cairn_get_digest", { project });
    expect(d.data.digest).toContain("Tujuan: Uji MCP");
  });

  test("jawaban hilang di jaringan: klien mengulang dengan Idempotency-Key yang sama, tanpa duplikat", async () => {
    const { project, task } = dataAwal();
    let panggilan = 0;
    const fetchRapuh: typeof fetch = async (input, init) => {
      const res = await fetch(input, init);
      panggilan++;
      if (panggilan === 1) throw new TypeError("koneksi terputus sebelum respons diterima");
      return res;
    };
    const { panggil } = await klienMcp({ fetch: fetchRapuh });
    const sebelum = events(ledger, "pending.dibuat").length;
    const r = await panggil("cairn_create_pending", {
      project,
      task_asal: task,
      judul: "Ulang",
      alasan: "uji",
      blocking_for: "none",
    });
    expect(r.isError).toBe(false);
    expect(panggilan).toBe(2);
    expect(events(ledger, "pending.dibuat").length).toBe(sebelum + 1);
  });

  test("idempotency_key eksplisit menahan duplikat antar panggilan tool", async () => {
    const { project, task } = dataAwal();
    const { panggil } = await klienMcp();
    const args = {
      project,
      task_asal: task,
      judul: "Sama",
      alasan: "uji",
      blocking_for: "none",
      idempotency_key: "agent-ulang-1",
    };
    const a = await panggil("cairn_create_pending", args);
    const b = await panggil("cairn_create_pending", args);
    expect(b.data.id).toBe(a.data.id);
  });

  test("token agent tetap tidak bisa memutuskan approval walau memanggil REST langsung", async () => {
    const { task } = dataAwal();
    const a = ledger.approvals.create(AGENT, { task, jenis: "spec", kartu: "x" });
    const klien = new KlienCairn({ url, token: TOKEN.agent });
    await expect(
      klien.post(`/ledger/approvals/${a.id}/decide`, { keputusan: "setuju" }),
    ).rejects.toMatchObject({
      status: 403,
      kode: "TERLARANG",
    });
    const owner = new KlienCairn({ url, token: TOKEN.owner });
    await owner.post(`/ledger/approvals/${a.id}/decide`, { keputusan: "setuju" });
    expect(ledger.approvals.get(a.id).diputuskan_oleh).toBe("cairn-mcp");
  });
});
