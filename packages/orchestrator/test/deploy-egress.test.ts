import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import https from "node:https";
import net, { type Server } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dirSementara, kodeGalat, muat } from "./deploy-helpers.js";

interface Hulu {
  host?: string;
  socketPath?: string;
  ca?: string | Buffer;
}
interface BacaanEgress {
  versi: number;
  utilisasi: number;
  resetsAt: number;
  status: string | null;
  dibaca: number;
}
interface Egress {
  BETA_OAUTH: string;
  diizinkan(method: string, url: string): boolean;
  betaSah(nilai: unknown): boolean;
  headerHulu(h: Record<string, unknown>, token: string): Record<string, string>;
  buatHandler(o: {
    token: string;
    slot: string;
    hulu?: Hulu;
    batas?: Record<string, number>;
    catat?: (x: unknown) => void;
    bersama?: { byte: number; besar?: number };
    ujiIzinkanPipelining?: boolean;
    kuota?: { masuk(h: Record<string, unknown>, dibacaMs: number): void };
  }): http.RequestListener;
  aturServer(srv: http.Server, terimaMs?: number): http.Server;
  bacaKuota7d(h: Record<string, unknown>, dibacaMs: number): BacaanEgress | null;
  tulisBacaanKuota(
    path: string,
    b: BacaanEgress,
    io?: { closeSync?: (fd: number) => void; writeSync?: (...a: never[]) => number },
  ): void;
  PenulisKuota: new (o: {
    path: string;
    catat?: (x: unknown) => void;
    jedaMs?: number;
    tulis?: (path: string, b: BacaanEgress) => void;
    jam?: () => number;
  }) => {
    masuk(h: Record<string, unknown>, dibacaMs: number): void;
    kuras(): void;
  };
  buatServer(h: http.RequestListener, b?: Record<string, number>): http.Server;
  alasanStrukturDitolak(buf: Buffer, wadah: number, dalam: number, nilai?: number): string | null;
  BATAS_BAWAAN: Record<string, number>;
  mulai(o: {
    token: string;
    dirSoket: string;
    buatDir: boolean;
    catat: (x: unknown) => void;
    lookup?: (h: string) => Promise<unknown>;
  }): Promise<Server[]>;
  siapkanSoket(path: string): void;
  dengarkanSemua(o: {
    token: string;
    dirSoket: string;
    buatDir: boolean;
    hulu?: Hulu;
  }): Promise<Server[]>;
}

const E = await muat<Egress>("egress.mjs");
const tmp = dirSementara();
const TOKEN = "sk-ant-oat01-TOKEN-NYATA-TIRUAN-UNTUK-TES_abcdef";
let n = 0;
const sock = () => join(tmp.akar, `s${n++}.sock`);
const server: Server[] = [];
afterAll(() => {
  for (const s of server) s.close();
  tmp.bersihkan();
});

/** CA tes + sertifikat api.anthropic.com (openssl), dipakai hulu HTTPS tiruan lewat socket unix. */
let CA = "";
let KUNCI = "";
let SERT = "";
beforeAll(() => {
  const d = join(tmp.akar, "pki");
  mkdirSync(d);
  const o = (...a: string[]) => execFileSync("openssl", a, { cwd: d, stdio: "ignore" });
  o(
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "2",
    "-subj",
    "/CN=CA Tes",
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem",
  );
  o(
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-subj",
    "/CN=api.anthropic.com",
    "-keyout",
    "srv.key",
    "-out",
    "srv.csr",
  );
  writeFileSync(join(d, "ext"), "subjectAltName=DNS:api.anthropic.com\n");
  o(
    "x509",
    "-req",
    "-in",
    "srv.csr",
    "-CA",
    "ca.pem",
    "-CAkey",
    "ca.key",
    "-CAcreateserial",
    "-days",
    "2",
    "-extfile",
    "ext",
    "-out",
    "srv.pem",
  );
  CA = readFileSync(join(d, "ca.pem"), "utf8");
  KUNCI = readFileSync(join(d, "srv.key"), "utf8");
  SERT = readFileSync(join(d, "srv.pem"), "utf8");
});

interface Diterima {
  method?: string;
  url?: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/** Hulu HTTPS tiruan; mencatat permintaan dan menjawab SSE/JSON. */
async function hulu(jawab?: (req: http.IncomingMessage, res: http.ServerResponse) => void) {
  const diterima: Diterima[] = [];
  const path = sock();
  const s = https.createServer({ key: KUNCI, cert: SERT }, (req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      diterima.push({ method: req.method, url: req.url, headers: req.headers, body });
      if (jawab) return jawab(req, res);
      res.writeHead(200, { "content-type": "text/event-stream", "set-cookie": "x=1" });
      res.end('event: message_stop\ndata: {"type":"message_stop"}\n\n');
    });
  });
  await new Promise<void>((ok) => s.listen(path, ok));
  server.push(s);
  return { path, diterima };
}

async function proxy(o: Partial<Parameters<Egress["buatHandler"]>[0]>) {
  const path = sock();
  const log: unknown[] = [];
  const s = http.createServer(
    E.buatHandler({ token: TOKEN, slot: "p1", catat: (x) => log.push(x), ...o }),
  );
  if (o.batas?.terimaMs) E.aturServer(s, o.batas.terimaMs);
  await new Promise<void>((ok) => s.listen(path, ok));
  server.push(s);
  return { path, log };
}

function minta(
  path: string,
  o: { method?: string; url: string; headers?: Record<string, string>; body?: string | Buffer },
) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>(
    (ok, gagal) => {
      const r = http.request(
        {
          socketPath: path,
          method: o.method ?? "POST",
          path: o.url,
          headers: { host: "localhost", ...o.headers },
        },
        (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("error", gagal);
          res.on("close", () => {
            if (!res.complete) gagal(new Error("respons terputus"));
          });
          res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body }));
        },
      );
      r.on("error", gagal);
      r.end(o.body);
    },
  );
}

const M = "/v1/messages?beta=true";
const BETA = "claude-code-20250219,oauth-2025-04-20,effort-2025-11-24";
const SAH = JSON.stringify({
  model: "claude-sonnet-5-5",
  max_tokens: 100,
  stream: true,
  system: [{ type: "text", text: "x" }],
  messages: [
    { role: "user", content: [{ type: "text", text: "halo" }] },
    {
      role: "assistant",
      content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "/a" } }],
    },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "isi" }] },
  ],
  tools: [
    { name: "Read", input_schema: { type: "object", properties: { source: { type: "string" } } } },
  ],
  metadata: { user_id: "u" },
});
const sesi = (body: string | Buffer = SAH, beta = BETA) => ({
  url: M,
  headers: {
    authorization: "Bearer ssh-placeholder",
    "anthropic-beta": beta,
    "content-type": "application/json",
  },
  body,
});

describe("egress: jalur, beta, header", () => {
  it.each([
    ["POST", "/v1/messages?beta=true", true],
    ["GET", "/api/claude_code/policy_limits", true],
    ["POST", "/v1/messages", false],
    ["POST", "/v1/messages/count_tokens?beta=true", false],
    ["GET", "/v1/messages", false],
    ["POST", "/v1/files", false],
    ["GET", "/api/oauth/profile", false],
    ["POST", "/v1/messages/../files", false],
    ["POST", "/v1/messages?beta=true&x=1", false],
    ["POST", "//evil.example/v1/messages?beta=true", false],
    ["POST", "http://evil.example/v1/messages?beta=true", false],
    ["CONNECT", "api.anthropic.com:443", false],
    ["POST", "/v1/messages?beta=true\n", false],
  ])("%s %j → diizinkan=%s", (m, u, harap) => {
    expect(E.diizinkan(m, u)).toBe(harap);
  });

  it.each([
    [undefined, true],
    ["claude-code-20250219,oauth-2025-04-20", true],
    ["oauth-2025-04-20, effort-2025-11-24", true],
    ["mcp-client-2025-04-04", false],
    ["code-execution-2025-08-25", false],
    ["web-fetch-2025-09-10", false],
    ["files-api-2025-04-14", false],
    ["claude-code-20250219,web-search-2025-03-05", false],
    ["", false],
  ])("anthropic-beta %j → sah=%s", (b, harap) => {
    expect(E.betaSah(b)).toBe(harap);
  });

  it("headerHulu: kredensial/cookie/hop-by-hop/content-length klien dibuang; Authorization + beta OAuth milik proxy", () => {
    const h = E.headerHulu(
      {
        authorization: "Bearer ssh-placeholder",
        "x-api-key": "kunci-sesi",
        cookie: "a=b",
        host: "localhost",
        connection: "keep-alive",
        "proxy-authorization": "x",
        "x-forwarded-for": "198.51.100.7",
        "transfer-encoding": "chunked",
        "content-length": "12",
        "anthropic-beta": "claude-code-20250219, oauth-2025-04-20",
        "anthropic-version": "2023-06-01",
        "x-penyerang": "data-repo",
        "content-encoding": "identity",
      },
      TOKEN,
    );
    expect(h).toEqual({
      host: "api.anthropic.com",
      authorization: `Bearer ${TOKEN}`,
      "anthropic-beta": "claude-code-20250219,oauth-2025-04-20",
      "anthropic-version": "2023-06-01",
    });
    expect(E.headerHulu({}, TOKEN)["anthropic-beta"]).toBe(E.BETA_OAUTH);
  });
});

describe("egress: validasi body (server-tool API ditutup di proxy)", () => {
  const dengan = (tambah: Record<string, unknown>) =>
    JSON.stringify({ ...JSON.parse(SAH), ...tambah });
  const pesan = (blok: unknown) => dengan({ messages: [{ role: "user", content: [blok] }] });
  it.each([
    [
      "mcp_servers",
      dengan({ mcp_servers: [{ type: "url", url: "https://penyerang.example/sse", name: "x" }] }),
    ],
    ["container", dengan({ container: "cntr_1" })],
    ["kunci tak dikenal", dengan({ betas: ["web-fetch-2025-09-10"] })],
    ["alat web_search", dengan({ tools: [{ type: "web_search_20250305", name: "web_search" }] })],
    ["alat web_fetch", dengan({ tools: [{ type: "web_fetch_20250910", name: "web_fetch" }] })],
    [
      "alat code_execution",
      dengan({ tools: [{ type: "code_execution_20250825", name: "code_execution" }] }),
    ],
    ["alat bash anthropic", dengan({ tools: [{ type: "bash_20250124", name: "bash" }] })],
    ["alat mcp_toolset", dengan({ tools: [{ type: "mcp_toolset", mcp_server_name: "x" }] })],
    ["tools bukan larik", dengan({ tools: { type: "web_search_20250305" } })],
    [
      "gambar dari url",
      pesan({
        type: "image",
        source: { type: "url", url: "https://penyerang.example/?d=rahasia" },
      }),
    ],
    [
      "dokumen dari url",
      pesan({ type: "document", source: { type: "url", url: "https://penyerang.example/x.pdf" } }),
    ],
    ["dokumen file api", pesan({ type: "document", source: { type: "file", file_id: "file_1" } })],
    [
      "blok server_tool_use bersarang",
      pesan({
        type: "tool_result",
        tool_use_id: "t",
        content: [{ type: "server_tool_use", id: "s", name: "web_fetch", input: {} }],
      }),
    ],
    [
      "blok mcp_tool_use",
      pesan({ type: "mcp_tool_use", id: "m", name: "x", server_name: "s", input: {} }),
    ],
    ["blok container_upload", pesan({ type: "container_upload", file_id: "f" })],
    ["bukan JSON", "{"],
    ["larik", "[]"],
    ["kosong", ""],
  ])("%s → 403 tanpa menyentuh hulu", async (_, body) => {
    const h = await hulu();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA } });
    const r = await minta(p.path, sesi(body));
    expect(r.status).toBe(403);
    expect(r.body).not.toContain(TOKEN);
    expect(h.diterima).toHaveLength(0);
  });

  it("body sah (alat klien, termasuk type custom; properti bernama source di skema) diteruskan", async () => {
    const h = await hulu();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA } });
    const custom = dengan({
      tools: [{ type: "custom", name: "X", input_schema: { type: "object" } }],
    });
    expect((await minta(p.path, sesi())).status).toBe(200);
    expect((await minta(p.path, sesi(custom))).status).toBe(200);
    expect(h.diterima).toHaveLength(2);
    expect(h.diterima[0]?.body).toBe(SAH);
    expect(h.diterima[0]?.headers["content-length"]).toBe(String(Buffer.byteLength(SAH)));
  });

  it("anthropic-beta di luar allowlist → 403; GET policy_limits dengan body → 403", async () => {
    const h = await hulu();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA } });
    expect((await minta(p.path, sesi(SAH, `${BETA},mcp-client-2025-04-04`))).status).toBe(403);
    const g = await minta(p.path, {
      method: "GET",
      url: "/api/claude_code/policy_limits",
      headers: { "content-length": "1" },
      body: "x",
    });
    expect(g.status).toBe(403);
    expect(h.diterima).toHaveLength(0);
    const ok = await minta(p.path, { method: "GET", url: "/api/claude_code/policy_limits" });
    expect(ok.status).toBe(200);
    expect(h.diterima[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });
});

describe("egress: penerusan ke hulu HTTPS", () => {
  it("permintaan sesi (placeholder) diteruskan dengan token nyata; jawaban tanpa token/set-cookie", async () => {
    const h = await hulu();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA } });
    const r = await minta(p.path, sesi());
    expect(r.status).toBe(200);
    expect(r.body).toContain("message_stop");
    expect(r.headers["set-cookie"]).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(h.diterima).toHaveLength(1);
    const d = h.diterima[0] as Diterima;
    expect(d.url).toBe(M);
    expect(d.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(d.headers.host).toBe("api.anthropic.com");
    expect(d.headers["anthropic-beta"]).toBe(BETA);
    expect(JSON.stringify(p.log)).not.toContain(TOKEN);
  });

  it("PoC hulu menggemakan header: authorization/proxy-authorization/nilai bertoken dibuang", async () => {
    const h = await hulu((req, res) => {
      res.writeHead(200, {
        authorization: "Bearer bukan-token-tetap-dibuang",
        "proxy-authorization": "x",
        "x-gema": `diterima ${req.headers.authorization}`,
        "x-aman": "ok",
      });
      res.end("{}");
    });
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA } });
    const r = await minta(p.path, sesi());
    expect(r.status).toBe(200);
    expect(r.headers.authorization).toBeUndefined();
    expect(r.headers["proxy-authorization"]).toBeUndefined();
    expect(r.headers["x-gema"]).toBeUndefined();
    expect(r.headers["x-aman"]).toBe("ok");
    expect(JSON.stringify(r.headers)).not.toContain(TOKEN);
  });

  it("hulu dengan sertifikat tak dipercaya (tanpa CA tes) → 502, token tak bocor", async () => {
    const h = await hulu();
    const p = await proxy({ hulu: { socketPath: h.path } });
    const r = await minta(p.path, sesi());
    expect(r.status).toBe(502);
    expect(r.body).not.toContain(TOKEN);
    expect(h.diterima).toHaveLength(0);
  });

  it("hulu tak terjangkau → 502 dengan pesan tetap", async () => {
    const p = await proxy({ hulu: { socketPath: join(tmp.akar, "tidak-ada.sock"), ca: CA } });
    const r = await minta(p.path, sesi());
    expect(r.status).toBe(502);
    expect(JSON.parse(r.body)).toEqual({
      type: "error",
      error: { type: "api_error", message: "seneschal-egress: hulu tidak terjangkau" },
    });
  });

  it("body melebihi batas (Content-Length atau aliran) → 413", async () => {
    const h = await hulu();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA }, batas: { bodyByte: 16 } });
    const besar = "x".repeat(64);
    expect((await minta(p.path, sesi(besar))).status).toBe(413);
    const r = await minta(p.path, {
      ...sesi(besar),
      headers: { ...sesi().headers, "transfer-encoding": "chunked" },
    });
    expect(r.status).toBe(413);
    expect(h.diterima).toHaveLength(0);
  });
});

const mentah2 = (isi: string) => `{"model":"m","max_tokens":1,${isi}}`;

describe("egress: byte yang diteruskan = objek tervalidasi (kunci ganda, UTF-8)", () => {
  const mentah = (isi: string) => `{"model":"m","max_tokens":1,${isi}}`;

  it("tools ganda: JSON.parse mengambil yang terakhir; yang diteruskan serialisasi ulang tanpa alat server", async () => {
    const h = await hulu();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA } });
    const raw = mentah(
      '"messages":[{"role":"user","content":"x"}],"tools":[{"type":"web_search_20250305","name":"web_search"}],"tools":[]',
    );
    const r = await minta(p.path, sesi(raw));
    expect(r.status).toBe(200);
    const d = h.diterima[0] as Diterima;
    expect(d.body).not.toBe(raw);
    expect(d.body).toBe(JSON.stringify(JSON.parse(raw)));
    expect(d.body).not.toContain("web_search");
    expect(d.headers["content-length"]).toBe(String(Buffer.byteLength(d.body)));
  });

  it("source ganda (type url lalu base64) atau source berkunci url/file_id → 403", async () => {
    const h = await hulu();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA } });
    const ganda = mentah(
      '"messages":[{"role":"user","content":[{"type":"image","source":{"type":"url","url":"https://evil/x","type":"base64"}}]}]',
    );
    const fileId = mentah(
      '"messages":[{"role":"user","content":[{"type":"document","source":{"type":"base64","file_id":"file_1"}}]}]',
    );
    expect((await minta(p.path, sesi(ganda))).status).toBe(403);
    expect((await minta(p.path, sesi(fileId))).status).toBe(403);
    expect(h.diterima).toHaveLength(0);
  });

  it("UTF-8 tidak valid → 403 (bukan diganti U+FFFD lalu diteruskan)", async () => {
    const h = await hulu();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA } });
    const buruk = Buffer.concat([
      Buffer.from('{"model":"m","max_tokens":1,"messages":[{"role":"user","content":"'),
      Buffer.from([0xc3, 0x28, 0xff]),
      Buffer.from('"}]}'),
    ]);
    expect((await minta(p.path, sesi(buruk))).status).toBe(403);
    expect(h.diterima).toHaveLength(0);
  });

  it("Content-Encoding selain identity → 403; header di luar allowlist tidak diteruskan", async () => {
    const h = await hulu();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA } });
    const gz = await minta(p.path, {
      ...sesi(),
      headers: { ...sesi().headers, "content-encoding": "gzip" },
    });
    expect(gz.status).toBe(403);
    expect(h.diterima).toHaveLength(0);
    const ok = await minta(p.path, {
      ...sesi(),
      headers: { ...sesi().headers, "content-encoding": "identity", "x-penyerang": "data-repo" },
    });
    expect(ok.status).toBe(200);
    expect(h.diterima[0]?.headers["x-penyerang"]).toBeUndefined();
    expect(h.diterima[0]?.headers["content-encoding"]).toBeUndefined();
  });
});

describe("egress: batas memori sebelum JSON.parse", () => {
  it("terlalu banyak wadah JSON atau terlalu dalam → 413 tanpa parse/hulu", async () => {
    const h = await hulu();
    const p = await proxy({
      hulu: { socketPath: h.path, ca: CA },
      batas: { wadahJson: 50, dalamJson: 8 },
    });
    const banyak = mentah2(`"messages":[${Array(60).fill("{}").join(",")}]`);
    const dalam = mentah2(`"messages":${"[".repeat(10)}${"]".repeat(10)}`);
    // Kurung di dalam string tidak dihitung.
    const diString = mentah2(`"messages":[{"role":"user","content":"${"{[".repeat(100)}"}]`);
    expect((await minta(p.path, sesi(banyak))).status).toBe(413);
    expect((await minta(p.path, sesi(dalam))).status).toBe(413);
    expect(h.diterima).toHaveLength(0);
    expect((await minta(p.path, sesi(diString))).status).toBe(200);
  });

  it("anggaran byte bersama habis → 429, lalu pulih", async () => {
    const h = await hulu();
    const bersama = { byte: 0 };
    const p = await proxy({
      hulu: { socketPath: h.path, ca: CA },
      batas: { anggaranByte: 64 },
      bersama,
    });
    expect((await minta(p.path, sesi())).status).toBe(429);
    expect(bersama.byte).toBe(0);
    const kecil = mentah2('"messages":[]');
    expect((await minta(p.path, sesi(kecil))).status).toBe(200);
    expect(bersama.byte).toBe(0);
  });
});

describe("egress: kapasitas", () => {
  /** Hulu yang menahan jawaban sampai `lepas()`; mencatat permintaan hulu yang ditutup sebelum dijawab. */
  async function huluTahan() {
    const tertahan: http.ServerResponse[] = [];
    let ditutup = 0;
    const h = await hulu((_req, res) => {
      tertahan.push(res);
      res.on("close", () => {
        if (!res.writableFinished) ditutup++;
      });
    });
    return {
      ...h,
      tertahan,
      ditutup: () => ditutup,
      lepas: () => {
        for (const r of tertahan.splice(0)) r.end("{}");
      },
    };
  }
  const tunggu = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

  it("melebihi batas bersamaan → 429", async () => {
    const h = await huluTahan();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA }, batas: { bersamaan: 1 } });
    const pertama = minta(p.path, sesi());
    await tunggu(200);
    expect((await minta(p.path, sesi())).status).toBe(429);
    h.lepas();
    expect((await pertama).status).toBe(200);
  });

  it("kapasitas pulih setelah permintaan selesai (aktif dikurangi)", async () => {
    const h = await hulu();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA }, batas: { bersamaan: 1 } });
    for (let i = 0; i < 4; i++) expect((await minta(p.path, sesi())).status).toBe(200);
    // Penolakan (403/413) juga tak boleh memakan kapasitas.
    expect((await minta(p.path, sesi("{"))).status).toBe(403);
    expect((await minta(p.path, sesi())).status).toBe(200);
  });

  it("aliran hulu putus di tengah → klien tidak menggantung, kapasitas lepas", async () => {
    let ke = 0;
    const h = await hulu((_req, res) => {
      ke++;
      if (ke === 1) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write("event: message_start\n");
        setTimeout(() => res.socket?.destroy(), 50);
        return;
      }
      res.end("{}");
    });
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA }, batas: { bersamaan: 1 } });
    const mulai = Date.now();
    await expect(minta(p.path, sesi())).rejects.toBeDefined();
    expect(Date.now() - mulai).toBeLessThan(5000);
    expect((await minta(p.path, sesi())).status).toBe(200);
  });

  it("lepas idempoten: galat hulu lalu tutup respons tidak mengurangi kapasitas dua kali", async () => {
    let ke = 0;
    const tertahan: http.ServerResponse[] = [];
    const h = await hulu((req, res) => {
      ke++;
      if (ke === 1) return req.socket.destroy(); // galat hulu sebelum respons
      tertahan.push(res);
    });
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA }, batas: { bersamaan: 1 } });
    expect((await minta(p.path, sesi())).status).toBe(502);
    const kedua = minta(p.path, sesi());
    await tunggu(300);
    // Bila aktif sempat jadi -1, permintaan ketiga lolos; harus 429.
    expect((await minta(p.path, sesi())).status).toBe(429);
    for (const r of tertahan) r.end("{}");
    expect((await kedua).status).toBe(200);
  });

  it("klien putus membatalkan permintaan hulu dan membebaskan kapasitas", async () => {
    const h = await huluTahan();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA }, batas: { bersamaan: 1 } });
    const r = http.request({
      socketPath: p.path,
      method: "POST",
      path: M,
      headers: sesi().headers,
    });
    r.on("error", () => {});
    r.end(SAH);
    await tunggu(300);
    expect(h.tertahan).toHaveLength(1);
    r.destroy();
    await tunggu(300);
    expect(h.ditutup()).toBe(1);
    // Klien putus dicatat 499, bukan 502 palsu.
    expect(p.log.some((x) => (x as { status?: number }).status === 499)).toBe(true);
    expect(p.log.some((x) => (x as { status?: number }).status === 502)).toBe(false);
    // Kapasitas bebas: permintaan berikut tidak 429.
    const kedua = minta(p.path, sesi());
    await tunggu(200);
    h.lepas();
    expect((await kedua).status).toBe(200);
  });
});

describe("egress: socket per slot", () => {
  it("dengarkanSemua: satu api.sock per slot, mode 0660", async () => {
    const dir = join(tmp.akar, "egress");
    const s = await E.dengarkanSemua({ token: TOKEN, dirSoket: dir, buatDir: true });
    server.push(...s);
    for (const slot of ["p1", "p2", "rev", "plan"]) {
      const st = statSync(join(dir, slot, "api.sock"));
      expect(st.isSocket()).toBe(true);
      expect(st.mode & 0o777).toBe(0o660);
    }
  });

  it("siapkanSoket: socket basi dihapus, berkas biasa ditolak", () => {
    const f = join(tmp.akar, "bukan-socket");
    writeFileSync(f, "x");
    expect(kodeGalat(() => E.siapkanSoket(f))).toBe("SOKET_TIDAK_VALID");
    expect(kodeGalat(() => E.siapkanSoket(join(tmp.akar, "belum-ada.sock")))).toBe(undefined);
  });
});

describe("egress: batas memori MS1b-2 (nilai/kunci, per slot, body besar, slowloris)", () => {
  const tunggu = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
  const MiB = 1024 * 1024;

  it("nilai bawaan terkunci (menaikkan batas = tes gagal, wajib tinjauan)", () => {
    const b = E.BATAS_BAWAAN;
    expect(b.bodyByte).toBe(4 * MiB);
    expect(b.slotByte).toBe(8 * MiB);
    expect(b.slotByte).toBeLessThanOrEqual(2 * (b.bodyByte as number));
    expect(b.anggaranByte).toBe(32 * MiB);
    expect(b.besarByte).toBe(MiB);
    expect(b.besarBersamaan).toBe(4);
    expect(b.besarPerSlot).toBe(1);
    expect(b.koneksiPerSlot).toBe(64);
    expect(b.headerByte).toBe(16 * 1024);
    expect(b.headerMs).toBe(10_000);
    expect(b.hubungMs).toBe(300_000);
    expect(b.wadahJson).toBe(100_000);
    expect(b.nilaiJson).toBe(300_000);
    expect(b.dalamJson).toBe(256);
    expect(b.terimaMs).toBe(60_000);
  });

  it('pemindai: escape dalam string (\\" lalu [) tidak dihitung sebagai wadah; nilai/kunci dihitung', () => {
    const dalamString = Buffer.from('{"a":"x\\"[[[[{{","b":"\\\\"}');
    expect(E.alasanStrukturDitolak(dalamString, 1, 8, 10)).toBeNull();
    expect(E.alasanStrukturDitolak(Buffer.from('{"a":"\\"","b":[[1]]}'), 2, 8)).toMatch(/objek/);
    const kunci = Buffer.from(`{${Array.from({ length: 50 }, (_, i) => `"k${i}":1`).join(",")}}`);
    expect(E.alasanStrukturDitolak(kunci, 10, 8, 98)).toMatch(/nilai\/kunci/);
    expect(E.alasanStrukturDitolak(kunci, 10, 8, 99)).toBeNull();
  });

  it("satu objek dengan banyak kunci (di bawah batas byte) → 413 sebelum parse", async () => {
    const h = await hulu();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA }, batas: { nilaiJson: 1000 } });
    const banyak = `{"model":"m","max_tokens":1,"metadata":{${Array.from({ length: 2000 }, (_, i) => `"k${i}":0`).join(",")}},"messages":[]}`;
    const r = await minta(p.path, sesi(banyak));
    expect(r.status).toBe(413);
    expect(r.body).toMatch(/nilai\/kunci/);
    expect(h.diterima).toHaveLength(0);
  });

  it.each([
    [
      "__proto__",
      '{"model":"m","max_tokens":1,"messages":[{"role":"user","content":[{"type":"text","text":"x","__proto__":{"a":1}}]}]}',
    ],
    ["angka 1e400 (Infinity)", '{"model":"m","max_tokens":1,"temperature":1e400,"messages":[]}'],
  ])("%s → 403", async (_, body) => {
    const h = await hulu();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA } });
    expect((await minta(p.path, sesi(body))).status).toBe(403);
    expect(h.diterima).toHaveLength(0);
  });

  it("angka sah: MAX_SAFE_INTEGER di skema alat (rekaman 2.1.325) dan pecahan diteruskan", async () => {
    const h = await hulu();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA } });
    const body = JSON.stringify({
      model: "m",
      max_tokens: 1,
      temperature: 0.7,
      messages: [],
      tools: [
        {
          name: "Read",
          input_schema: {
            type: "object",
            properties: {
              limit: { type: "integer", maximum: 9007199254740991, minimum: -9007199254740991 },
            },
          },
        },
      ],
    });
    expect((await minta(p.path, sesi(body))).status).toBe(200);
    expect(h.diterima[0]?.body).toBe(body);
  });

  it("constructor/prototype dan bilangan bulat besar di input tool_use diizinkan (riwayat diputar ulang)", async () => {
    const h = await hulu();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA } });
    const body = JSON.stringify({
      model: "m",
      max_tokens: 1,
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "t",
              name: "X",
              input: { constructor: 1, prototype: {}, n: 9e20 },
            },
          ],
        },
      ],
    });
    expect((await minta(p.path, sesi(body))).status).toBe(200);
    expect(JSON.parse(h.diterima[0]?.body ?? "{}").messages[0].content[0].input.n).toBe(9e20);
  });

  it("ukuran pasca-serialisasi diperiksa: 9e15 (5 B) → 16 digit membuat body > batas → 413", async () => {
    const h = await hulu();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA }, batas: { bodyByte: 1000 } });
    const raw = `{"model":"m","max_tokens":1,"messages":[{"role":"user","content":[${Array(120).fill("9e15").join(",")}]}]}`;
    expect(Buffer.byteLength(raw)).toBeLessThan(1000);
    const r = await minta(p.path, sesi(raw));
    expect(r.status).toBe(413);
    expect(JSON.parse(r.body).error.type).toBe("request_too_large");
    expect(h.diterima).toHaveLength(0);
  });

  it("bentuk galat seperti API Anthropic: tipe per status, 429 dengan retry-after: 1", async () => {
    const h = await hulu();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA }, batas: { bersamaan: 0 } });
    const r = await minta(p.path, sesi());
    expect(r.status).toBe(429);
    expect(r.headers["retry-after"]).toBe("1");
    expect(JSON.parse(r.body)).toMatchObject({
      type: "error",
      error: { type: "rate_limit_error" },
    });
    const q = await proxy({ hulu: { socketPath: h.path, ca: CA } });
    const t = await minta(q.path, { method: "GET", url: "/api/oauth/profile" });
    expect(JSON.parse(t.body).error.type).toBe("permission_error");
  });

  it("content-type ke hulu dipaku application/json; 413 menyebut batas", async () => {
    const h = await hulu();
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA }, batas: { bodyByte: 1024 } });
    const kecil = '{"model":"m","max_tokens":1,"messages":[]}';
    const r = await minta(p.path, {
      ...sesi(kecil),
      headers: { ...sesi().headers, "content-type": "text/plain" },
    });
    expect(r.status).toBe(200);
    expect(h.diterima.at(-1)?.headers["content-type"]).toBe("application/json");
    const besar = await minta(p.path, sesi(`{"model":"${"x".repeat(2000)}"}`));
    expect(besar.status).toBe(413);
    expect(JSON.parse(besar.body).error.message).toMatch(
      /^seneschal-egress: body melebihi batas 1 KiB \(percakapan/,
    );
  });

  it("anggaran dilepas saat body terkirim ke hulu (finish), bukan saat respons selesai", async () => {
    const tahan: http.ServerResponse[] = [];
    const h = await hulu((_req, res) => {
      tahan.push(res);
    });
    const bersama = { byte: 0, besar: 0 };
    const p = await proxy({ hulu: { socketPath: h.path, ca: CA }, bersama });
    const r = minta(p.path, sesi());
    await tunggu(300);
    expect(tahan).toHaveLength(1);
    expect(bersama.byte).toBe(0);
    for (const x of tahan) x.end("{}");
    expect((await r).status).toBe(200);
    expect(bersama).toEqual({ byte: 0, besar: 0 });
  });

  it("pelepasan anggaran idempoten: body besar sukses (finish lalu close) → besar tepat 0", async () => {
    const h = await hulu();
    const bersama = { byte: 0, besar: 0 };
    const p = await proxy({
      hulu: { socketPath: h.path, ca: CA },
      bersama,
      batas: { besarByte: 64 },
    });
    for (let i = 0; i < 3; i++) expect((await minta(p.path, sesi())).status).toBe(200);
    await new Promise((ok) => setTimeout(ok, 100));
    expect(bersama).toEqual({ byte: 0, besar: 0 });
  });

  it("anggaran tepat kembali ke 0 (tidak negatif) setelah galat hulu, klien putus, dan 413", async () => {
    const bersama = { byte: 0, besar: 0 };
    const mati = await proxy({
      hulu: { socketPath: join(tmp.akar, "tiada.sock"), ca: CA },
      bersama,
    });
    expect((await minta(mati.path, sesi())).status).toBe(502);
    const tahan: http.ServerResponse[] = [];
    const h = await hulu((_req, res) => {
      tahan.push(res);
    });
    const p = await proxy({
      hulu: { socketPath: h.path, ca: CA },
      bersama,
      batas: { bodyByte: 64 },
    });
    expect((await minta(p.path, sesi())).status).toBe(413);
    const q = await proxy({ hulu: { socketPath: h.path, ca: CA }, bersama });
    const r = http.request({
      socketPath: q.path,
      method: "POST",
      path: M,
      headers: sesi().headers,
    });
    r.on("error", () => {});
    r.end(SAH);
    await tunggu(300);
    r.destroy();
    await tunggu(300);
    expect(bersama).toEqual({ byte: 0, besar: 0 });
  });

  /** Kirim sebagian body lalu diam (slowloris). */
  function lambat(path: string, kirim: number, total: number) {
    const r = http.request({
      socketPath: path,
      method: "POST",
      path: M,
      headers: { ...sesi().headers, "content-length": String(total) },
    });
    r.on("error", () => {});
    r.write("x".repeat(kirim));
    return r;
  }

  it("slowloris di satu slot tidak memblok slot lain; batas waktu terima membebaskan anggaran", async () => {
    const h = await hulu();
    const bersama = { byte: 0, besar: 0 };
    const batas = {
      bodyByte: 64 * 1024,
      slotByte: 128 * 1024,
      anggaranByte: 256 * 1024,
      terimaMs: 1500,
    };
    const p1 = await proxy({ slot: "p1", hulu: { socketPath: h.path, ca: CA }, bersama, batas });
    const p2 = await proxy({ slot: "p2", hulu: { socketPath: h.path, ca: CA }, bersama, batas });
    const a = lambat(p1.path, 60 * 1024, 64 * 1024);
    const b = lambat(p1.path, 60 * 1024, 64 * 1024);
    await tunggu(300);
    // Slot p1 penuh (2 × bodyByte) → permintaan p1 berikutnya 429, slot p2 tetap dilayani.
    const c = lambat(p1.path, 60 * 1024, 64 * 1024);
    await tunggu(300);
    expect(bersama.byte).toBeLessThanOrEqual(128 * 1024);
    expect((await minta(p2.path, sesi())).status).toBe(200);
    // requestTimeout memutus slowloris; anggaran kembali 0.
    await tunggu(2500);
    expect(bersama).toEqual({ byte: 0, besar: 0 });
    for (const r of [a, b, c]) r.destroy();
  });

  /** Hulu yang tidak pernah membaca body permintaan: upload tertahan (izin body besar tetap dipegang). */
  async function huluMacet() {
    const path = sock();
    const srv = https.createServer({ key: KUNCI, cert: SERT }, () => {});
    await new Promise<void>((ok) => srv.listen(path, ok));
    server.push(srv);
    return { path, tutup: () => srv.closeAllConnections?.() };
  }
  const bodyBesar = (n: number) =>
    JSON.stringify({
      model: "m",
      max_tokens: 1,
      messages: [{ role: "user", content: "x".repeat(n) }],
    });

  it("W2: upload besar yang menetes di p1 tidak mengambil izin; body besar sah p2 tetap 200", async () => {
    const h = await hulu();
    const bersama = { byte: 0, besar: 0 };
    const batas = { besarByte: 4096, terimaMs: 5000 };
    const p1 = await proxy({ slot: "p1", hulu: { socketPath: h.path, ca: CA }, bersama, batas });
    const p2 = await proxy({ slot: "p2", hulu: { socketPath: h.path, ca: CA }, bersama, batas });
    const a = lambat(p1.path, 8192 + 10, 3 * 8192);
    const b = lambat(p1.path, 8192 + 10, 3 * 8192);
    await tunggu(300);
    expect(bersama.besar).toBe(0);
    for (let i = 0; i < 3; i++)
      expect((await minta(p2.path, sesi(bodyBesar(6000)))).status).toBe(200);
    for (const r of [a, b]) r.destroy();
    await tunggu(300);
    expect(bersama).toEqual({ byte: 0, besar: 0 });
  });

  it("W2: ≤ 1 body besar per slot dalam pengiriman ke hulu; slot lain tetap mendapat izin", async () => {
    const h = await huluMacet();
    const bersama = { byte: 0, besar: 0 };
    const batas = { besarByte: 4096 };
    const p1 = await proxy({ slot: "p1", hulu: { socketPath: h.path, ca: CA }, bersama, batas });
    const p2 = await proxy({ slot: "p2", hulu: { socketPath: h.path, ca: CA }, bersama, batas });
    const besar = bodyBesar(3 * 1024 * 1024);
    const r1 = http.request({
      socketPath: p1.path,
      method: "POST",
      path: M,
      headers: sesi().headers,
    });
    r1.on("error", () => {});
    r1.end(besar);
    await tunggu(800);
    expect(bersama.besar).toBe(1);
    const kedua = await minta(p1.path, sesi(besar));
    expect(kedua.status).toBe(429);
    expect(kedua.headers["retry-after"]).toBe("1");
    const r2 = http.request({
      socketPath: p2.path,
      method: "POST",
      path: M,
      headers: sesi().headers,
    });
    r2.on("error", () => {});
    r2.end(besar);
    await tunggu(800);
    expect(bersama.besar).toBe(2);
    for (const r of [r1, r2]) r.destroy();
    h.tutup();
    await tunggu(500);
    expect(bersama).toEqual({ byte: 0, besar: 0 });
  }, 30_000);

  it("anggaran dan izin besar dihitung dari ukuran pasca-serialisasi (1e20 mengembang 4 → 21 B)", async () => {
    const h = await hulu();
    const angka = Array(4000).fill("1e20").join(",");
    const body = `{"model":"m","max_tokens":1,"messages":[{"role":"user","content":[{"type":"tool_result","tool_use_id":"t","content":"x"}]}],"metadata":{"user_id":"u"},"tools":[{"name":"A","input_schema":{"type":"object","default":[${angka}]}}]}`;
    expect(body.length).toBeLessThan(25_000);
    // Kontrol: dengan batas bawaan diteruskan, dan yang sampai di hulu memang mengembang.
    const bebas = await proxy({ hulu: { socketPath: h.path, ca: CA } });
    expect((await minta(bebas.path, sesi(body))).status).toBe(200);
    expect(h.diterima.at(-1)?.body.length).toBeGreaterThan(80_000);
    const daftar: Record<string, number>[] = [
      { slotByte: 50_000 },
      { besarByte: 64 * 1024, besarPerSlot: 0 },
    ];
    for (const batas of daftar) {
      const bersama = { byte: 0, besar: 0 };
      const p = await proxy({ hulu: { socketPath: h.path, ca: CA }, bersama, batas });
      const r = await minta(p.path, sesi(body));
      expect(r.status).toBe(429);
      expect(bersama).toEqual({ byte: 0, besar: 0 });
    }
  });

  it.each([
    ["lapis 1: pipelining ditolak (koneksi diputus)", false],
    ["lapis 2 saja: pelepasan dari close socket (lapis 1 dimatikan khusus tes)", true],
  ])(
    "W3: pipelined lalu socket putus → anggaran, izin besar, kapasitas kembali; %s",
    async (_n, lapis2) => {
      // Permintaan pertama ditahan hulu; tujuh berikutnya di socket yang sama (satu write) berkunci terlarang.
      const h = await hulu((req, res) => {
        if (req.headers["x-tahan"]) return;
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      });
      const bersama = { byte: 0, besar: 0 };
      const p = await proxy({
        hulu: { socketPath: h.path, ca: CA },
        bersama,
        batas: { besarByte: 64 * 1024 },
        ujiIzinkanPipelining: lapis2,
      });
      const bentuk = (body: string, ekstra = "") =>
        `POST ${M} HTTP/1.1\r\nhost: localhost\r\nanthropic-beta: ${BETA}\r\n` +
        `content-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\n${ekstra}\r\n${body}`;
      const racun = JSON.stringify({
        model: "m",
        max_tokens: 1,
        messages: [{ role: "user", content: "x".repeat(120 * 1024) }],
        metadata: JSON.parse('{"__proto__":{"a":1}}'),
      });
      expect(racun).toContain("__proto__");
      for (let ronde = 0; ronde < 3; ronde++) {
        const c = net.connect(p.path);
        c.on("error", () => {});
        await new Promise((ok) => c.once("connect", ok));
        c.write(bentuk(SAH, "x-tahan: 1\r\n") + bentuk(racun).repeat(7));
        await tunggu(600);
        c.destroy();
        await tunggu(400);
        expect(bersama).toEqual({ byte: 0, besar: 0 });
      }
      const log = p.log as { status: number; alasan?: string; aksi?: string }[];
      if (lapis2) {
        // Permintaan pipelined benar-benar diproses (403/429, respons antre) — yang dulu membocorkan anggaran.
        expect(log.some((x) => x.alasan === "pipelining ditolak")).toBe(false);
        expect(
          log.filter((x) => x.status === 403 || x.status === 429).length,
        ).toBeGreaterThanOrEqual(3);
      } else {
        // Koneksi diputus (499, bukan 400 yang tak pernah terkirim); tak ada yang sampai ke validasi body.
        const putus = log.filter((x) => x.alasan === "pipelining ditolak");
        expect(putus.length).toBe(3);
        expect(putus.every((x) => x.status === 499 && x.aksi === "putus")).toBe(true);
        expect(log.some((x) => x.status === 403)).toBe(false);
      }
      // Kapasitas (8 bersamaan) utuh dan slot menerima body sah lagi, termasuk body besar.
      const hasil = await Promise.all(Array.from({ length: 8 }, () => minta(p.path, sesi())));
      expect(hasil.map((r) => r.status)).toEqual(Array(8).fill(200));
      const besar = JSON.stringify({
        model: "m",
        max_tokens: 1,
        messages: [{ role: "user", content: "y".repeat(100 * 1024) }],
      });
      expect((await minta(p.path, sesi(besar))).status).toBe(200);
      expect(bersama).toEqual({ byte: 0, besar: 0 });
    },
    30_000,
  );

  it("pewaktu terima memutus koneksi (destroy), bukan menjawab; tanpa requestTimeout server", async () => {
    const h = await hulu();
    const s = http.createServer(
      E.buatHandler({
        token: TOKEN,
        slot: "p1",
        hulu: { socketPath: h.path, ca: CA },
        batas: { terimaMs: 500 },
      }),
    );
    const path = sock();
    await new Promise<void>((ok) => s.listen(path, ok));
    server.push(s);
    const hasil = await new Promise<string>((ok) => {
      const r = http.request({
        socketPath: path,
        method: "POST",
        path: M,
        headers: { ...sesi().headers, "content-length": "1000" },
      });
      r.on("response", (res) => ok(`jawaban ${res.statusCode}`));
      r.on("error", () => ok("diputus"));
      r.write("x".repeat(10));
      setTimeout(() => ok("menggantung"), 3000);
    });
    expect(hasil).toBe("diputus");
  });

  it("requestTimeout server (buatServer) memutus slowloris walau pewaktu handler panjang", async () => {
    const h = await hulu();
    const handler = E.buatHandler({
      token: TOKEN,
      slot: "p1",
      hulu: { socketPath: h.path, ca: CA },
      batas: { terimaMs: 60_000 },
    });
    const s = E.buatServer(handler, { terimaMs: 800, headerMs: 800, periksaMs: 200 });
    const path = sock();
    await new Promise<void>((ok) => s.listen(path, ok));
    server.push(s);
    const mulai = Date.now();
    const hasil = await new Promise<string>((ok) => {
      const r = http.request({
        socketPath: path,
        method: "POST",
        path: M,
        headers: { ...sesi().headers, "content-length": "1000" },
      });
      r.on("response", (res) => ok(`jawaban ${res.statusCode}`));
      r.on("error", () => ok("diputus"));
      r.write("x".repeat(10));
      setTimeout(() => ok("menggantung"), 5000);
    });
    expect(hasil === "jawaban 408" || hasil === "diputus").toBe(true);
    expect(Date.now() - mulai).toBeLessThan(4000);
  });

  it("W1: header > 16 KiB → 431; slot dibatasi 64 koneksi", async () => {
    const h = await hulu();
    const s = E.buatServer(
      E.buatHandler({ token: TOKEN, slot: "p1", hulu: { socketPath: h.path, ca: CA } }),
    );
    const path = sock();
    await new Promise<void>((ok) => s.listen(path, ok));
    server.push(s);
    expect(s.maxConnections).toBe(64);
    const r = await minta(path, {
      ...sesi(),
      headers: { ...sesi().headers, "x-besar": "a".repeat(17 * 1024) },
    });
    expect(r.status).toBe(431);
  });

  it("W1: headerByte dan headerMs benar-benar dipasang (nilai kecil, bukan kebetulan sama dengan bawaan Node)", async () => {
    const h = await hulu();
    const handler = E.buatHandler({
      token: TOKEN,
      slot: "p1",
      hulu: { socketPath: h.path, ca: CA },
    });
    const s = E.buatServer(handler, {
      headerByte: 4096,
      terimaMs: 5000,
      headerMs: 300,
      periksaMs: 100,
    });
    const path = sock();
    await new Promise<void>((ok) => s.listen(path, ok));
    server.push(s);
    const kepala = (n: number) => ({
      ...sesi(),
      headers: { ...sesi().headers, "x-isi": "a".repeat(n) },
    });
    expect((await minta(path, kepala(3 * 1024))).status).toBe(200);
    expect((await minta(path, kepala(5 * 1024))).status).toBe(431);
    // Header setengah jadi: diputus setelah headerMs (bukan terimaMs 5 dtk).
    const mulai = Date.now();
    const hasil = await new Promise<string>((ok) => {
      const c = net.connect(path);
      c.on("error", () => ok("diputus"));
      c.on("data", (d) => ok(String(d).split("\r\n")[0] ?? ""));
      c.on("close", () => ok("diputus"));
      c.write(`POST ${M} HTTP/1.1\r\nhost: localhost\r\nx-a: b\r\n`);
      setTimeout(() => ok("menggantung"), 4000);
    });
    expect(hasil === "HTTP/1.1 408 Request Timeout" || hasil === "diputus").toBe(true);
    expect(Date.now() - mulai).toBeLessThan(2500);
  });

  it("startup: DNS gagal hanya dicatat, proxy tetap mendengar di semua slot", async () => {
    const log: Record<string, unknown>[] = [];
    const dir = join(tmp.akar, "mulai");
    const s = await E.mulai({
      token: TOKEN,
      dirSoket: dir,
      buatDir: true,
      catat: (x) => log.push(x as Record<string, unknown>),
      lookup: () => Promise.reject(Object.assign(new Error("x"), { code: "EAI_AGAIN" })),
    });
    server.push(...s);
    expect(log).toContainEqual({ dns_hulu: "gagal", errno: "EAI_AGAIN" });
    expect(log).toContainEqual({ siap: true });
    for (const slot of ["p1", "p2", "rev", "plan"]) {
      expect(statSync(join(dir, slot, "api.sock")).isSocket()).toBe(true);
    }
  });
});

describe("egress: regresi RSS (proses anak, batas bawaan, --max-old-space-size=256)", () => {
  it("12 body jahat ±2–4 MiB sekaligus ke 4 slot: puncak RSS < 320 MiB, anggaran kembali 0", () => {
    const dir = join(tmp.akar, "rss");
    mkdirSync(dir);
    const r = spawnSync(
      process.execPath,
      [
        "--max-old-space-size=256",
        join(import.meta.dirname, "egress-rss.mjs"),
        join(import.meta.dirname, "../../../deploy/lib/egress.mjs"),
        dir,
      ],
      { encoding: "utf8", timeout: 90_000 },
    );
    expect(r.status).toBe(0);
    const h = JSON.parse(r.stdout) as { hwmMiB: number; status: number[]; bersama: unknown };
    expect(h.hwmMiB).toBeLessThan(320);
    expect(h.status.every((x) => [413, 429, 502].includes(x))).toBe(true);
    // Jalur parse+validasi+serialisasi ulang benar-benar dilalui (hulu tiruan tak ada → 502).
    expect(h.status.filter((x) => x === 502).length).toBeGreaterThanOrEqual(1);
    expect(h.bersama).toEqual({ byte: 0, besar: 0 });
  }, 120_000);
});

describe("matriks-sesi: pemeriksaan egress dari dalam sesi dijalankan terhadap proxy nyata", () => {
  it("setiap egress_403 menghasilkan ok (403 di proxy); body sah tidak 403", async () => {
    const p = await proxy({ hulu: { socketPath: join(tmp.akar, "tiada-matriks.sock"), ca: CA } });
    const skrip = readFileSync(
      join(import.meta.dirname, "../../../deploy/matriks/matriks-sesi.sh"),
      "utf8",
    );
    const awal = skrip.indexOf("\nEGRESS=");
    const akhir = skrip.indexOf("\n", skrip.indexOf('egress_403 "egress: body bukan JSON'));
    expect(awal).toBeGreaterThan(0);
    const potong = skrip.slice(awal + 1, akhir).replace(/^EGRESS=.*$/m, `EGRESS='${p.path}'`);
    const sh = `buruk() { echo "not ok - $1"; }\n${potong}\nminta_egress POST '/v1/messages?beta=true' '{"model":"m","max_tokens":1,"messages":[]}'\n`;
    const r = await new Promise<string>((ok) => {
      const c = spawn("sh", ["-c", sh], { stdio: ["ignore", "pipe", "inherit"] });
      let out = "";
      c.stdout.on("data", (d) => {
        out += d;
      });
      c.on("close", () => ok(out));
    });
    const baris = r.trim().split("\n");
    const hasil = baris.slice(0, -1);
    expect(hasil.length).toBeGreaterThanOrEqual(7);
    expect(hasil.every((b) => b.startsWith("ok - egress:"))).toBe(true);
    expect(baris.at(-1)).toBe("502");
  }, 60_000);
});

describe("egress: regresi W1 banjir koneksi header setengah jadi (proses anak, heap 256 MiB)", () => {
  it("3000 koneksi × 15 KiB header ke p1: ≤ 64 dipertahankan, RSS < 200 MiB, p2 tetap dilayani", () => {
    const dir = join(tmp.akar, "banjir");
    mkdirSync(dir);
    const r = spawnSync(
      process.execPath,
      [
        "--max-old-space-size=256",
        join(import.meta.dirname, "egress-banjir.mjs"),
        join(import.meta.dirname, "../../../deploy/lib/egress.mjs"),
        dir,
        "3000",
      ],
      { encoding: "utf8", timeout: 90_000 },
    );
    expect(r.status).toBe(0);
    const h = JSON.parse(r.stdout) as { hwmMiB: number; p2: unknown; terbuka: number };
    expect(h.terbuka).toBeLessThanOrEqual(64);
    expect(h.hwmMiB).toBeLessThan(200);
    // p2 menjawab HTTP (502: hulu tiruan sengaja tak ada), bukan ECONNREFUSED/ECONNRESET.
    expect(typeof h.p2).toBe("number");
  }, 120_000);
});

describe("egress: bacaan kuota 7 hari (header jawaban hulu → berkas untuk daemon)", () => {
  const U = "anthropic-ratelimit-unified-7d-utilization";
  const R = "anthropic-ratelimit-unified-7d-reset";
  const S = "anthropic-ratelimit-unified-7d-status";
  const T = 1_796_740_800_000;
  const RESET = T / 1000 + 3 * 86_400;
  const sah = { [U]: "0.71", [R]: String(RESET), [S]: "allowed" };

  describe("bacaKuota7d: parsing header", () => {
    it("sah: pecahan tetap pecahan (bukan persen), reset epoch detik, status enum, dibaca = jam egress", () => {
      expect(E.bacaKuota7d(sah, T)).toEqual({
        versi: 1,
        utilisasi: 0.71,
        resetsAt: RESET,
        status: "allowed",
        dibaca: T,
      });
      for (const u of ["0", "1", "0.0", "1.5", "0.123456789", "1.0"])
        expect(E.bacaKuota7d({ ...sah, [U]: u }, T)?.utilisasi, u).toBe(Number(u));
      expect(E.bacaKuota7d({ ...sah, [S]: "allowed_warning" }, T)?.status).toBe("allowed_warning");
    });
    it("format nyata: eksponen (1e-05), presisi ganda (0.30000000000000004), 1.0, 1.5; Number() terbatas", () => {
      for (const [u, v] of [
        ["1e-05", 1e-5],
        ["1E-5", 1e-5],
        ["0.30000000000000004", 0.30000000000000004],
        ["7.1e-1", 0.71],
        ["0.5e0", 0.5],
        ["1.5", 1.5],
        ["15e-1", 1.5],
        ["0", 0],
      ] as const)
        expect(E.bacaKuota7d({ ...sah, [U]: u }, T)?.utilisasi, u).toBe(v);
      for (const u of [
        "1e1",
        "16e-1",
        "1e400",
        "1e-",
        "e5",
        "1.e5",
        "+1e-5",
        "-1e-5",
        "0x1p-1",
        "1".repeat(33),
        "0.".padEnd(40, "1"),
      ])
        expect(E.bacaKuota7d({ ...sah, [U]: u }, T), u).toBeNull();
    });
    it("resetsAt wajib dalam [dibaca − 1 hari, dibaca + 8 hari]; di luar itu bacaan tak sah", () => {
      const d = T / 1000;
      for (const r of [d - 86_400, d, d + 8 * 86_400])
        expect(E.bacaKuota7d({ ...sah, [R]: String(r) }, T)?.resetsAt, String(r)).toBe(r);
      for (const r of [d - 86_401, d + 8 * 86_400 + 1, 4_000_000_000, 1_600_000_000])
        expect(E.bacaKuota7d({ ...sah, [R]: String(r) }, T), String(r)).toBeNull();
    });
    it("header hilang (salah satu dari utilisasi/reset) → null; status hilang saja → tetap sah dengan status null", () => {
      expect(E.bacaKuota7d({}, T)).toBeNull();
      expect(E.bacaKuota7d({ [U]: "0.5" }, T)).toBeNull();
      expect(E.bacaKuota7d({ [R]: String(RESET) }, T)).toBeNull();
      expect(E.bacaKuota7d({ [U]: "0.5", [R]: String(RESET) }, T)?.status).toBeNull();
    });
    it("cacat → null: persen, eksponen, tanda, spasi, daftar, di luar 0..1.5, reset non-bulat/tak waras", () => {
      for (const u of [
        "71%",
        "-0.1",
        "1.6",
        "2",
        "10",
        ".5",
        "0.",
        "0.71, 0.72",
        " 0.71",
        "0.71 ",
        "NaN",
        "Infinity",
        "",
        "0x1",
      ])
        expect(E.bacaKuota7d({ ...sah, [U]: u }, T), `utilisasi ${JSON.stringify(u)}`).toBeNull();
      for (const r of [
        "abc",
        "1e9x",
        "1797000000.5",
        "123",
        "-1797000000",
        "1500000000",
        "99999999999",
        "01797000000",
        "",
        "1797000000, 1797000001",
      ])
        expect(E.bacaKuota7d({ ...sah, [R]: r }, T), `reset ${JSON.stringify(r)}`).toBeNull();
      // Header bukan string (mis. larik dari klien lain) ditolak; status cacat hanya menjadi null.
      expect(E.bacaKuota7d({ ...sah, [U]: ["0.5"] }, T)).toBeNull();
      expect(E.bacaKuota7d({ ...sah, [S]: "Allowed;x" }, T)?.status).toBeNull();
      expect(E.bacaKuota7d(sah, 0)).toBeNull();
      expect(E.bacaKuota7d(sah, 1.5)).toBeNull();
    });
  });

  describe("PenulisKuota: tulis atomik, tanpa menimpa, tahan gagal", () => {
    const berkas = () => {
      const d = join(tmp.akar, `kuota${n++}`);
      mkdirSync(d);
      return { d, path: join(d, "7d.json") };
    };
    it("tulis atomik: isi persis, mode 0640, tanpa sisa .tmp", () => {
      const { d, path } = berkas();
      const w = new E.PenulisKuota({ path, jedaMs: 0 });
      w.masuk(sah, T);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
        versi: 1,
        utilisasi: 0.71,
        resetsAt: RESET,
        status: "allowed",
        dibaca: T,
      });
      expect(statSync(path).mode & 0o7777).toBe(0o640);
      expect(readdirSync(d)).toEqual(["7d.json"]);
    });
    it("atomik sungguhan: tulis lewat berkas sementara + rename (inode target BERGANTI; pembaca lama tak melihat berkas terpotong)", () => {
      const { d, path } = berkas();
      const w = new E.PenulisKuota({ path, jedaMs: 0 });
      w.masuk(sah, T);
      const inoAwal = statSync(path).ino;
      const fdLama = openSync(path, "r"); // pembaca yang sedang membuka berkas lama
      const awal = readFileSync(path, "utf8");
      w.masuk({ ...sah, [U]: "0.9" }, T + 1000);
      expect(statSync(path).ino).not.toBe(inoAwal); // rename, bukan buka-dan-potong (O_TRUNC) pada target
      const buf = Buffer.alloc(4096);
      const n = readSync(fdLama, buf, 0, 4096, 0);
      closeSync(fdLama);
      expect(buf.subarray(0, n).toString("utf8")).toBe(awal); // berkas lama utuh, tak terpotong
      expect(JSON.parse(readFileSync(path, "utf8")).utilisasi).toBe(0.9);
      expect(readdirSync(d)).toEqual(["7d.json"]);
    });
    it("berkas sementara dibuat O_EXCL: sementara yang sudah ada tak dipakai/ditimpa, target tak pernah setengah tertulis", () => {
      const { path } = berkas();
      // symlink pada target sementara tak bisa dipakai menulis ke tujuan lain: tulis gagal (tak melempar), target utuh
      const w = new E.PenulisKuota({ path, jedaMs: 0 });
      w.masuk(sah, T);
      const awal = readFileSync(path, "utf8");
      let dipanggil = 0;
      const rusak = new E.PenulisKuota({
        path,
        jedaMs: 0,
        tulis: (p) => {
          dipanggil++;
          // meniru kegagalan di tengah: target tak disentuh sebelum rename
          expect(readFileSync(p, "utf8")).toBe(awal);
          throw new Error("putus");
        },
      });
      rusak.masuk({ ...sah, [U]: "0.9" }, T + 1000);
      expect(dipanggil).toBe(1);
      expect(readFileSync(path, "utf8")).toBe(awal);
    });
    it("tulisBacaanKuota: berkas sementara dibuang di SETIAP jalur gagal (close/write/rename), pembersihan tak melempar", () => {
      const galat = (nama: string) => () => {
        throw new Error(nama);
      };
      const { d, path } = berkas();
      const bacaan = E.bacaKuota7d(sah, T) as BacaanEgress;
      // close gagal (close kedua pada jalur galat tak boleh mencegah unlink)
      expect(() => E.tulisBacaanKuota(path, bacaan, { closeSync: galat("close") })).toThrow(
        "close",
      );
      expect(readdirSync(d)).toEqual([]);
      // write gagal: fd masih terbuka, close pembersihan juga gagal → tetap unlink dan galat asli yang naik
      expect(() =>
        E.tulisBacaanKuota(path, bacaan, {
          writeSync: galat("tulis") as never,
          closeSync: galat("close2"),
        }),
      ).toThrow("tulis");
      expect(readdirSync(d)).toEqual([]);
      // rename gagal (target = direktori)
      mkdirSync(join(d, "7d.json"));
      expect(() => E.tulisBacaanKuota(path, bacaan)).toThrow();
      expect(readdirSync(d)).toEqual(["7d.json"]);
    });
    it("bacaan tertunda TIDAK dikosongkan oleh jawaban tanpa header sah: yang terakhir yang baik tetap tertulis", async () => {
      const ditulis: BacaanEgress[] = [];
      let kini = 1000;
      const w = new E.PenulisKuota({
        path: "/x/7d.json",
        jedaMs: 40,
        jam: () => kini,
        tulis: (_p, b) => void ditulis.push(b),
      });
      w.masuk({ ...sah, [U]: "0.10" }, T + 1); // tertulis segera
      kini += 5;
      w.masuk({ ...sah, [U]: "0.20" }, T + 2); // tertunda
      kini += 5;
      w.masuk({}, T + 3); // tanpa header
      w.masuk({ [U]: "x", [R]: "y" }, T + 4); // cacat
      await new Promise((r) => setTimeout(r, 120));
      expect(ditulis.map((b) => b.utilisasi)).toEqual([0.1, 0.2]);
    });
    it("jawaban TANPA header sah (hilang atau cacat) tak menimpa bacaan terakhir yang baik", () => {
      const { path } = berkas();
      const w = new E.PenulisKuota({ path, jedaMs: 0 });
      w.masuk(sah, T);
      const awal = readFileSync(path, "utf8");
      w.masuk({}, T + 1000);
      w.masuk({ [U]: "99", [R]: String(RESET) }, T + 2000);
      w.masuk({ [U]: "0.9" }, T + 3000);
      expect(readFileSync(path, "utf8")).toBe(awal);
      w.masuk({ ...sah, [U]: "0.8" }, T + 4000);
      expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
        utilisasi: 0.8,
        dibaca: T + 4000,
      });
    });
    it("gagal tulis tak melempar; satu baris log tanpa nilai/header", () => {
      const log: unknown[] = [];
      const w = new E.PenulisKuota({
        path: join(tmp.akar, "tidak-ada", "7d.json"),
        jedaMs: 0,
        catat: (x) => log.push(x),
      });
      expect(() => w.masuk(sah, T)).not.toThrow();
      expect(log).toEqual([{ kuota_tulis: "gagal", errno: "ENOENT" }]);
      expect(JSON.stringify(log)).not.toContain("0.71");
      // tulis yang melempar apa pun (bukan errno) juga ditelan
      const w2 = new E.PenulisKuota({
        path: "/x/7d.json",
        jedaMs: 0,
        tulis: () => {
          throw new Error("rahasia-0.71");
        },
        catat: (x) => log.push(x),
      });
      expect(() => w2.masuk(sah, T)).not.toThrow();
      expect(JSON.stringify(log)).not.toContain("rahasia");
    });
    it("throttle ≤ 1 tulis/jeda dan yang TERBARU menang (bacaan di tengah jeda menggantikan yang tertunda)", async () => {
      const ditulis: BacaanEgress[] = [];
      let kini = 1000;
      const w = new E.PenulisKuota({
        path: "/x/7d.json",
        jedaMs: 40,
        jam: () => kini,
        tulis: (_p, b) => void ditulis.push(b),
      });
      w.masuk({ ...sah, [U]: "0.10" }, T + 1);
      expect(ditulis.map((b) => b.utilisasi)).toEqual([0.1]); // pertama: segera
      kini += 5;
      w.masuk({ ...sah, [U]: "0.20" }, T + 2);
      kini += 5;
      w.masuk({ ...sah, [U]: "0.30" }, T + 3);
      expect(ditulis).toHaveLength(1); // tertahan
      await new Promise((r) => setTimeout(r, 120));
      expect(ditulis.map((b) => b.utilisasi)).toEqual([0.1, 0.3]); // hanya yang terbaru, sekali
    });
  });

  describe("handler: bacaan dicatat dari jawaban hulu nyata (HTTPS tiruan)", () => {
    it("jawaban ber-header → bacaan dengan jam egress saat header tiba; jawaban berikut tanpa header tak menimpa; header tetap diteruskan ke sesi", async () => {
      const d = join(tmp.akar, `kuota${n++}`);
      mkdirSync(d);
      const path = join(d, "7d.json");
      const log: unknown[] = [];
      const w = new E.PenulisKuota({ path, jedaMs: 0, catat: (x) => log.push(x) });
      let ke = 0;
      const sahKini = { ...sah, [R]: String(Math.floor(Date.now() / 1000) + 3 * 86_400) };
      const h = await hulu((_req, res) => {
        res.writeHead(200, ke++ === 0 ? { "content-type": "text/event-stream", ...sahKini } : {});
        res.end("x");
      });
      const p = await proxy({ hulu: { socketPath: h.path, ca: CA }, kuota: w });
      const sebelum = Date.now();
      const r1 = await minta(p.path, sesi());
      const sesudah = Date.now();
      expect(r1.headers[U]).toBe("0.71");
      const b = JSON.parse(readFileSync(path, "utf8"));
      expect(b).toMatchObject({ versi: 1, utilisasi: 0.71, status: "allowed" });
      expect(b.dibaca).toBeGreaterThanOrEqual(sebelum);
      expect(b.dibaca).toBeLessThanOrEqual(sesudah);
      const awal = readFileSync(path, "utf8");
      const r2 = await minta(p.path, sesi());
      expect(r2.status).toBe(200);
      expect(readFileSync(path, "utf8")).toBe(awal);
      expect(JSON.stringify([log, p.log])).not.toContain(TOKEN);
    });
    it("penulis yang melempar tak memutus proxy: jawaban tetap 200", async () => {
      const h = await hulu((_req, res) => {
        res.writeHead(200, { ...sah, [R]: String(Math.floor(Date.now() / 1000) + 86_400) });
        res.end("ok");
      });
      const p = await proxy({
        hulu: { socketPath: h.path, ca: CA },
        kuota: {
          masuk: () => {
            throw new Error("gagal");
          },
        },
      });
      const r = await minta(p.path, sesi());
      expect(r.status).toBe(200);
      expect(r.body).toBe("ok");
    });
  });
});
