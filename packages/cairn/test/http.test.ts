import { describe, expect, test } from "vitest";
import { buatApp } from "../src/http/app.js";
import { validasiToken } from "../src/http/auth.js";
import { Ledger } from "../src/service/ledger.js";
import { events, jamPalsu } from "./helpers.js";

const TOKEN = {
  owner: "owner-token-0123456789abcdef0123456789",
  system: "system-token-0123456789abcdef012345678",
  agent: "agent-token-0123456789abcdef0123456789",
};
type Peran = keyof typeof TOKEN;

function siap() {
  const jam = jamPalsu();
  const ledger = Ledger.buka(":memory:", { now: jam.now });
  const app = buatApp({ ledger, token: TOKEN });
  const minta = async (
    peran: Peran | null,
    method: string,
    path: string,
    body?: unknown,
    header: Record<string, string> = {},
  ) => {
    const res = await app.request(path, {
      method,
      headers: {
        ...(peran ? { authorization: `Bearer ${TOKEN[peran]}` } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...header,
      },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    // biome-ignore lint/suspicious/noExplicitAny: respons uji dibaca bebas
    return { status: res.status, body: (await res.json()) as any, header: res.headers };
  };
  return { ledger, app, minta, jam };
}

/** Project + task di status kontrak, siap untuk approval kontrak. */
async function projectDanTask(minta: ReturnType<typeof siap>["minta"]) {
  const p = await minta("agent", "POST", "/ledger/projects", {
    nama: "Kerangka",
    tujuan: "Login sederhana",
    repo: "adamramadhn/kerangka-api",
  });
  const t = await minta("agent", "POST", "/ledger/tasks", { project: p.body.id, judul: "Login" });
  return { project: p.body.id as string, task: t.body.id as string };
}

async function keReview(minta: ReturnType<typeof siap>["minta"], task: string) {
  for (const jenis of ["spec", "kontrak"]) {
    const a = await minta("agent", "POST", "/ledger/approvals", { task, jenis, kartu: "x" });
    await minta("owner", "POST", `/ledger/approvals/${a.body.id}/decide`, { keputusan: "setuju" });
  }
  for (const status of ["desain", "kontrak", "build", "review"]) {
    const r = await minta("agent", "POST", `/ledger/tasks/${task}/transition`, { status });
    expect(r.status).toBe(200);
  }
}

describe("konfigurasi token", () => {
  test("tiga token wajib, minimal 32 karakter, dan saling berbeda", () => {
    expect(validasiToken(TOKEN)).toEqual(TOKEN);
    expect(() => validasiToken({ ...TOKEN, agent: undefined })).toThrow(/agent wajib/);
    expect(() => validasiToken({ ...TOKEN, agent: "pendek" })).toThrow(/minimal 32/);
    expect(() => validasiToken({ ...TOKEN, agent: TOKEN.owner })).toThrow(/berbeda/);
  });
});

describe("autentikasi", () => {
  test("tanpa token atau token tak dikenal: 401", async () => {
    const { minta } = siap();
    expect((await minta(null, "GET", "/ledger/projects")).status).toBe(401);
    const r = await minta(null, "GET", "/ledger/projects", undefined, {
      authorization: "Bearer salah-salah-salah",
    });
    expect(r.status).toBe(401);
    expect(r.body.error.kode).toBe("TIDAK_TEROTENTIKASI");
  });

  test("/health tanpa token", async () => {
    const { minta } = siap();
    expect((await minta(null, "GET", "/health")).body).toEqual({ ok: true, layanan: "cairn" });
  });
});

describe("otorisasi per peran (token agent)", () => {
  test("agent mendapat 403 saat memutuskan approval", async () => {
    const { minta } = siap();
    const { task } = await projectDanTask(minta);
    const a = await minta("agent", "POST", "/ledger/approvals", {
      task,
      jenis: "spec",
      kartu: "x",
    });
    const r = await minta("agent", "POST", `/ledger/approvals/${a.body.id}/decide`, {
      keputusan: "setuju",
    });
    expect(r.status).toBe(403);
    expect(r.body.error.kode).toBe("TERLARANG");
    expect((await minta("agent", "GET", `/ledger/approvals/${a.body.id}`)).body.status).toBe(
      "waiting",
    );
  });

  test("agent mendapat 403 saat memutuskan waiver", async () => {
    const { minta } = siap();
    const { project, task } = await projectDanTask(minta);
    const p = await minta("agent", "POST", "/ledger/pending", {
      project,
      task_asal: task,
      judul: "Rate limit",
      alasan: "ditunda",
      blocking_for: `task:${task}`,
    });
    const a = await minta("agent", "POST", "/ledger/approvals", {
      jenis: "tunda",
      pending_id: p.body.id,
      gerbang: "task",
      kartu: "waiver",
    });
    const r = await minta("agent", "POST", `/ledger/approvals/${a.body.id}/decide`, {
      keputusan: "setuju",
    });
    expect(r.status).toBe(403);
    expect((await minta("agent", "GET", `/ledger/pending/${p.body.id}`)).body.waivers).toEqual([]);
  });

  test("agent (dan owner) mendapat 403 saat memindah task ke merged; system boleh", async () => {
    const { minta } = siap();
    const { task } = await projectDanTask(minta);
    await keReview(minta, task);
    expect(
      (await minta("agent", "POST", `/ledger/tasks/${task}/transition`, { status: "merged" }))
        .status,
    ).toBe(403);
    expect(
      (await minta("owner", "POST", `/ledger/tasks/${task}/transition`, { status: "merged" }))
        .status,
    ).toBe(403);
    const r = await minta("system", "POST", `/ledger/tasks/${task}/transition`, {
      status: "merged",
    });
    expect(r.body.status).toBe("merged");
  });

  test("agent mendapat 403 untuk requeue, transisi antrean, dan kunci repo", async () => {
    const { minta } = siap();
    const { task } = await projectDanTask(minta);
    await keReview(minta, task);
    await minta("agent", "POST", "/ledger/queue", { task, branch: "feat/login", base: "main" });
    expect(
      (await minta("agent", "POST", `/ledger/queue/${task}/transition`, { status: "halted" }))
        .status,
    ).toBe(403);
    expect((await minta("agent", "POST", `/ledger/queue/${task}/requeue`)).status).toBe(403);
    expect(
      (await minta("agent", "POST", "/ledger/locks/acquire", { repo: "a/b", holder: "x" })).status,
    ).toBe(403);
  });

  test("X-Cairn-Actor dicatat apa adanya tetapi tidak memberi hak", async () => {
    const { minta, ledger } = siap();
    const { task } = await projectDanTask(minta);
    const a = await minta("agent", "POST", "/ledger/approvals", {
      task,
      jenis: "spec",
      kartu: "x",
    });
    const r = await minta(
      "agent",
      "POST",
      `/ledger/approvals/${a.body.id}/decide`,
      { keputusan: "setuju" },
      {
        "x-cairn-actor": "owner",
      },
    );
    expect(r.status).toBe(403);
    await minta(
      "agent",
      "POST",
      "/ledger/pending",
      { project: "PRJ-1", task_asal: task, judul: "j", alasan: "a", blocking_for: "none" },
      {
        "x-cairn-actor": "claude@vps",
      },
    );
    const e = ledger.core.db
      .prepare("SELECT pelaku, peran FROM event WHERE aksi = 'pending.dibuat'")
      .get();
    expect(e).toEqual({ pelaku: "claude@vps", peran: "agent" });
  });
});

describe("Idempotency-Key", () => {
  test("pending: permintaan ulang dengan kunci sama mengembalikan hasil yang sama tanpa duplikat", async () => {
    const { minta, ledger } = siap();
    const { project, task } = await projectDanTask(minta);
    const body = { project, task_asal: task, judul: "j", alasan: "a", blocking_for: "rilis" };
    const k = { "idempotency-key": "pending-001" };
    const r1 = await minta("agent", "POST", "/ledger/pending", body, k);
    const r2 = await minta("agent", "POST", "/ledger/pending", body, k);
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r2.body).toEqual(r1.body);
    expect(r2.header.get("idempotent-replayed")).toBe("true");
    expect(ledger.pending.list()).toHaveLength(1);
    expect(events(ledger, "pending.dibuat")).toHaveLength(1);
  });

  test("approval dan enqueue juga idempoten", async () => {
    const { minta, ledger } = siap();
    const { task } = await projectDanTask(minta);
    const a = { task, jenis: "sensitif", kartu: { keputusan: "migrasi" } };
    await minta("agent", "POST", "/ledger/approvals", a, { "idempotency-key": "apr-1" });
    await minta("agent", "POST", "/ledger/approvals", a, { "idempotency-key": "apr-1" });
    expect(ledger.approvals.list()).toHaveLength(1);
    await minta("owner", "POST", `/ledger/approvals/APR-1/decide`, { keputusan: "setuju" });
    await keReview(minta, task);
    const q = { task, branch: "feat/login", base: "main" };
    const q1 = await minta("agent", "POST", "/ledger/queue", q, { "idempotency-key": "q-1" });
    const q2 = await minta("agent", "POST", "/ledger/queue", q, { "idempotency-key": "q-1" });
    expect(q2.body).toEqual(q1.body);
    expect(events(ledger, "queue.masuk")).toHaveLength(1);
  });

  test("permintaan bersamaan dengan kunci sama hanya membuat satu record", async () => {
    const { minta, ledger } = siap();
    const { project, task } = await projectDanTask(minta);
    const body = { project, task_asal: task, judul: "j", alasan: "a", blocking_for: "none" };
    const hasil = await Promise.all(
      Array.from({ length: 5 }, () =>
        minta("agent", "POST", "/ledger/pending", body, { "idempotency-key": "k-sama" }),
      ),
    );
    expect(new Set(hasil.map((h) => h.body.id)).size).toBe(1);
    expect(ledger.pending.list()).toHaveLength(1);
  });

  test("kunci sama dengan isi berbeda: 422", async () => {
    const { minta } = siap();
    const { project, task } = await projectDanTask(minta);
    const body = { project, task_asal: task, judul: "j", alasan: "a", blocking_for: "none" };
    await minta("agent", "POST", "/ledger/pending", body, { "idempotency-key": "k" });
    const r = await minta(
      "agent",
      "POST",
      "/ledger/pending",
      { ...body, judul: "lain" },
      { "idempotency-key": "k" },
    );
    expect(r.status).toBe(422);
  });

  test("tanpa kunci: dua permintaan membuat dua record", async () => {
    const { minta, ledger } = siap();
    const { project, task } = await projectDanTask(minta);
    const body = { project, task_asal: task, judul: "j", alasan: "a", blocking_for: "none" };
    await minta("agent", "POST", "/ledger/pending", body);
    await minta("agent", "POST", "/ledger/pending", body);
    expect(ledger.pending.list()).toHaveLength(2);
  });

  test("kunci dicakup per peran", async () => {
    const { minta, ledger } = siap();
    const { project, task } = await projectDanTask(minta);
    const body = { project, task_asal: task, judul: "j", alasan: "a", blocking_for: "none" };
    await minta("agent", "POST", "/ledger/pending", body, { "idempotency-key": "k" });
    await minta("owner", "POST", "/ledger/pending", body, { "idempotency-key": "k" });
    expect(ledger.pending.list()).toHaveLength(2);
  });

  test("permintaan gagal tidak disimpan, sehingga boleh diulang setelah diperbaiki", async () => {
    const { minta, ledger } = siap();
    const { project, task } = await projectDanTask(minta);
    const body = { project, task_asal: task, judul: "j", alasan: "a", blocking_for: "task:T-99" };
    expect(
      (await minta("agent", "POST", "/ledger/pending", body, { "idempotency-key": "k" })).status,
    ).toBe(404);
    await minta("agent", "POST", "/ledger/tasks", { project, judul: "lain" });
    const r = await minta(
      "agent",
      "POST",
      "/ledger/pending",
      { ...body, blocking_for: "task:T-2" },
      { "idempotency-key": "k2" },
    );
    expect(r.status).toBe(201);
    expect(ledger.pending.list()).toHaveLength(1);
  });
});

describe("pemetaan error dan alur REST", () => {
  test("404, 409 GERBANG dengan detail, 422 validasi dan JSON rusak", async () => {
    const { minta } = siap();
    const { task } = await projectDanTask(minta);
    expect((await minta("agent", "GET", "/ledger/tasks/T-99")).status).toBe(404);
    expect((await minta("agent", "GET", "/ledger/tidak-ada")).status).toBe(404);
    for (const status of ["desain", "kontrak"]) {
      await minta("agent", "POST", `/ledger/tasks/${task}/transition`, { status });
    }
    const g = await minta("agent", "POST", `/ledger/tasks/${task}/transition`, { status: "build" });
    expect(g.status).toBe(409);
    expect(g.body.error).toMatchObject({
      kode: "GERBANG",
      detail: { approval_kurang: ["spec", "kontrak"] },
    });
    expect((await minta("agent", "POST", "/ledger/pending", "{rusak")).status).toBe(422);
    expect((await minta("agent", "GET", "/ledger/approvals?status=menunggu")).status).toBe(422);
  });

  test("alur penuh: approval, pending, antrean, kunci, merge, digest, event", async () => {
    const { minta } = siap();
    const { project, task } = await projectDanTask(minta);

    const a = await minta("agent", "POST", "/ledger/approvals", {
      task,
      jenis: "spec",
      kartu: "x",
    });
    const waiting = await minta("owner", "GET", "/ledger/approvals?status=waiting");
    expect(waiting.body.map((x: { id: string }) => x.id)).toEqual([a.body.id]);
    await minta("owner", "POST", `/ledger/approvals/${a.body.id}/decide`, {
      keputusan: "setuju",
      catatan: "ok",
    });
    await keReview(minta, task);

    const p = await minta("agent", "POST", "/ledger/pending", {
      project,
      task_asal: task,
      judul: "Audit log",
      alasan: "ditunda ke rilis berikut",
      blocking_for: "rilis",
    });
    expect(
      (await minta("agent", "GET", `/ledger/projects/${project}/release-gate`)).body.lolos,
    ).toBe(false);
    expect(
      (await minta("agent", "GET", `/ledger/pending?project=${project}&status=open`)).body,
    ).toHaveLength(1);

    await minta("agent", "POST", "/ledger/queue", { task, branch: "feat/login", base: "main" });
    const k = await minta("system", "POST", "/ledger/locks/acquire", {
      repo: "adamramadhn/kerangka-api",
      holder: "q",
    });
    await minta("system", "POST", `/ledger/queue/${task}/transition`, {
      status: "ci",
      token: k.body.token,
    });
    const m = await minta("system", "POST", `/ledger/queue/${task}/transition`, {
      status: "merged",
      token: k.body.token,
    });
    expect(m.body.status).toBe("merged");
    expect((await minta("agent", "GET", `/ledger/tasks/${task}`)).body.status).toBe("merged");

    const d = await minta("agent", "GET", `/ledger/projects/${project}/digest`);
    expect(d.body.digest).toContain("Pending terbuka: 1.");

    await minta("agent", "POST", `/ledger/pending/${p.body.id}/resolve`, {
      pr: "adamramadhn/kerangka-api#2",
    });
    expect(
      (await minta("agent", "GET", `/ledger/projects/${project}/release-gate`)).body.lolos,
    ).toBe(true);

    const semua = await minta("agent", "GET", "/ledger/events");
    const terakhir = semua.body.at(-1).id;
    expect((await minta("agent", "GET", `/ledger/events?since=${terakhir}`)).body).toEqual([]);
    const sebagian = await minta("agent", "GET", `/ledger/events?since=${terakhir - 2}`);
    expect(sebagian.body.map((e: { id: number }) => e.id)).toEqual([terakhir - 1, terakhir]);
    expect((await minta("agent", "GET", "/ledger/events?since=kemarin")).status).toBe(422);
  });
});
