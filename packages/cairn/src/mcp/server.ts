import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { saringNilai, saringTeks } from "../http/saring.js";
import { GalatCairn, type KlienCairn } from "./client.js";

const idKunci = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe(
    "Opsional. Pakai nilai yang sama saat mengulang permintaan agar tidak terjadi duplikat.",
  );

function hasil(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

/**
 * Galat untuk agent: tanpa URL/host/port Cairn, path, atau stack. Galat jaringan dirinci hanya
 * di stderr server MCP (log host MCP).
 */
function gagal(e: unknown) {
  let teks: string;
  if (e instanceof GalatCairn) {
    teks = JSON.stringify(
      {
        status: e.status,
        kode: e.kode,
        pesan: saringTeks(e.message),
        detail: saringNilai(e.detail),
      },
      null,
      2,
    );
  } else {
    console.error("cairn-mcp: gagal menghubungi Cairn:", e);
    teks = "gagal menghubungi Cairn (server tidak terjangkau); detail ada di log server MCP";
  }
  return { content: [{ type: "text" as const, text: teks }], isError: true };
}

const bungkus =
  <A>(fn: (args: A) => Promise<unknown>) =>
  async (args: A) => {
    try {
      return hasil(await fn(args));
    } catch (e) {
      return gagal(e);
    }
  };

/**
 * Server MCP Cairn untuk agent. Sengaja tidak ada tool untuk memutuskan approval, requeue,
 * atau transisi antrean; itu hak owner/system dan juga ditolak REST untuk token agent.
 */
export function buatServerMcp(klien: KlienCairn): McpServer {
  const server = new McpServer({ name: "cairn", version: "0.1.0" });

  server.registerTool(
    "cairn_list_waiting_approvals",
    {
      title: "Daftar approval yang menunggu",
      description:
        "Approval berstatus waiting di ledger Cairn (tidak pernah kedaluwarsa). Bisa disaring per project.",
      inputSchema: { project: z.string().optional().describe("ID project, mis. PRJ-1") },
    },
    bungkus(async ({ project }) => {
      const q = new URLSearchParams({ status: "waiting" });
      if (project) q.set("project", project);
      return klien.get(`/ledger/approvals?${q}`);
    }),
  );

  server.registerTool(
    "cairn_create_pending",
    {
      title: "Catat pending",
      description:
        "Wajib dipanggil SEBELUM menunda sesuatu. Mengembalikan ID PND-n; tulis TODO di kode sebagai TODO(PND-n). " +
        "blocking_for: 'task:T-n' menahan task itu masuk review, 'rilis' menahan gerbang rilis, 'none' tidak menahan.",
      inputSchema: {
        project: z.string().describe("ID project, mis. PRJ-1"),
        task_asal: z.string().describe("Task tempat penundaan terjadi, mis. T-3"),
        judul: z.string(),
        alasan: z.string(),
        blocking_for: z.string().describe("rilis | none | task:<id>"),
        idempotency_key: idKunci,
      },
    },
    bungkus(async ({ idempotency_key, ...body }) =>
      klien.buat("/ledger/pending", body, idempotency_key),
    ),
  );

  server.registerTool(
    "cairn_resolve_pending",
    {
      title: "Selesaikan pending",
      description: "Menandai pending selesai dengan rujukan PR. Idempoten untuk PR yang sama.",
      inputSchema: {
        pending_id: z.string().describe("ID pending, mis. PND-4"),
        pr: z.string().describe("Rujukan PR, mis. owner/repo#12 atau URL"),
      },
    },
    bungkus(async ({ pending_id, pr }) =>
      klien.post(`/ledger/pending/${encodeURIComponent(pending_id)}/resolve`, { pr }),
    ),
  );

  server.registerTool(
    "cairn_enqueue_pr",
    {
      title: "Masukkan PR ke antrean merge",
      description:
        "Task harus berstatus review dan tidak blocked. depends_on (ID task) digabung ke dependensi task; " +
        "maksimal 100 ID per permintaan dan 100 dependensi total per task (lebih dari itu ditolak 422). " +
        "item menjadi ready otomatis setelah semua dependensi merged. Hanya proses antrean yang melakukan merge.",
      inputSchema: {
        task: z.string(),
        branch: z.string(),
        base: z.string(),
        depends_on: z.array(z.string()).optional(),
        idempotency_key: idKunci,
      },
    },
    bungkus(async ({ idempotency_key, ...body }) =>
      klien.buat("/ledger/queue", body, idempotency_key),
    ),
  );

  server.registerTool(
    "cairn_get_digest",
    {
      title: "Digest project",
      description:
        "Ringkasan project (maks 200 kata): tujuan, kondisi, lima keputusan terakhir, pending terbuka.",
      inputSchema: { project: z.string().describe("ID project, mis. PRJ-1") },
    },
    bungkus(async ({ project }) =>
      klien.get(`/ledger/projects/${encodeURIComponent(project)}/digest`),
    ),
  );

  return server;
}
