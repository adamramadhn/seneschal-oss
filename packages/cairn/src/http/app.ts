import { createHash, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { CairnError, HTTP_STATUS, validasi } from "../domain/errors.js";
import type { Konteks } from "../domain/peran.js";
import { idempoten } from "../service/core.js";
import type { Ledger } from "../service/ledger.js";
import { peranDariHeader, type TokenPeran } from "./auth.js";
import { BODY_MAKS_KB_BAWAAN, bacaBodyTerbatas } from "./body.js";
import { saringNilai, saringTeks } from "./saring.js";

type Env = { Variables: { ctx: Konteks; body: unknown; mentah: string } };

export interface OpsiApp {
  ledger: Ledger;
  token: TokenPeran;
  /** Batas body POST dalam byte (CAIRN_BODY_MAKS_KB × 1024). Bawaan 64 KiB. */
  bodyMaksByte?: number;
}

const STATUS_APPROVAL = ["waiting", "decided", "dibatalkan"] as const;
const STATUS_PENDING = ["open", "resolved"] as const;

function pilihan<T extends string>(
  nilai: string | undefined,
  boleh: readonly T[],
  nama: string,
): T | undefined {
  if (nilai === undefined || nilai === "") return undefined;
  if (!(boleh as readonly string[]).includes(nilai))
    throw validasi(`${nama} harus salah satu dari: ${boleh.join(", ")}`);
  return nilai as T;
}

/** API REST ledger Cairn (bagian 6), ditambah endpoint yang disepakati untuk fase 1. */
export function buatApp({
  ledger: l,
  token,
  bodyMaksByte = BODY_MAKS_KB_BAWAAN * 1024,
}: OpsiApp): Hono<Env> {
  const app = new Hono<Env>();

  /**
   * Pesan galat ke klien disaring (tanpa host/IP/port internal, path, atau stack); log server
   * tetap rinci. Galat tak terduga hanya mendapat `ref` untuk dicocokkan dengan log.
   */
  app.onError((e, c) => {
    if (e instanceof CairnError) {
      // Body yang ditolak tidak dibaca habis: koneksi ditutup agar klien keep-alive tidak memakai
      // ulang soket yang masih berisi sisa body (tanpa ini permintaan berikutnya bisa "hang up").
      if (e.kode === "TERLALU_BESAR") c.header("Connection", "close");
      return c.json(
        {
          error: {
            kode: e.kode,
            pesan: saringTeks(e.message),
            detail: e.detail ? saringNilai(e.detail) : null,
          },
        },
        HTTP_STATUS[e.kode] as ContentfulStatusCode,
      );
    }
    const ref = randomUUID();
    if (e instanceof HTTPException && e.status < 500) {
      console.warn(`[cairn] permintaan ditolak ref=${ref} status=${e.status}:`, e.message);
      return c.json(
        {
          error: { kode: "PERMINTAAN", pesan: "permintaan tidak dapat diproses", detail: { ref } },
        },
        e.status,
      );
    }
    console.error(`[cairn] galat internal ref=${ref} ${c.req.method} ${c.req.path}:`, e);
    return c.json(
      { error: { kode: "INTERNAL", pesan: "kesalahan internal", detail: { ref } } },
      500,
    );
  });

  app.get("/health", (c) => c.json({ ok: true, layanan: "cairn" }));

  app.use("/ledger/*", async (c, next) => {
    const peran = peranDariHeader(c.req.header("authorization"), token);
    if (!peran) throw new CairnError("TIDAK_TEROTENTIKASI", "token tidak ada atau tidak dikenal");
    // Peran readonly: hanya GET/HEAD, ditolak sebelum body dibaca. Service juga memeriksa izin.
    if (peran === "readonly" && c.req.method !== "GET" && c.req.method !== "HEAD") {
      throw new CairnError("TERLARANG", "peran readonly hanya boleh membaca (GET)", {
        peran,
      });
    }
    const pelaku = (c.req.header("x-cairn-actor") ?? "").trim().slice(0, 200) || peran;
    c.set("ctx", { peran, pelaku });
    if (c.req.method === "POST") {
      // Batas ukuran diperiksa setelah token dan peran (401/403 tidak membaca body), sebelum
      // parse JSON dan hash Idempotency-Key: body yang ditolak tidak meninggalkan apa pun.
      const mentah = await bacaBodyTerbatas(c.req.raw, bodyMaksByte);
      let body: unknown = {};
      if (mentah.trim()) {
        try {
          body = JSON.parse(mentah);
        } catch {
          throw validasi("body bukan JSON yang valid");
        }
      }
      c.set("mentah", mentah);
      c.set("body", body);
    }
    await next();
  });

  /**
   * POST yang mendukung Idempotency-Key: kunci + isi sama → respons tersimpan tanpa efek ganda
   * (header `Idempotent-Replayed: true`); kunci sama dengan isi/rute lain → 422.
   */
  const idem = (
    c: import("hono").Context<Env>,
    status: 200 | 201,
    fn: (ctx: Konteks, body: unknown) => unknown,
  ) => {
    const ctx = c.get("ctx");
    const hash = createHash("sha256")
      .update(`${c.req.method} ${c.req.path}\n${c.get("mentah")}`)
      .digest("hex");
    const hasil = idempoten(l.core, ctx, c.req.header("idempotency-key"), hash, () => ({
      status,
      body: fn(ctx, c.get("body")),
    }));
    if (hasil.replay) c.header("Idempotent-Replayed", "true");
    return c.json(hasil.body as object, hasil.status as ContentfulStatusCode);
  };

  /** POST yang membuat sesuatu: 201, mendukung Idempotency-Key. */
  const buat = (fn: (ctx: Konteks, body: unknown) => unknown) => (c: import("hono").Context<Env>) =>
    idem(c, 201, fn);

  // Project
  app.get("/ledger/projects", (c) => c.json(l.projects.list()));
  app.post(
    "/ledger/projects",
    buat((ctx, b) => l.projects.create(ctx, b)),
  );
  app.get("/ledger/projects/:id", (c) => c.json(l.projects.get(c.req.param("id"))));
  app.get("/ledger/projects/:id/digest", (c) => c.json(l.digest.get(c.req.param("id"))));
  app.get("/ledger/projects/:id/release-gate", (c) =>
    c.json(l.pending.gerbangRilis(c.req.param("id"))),
  );

  // Task
  app.get("/ledger/tasks", (c) =>
    c.json(l.tasks.list({ project: c.req.query("project") || undefined })),
  );
  app.post(
    "/ledger/tasks",
    buat((ctx, b) => l.tasks.create(ctx, b)),
  );
  app.get("/ledger/tasks/:id", (c) => c.json(l.tasks.get(c.req.param("id"))));
  app.post("/ledger/tasks/:id/transition", (c) =>
    c.json(l.tasks.transisi(c.get("ctx"), c.req.param("id"), c.get("body"))),
  );
  // Status akhir `dibatalkan` (owner/system, alasan wajib). Idempotency-Key didukung; tanpa kunci pun
  // pengiriman ulang dengan alasan sama mengembalikan task apa adanya (200).
  app.post("/ledger/tasks/:id/cancel", (c) =>
    idem(c, 200, (ctx, b) => l.tasks.batalkan(ctx, c.req.param("id"), b)),
  );

  // Approval
  app.get("/ledger/approvals", (c) =>
    c.json(
      l.approvals.list({
        status: pilihan(c.req.query("status"), STATUS_APPROVAL, "status"),
        project: c.req.query("project") || undefined,
      }),
    ),
  );
  app.post(
    "/ledger/approvals",
    buat((ctx, b) => l.approvals.create(ctx, b)),
  );
  app.get("/ledger/approvals/:id", (c) => c.json(l.approvals.get(c.req.param("id"))));
  app.post("/ledger/approvals/:id/decide", (c) =>
    idem(c, 200, (ctx, b) => l.approvals.decide(ctx, c.req.param("id"), b)),
  );

  // Pending
  app.get("/ledger/pending", (c) =>
    c.json(
      l.pending.list({
        project: c.req.query("project") || undefined,
        status: pilihan(c.req.query("status"), STATUS_PENDING, "status"),
      }),
    ),
  );
  app.post(
    "/ledger/pending",
    buat((ctx, b) => l.pending.create(ctx, b)),
  );
  app.get("/ledger/pending/:id", (c) => c.json(l.pending.get(c.req.param("id"))));
  app.post("/ledger/pending/:id/resolve", (c) =>
    c.json(l.pending.resolve(c.get("ctx"), c.req.param("id"), c.get("body"))),
  );

  // Antrean
  app.get("/ledger/queue", (c) =>
    c.json(l.queue.list({ project: c.req.query("project") || undefined })),
  );
  app.post(
    "/ledger/queue",
    buat((ctx, b) => l.queue.enqueue(ctx, b)),
  );
  app.get("/ledger/queue/:task", (c) => c.json(l.queue.get(c.req.param("task"))));
  // Idempotency-Key (W2a): replay transisi (mis. `merged`) dengan kunci + body sama → 200 jawaban
  // pertama, bukan 409 "sudah merged" yang memicu alarm pasca-merge palsu di daemon.
  app.post("/ledger/queue/:task/transition", (c) =>
    idem(c, 200, (ctx, b) => l.queue.transisi(ctx, c.req.param("task"), b)),
  );
  app.post("/ledger/queue/:task/requeue", (c) =>
    c.json(l.queue.requeue(c.get("ctx"), c.req.param("task"), c.get("body"))),
  );

  // Kunci repo (repo di body karena mengandung "/")
  app.get("/ledger/locks", (c) => c.json(l.locks.list()));
  app.post("/ledger/locks/acquire", (c) => c.json(l.locks.acquire(c.get("ctx"), c.get("body"))));
  app.post("/ledger/locks/heartbeat", (c) =>
    c.json(l.locks.heartbeat(c.get("ctx"), c.get("body"))),
  );
  app.post("/ledger/locks/release", (c) => c.json(l.locks.release(c.get("ctx"), c.get("body"))));

  // Event
  app.get("/ledger/events", (c) => {
    const limit = c.req.query("limit");
    return c.json(
      l.events.list({ since: c.req.query("since"), limit: limit ? Number(limit) : undefined }),
    );
  });

  app.notFound((c) =>
    c.json(
      {
        error: {
          kode: "TIDAK_DITEMUKAN",
          pesan: saringTeks(`rute ${c.req.method} ${c.req.path.slice(0, 200)} tidak ada`),
          detail: null,
        },
      },
      404,
    ),
  );

  return app;
}
