import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { type ServerType, serve } from "@hono/node-server";
import { afterEach, describe, expect, test } from "vitest";
import { buatApp } from "../src/http/app.js";
import { bacaKonfig } from "../src/http/config.js";
import { Ledger } from "../src/service/ledger.js";

const TOKEN = {
  owner: "owner-token-0123456789abcdef0123456789",
  system: "system-token-0123456789abcdef012345678",
  agent: "agent-token-0123456789abcdef0123456789",
};
const RO = "readonly-token-0123456789abcdef01234567";
const MAKS = 1024;

function siap(bodyMaksByte?: number) {
  const ledger = Ledger.buka(":memory:");
  const app = buatApp({ ledger, token: { ...TOKEN, readonly: RO }, bodyMaksByte });
  const kirim = async (
    path: string,
    body: string | ReadableStream<Uint8Array> | undefined,
    header: Record<string, string> = {},
    auth: string | null = TOKEN.agent,
  ) => {
    const res = await app.request(path, {
      method: "POST",
      headers: {
        ...(auth ? { authorization: `Bearer ${auth}` } : {}),
        "content-type": "application/json",
        ...header,
      },
      body,
      // biome-ignore lint/suspicious/noExplicitAny: `duplex` belum ada di tipe RequestInit
      ...({ duplex: "half" } as any),
    });
    const teks = await res.text();
    return { status: res.status, teks, body: JSON.parse(teks), header: res.headers };
  };
  const jumlahIdem = () =>
    (ledger.core.db.prepare("SELECT COUNT(*) AS n FROM idempotency").get() as { n: number }).n;
  return { ledger, app, kirim, jumlahIdem };
}

/** JSON project valid yang panjangnya tepat `n` byte (dipenuhi spasi di akhir, tetap JSON sah). */
function projectBerukuran(n: number, nama = "Batas"): string {
  const isi = JSON.stringify({ nama, tujuan: "uji batas body" });
  expect(isi.length).toBeLessThanOrEqual(n);
  return isi + " ".repeat(n - isi.length);
}

/** Body chunked tanpa Content-Length: `jumlah` potongan berukuran `ukuran` byte. */
function aliran(teks: string, ukuran = 100): ReadableStream<Uint8Array> {
  const byte = new TextEncoder().encode(teks);
  let i = 0;
  return new ReadableStream({
    pull(c) {
      if (i >= byte.length) return c.close();
      c.enqueue(byte.slice(i, i + ukuran));
      i += ukuran;
    },
  });
}

const terlaluBesar = (
  r: { status: number; body: { error: Record<string, unknown> } },
  maks = MAKS,
) => {
  expect(r.status).toBe(413);
  expect(r.body.error).toEqual({
    kode: "TERLALU_BESAR",
    pesan: `body permintaan melebihi batas ${maks} byte`,
    detail: { maks_byte: maks },
  });
};

describe("batas ukuran body POST", () => {
  test("tepat di batas lolos, satu byte lebih 413 TERLALU_BESAR", async () => {
    const { kirim, ledger } = siap(MAKS);
    const pas = await kirim("/ledger/projects", projectBerukuran(MAKS));
    expect(pas.status).toBe(201);
    terlaluBesar(await kirim("/ledger/projects", projectBerukuran(MAKS + 1, "Lebih")));
    expect(ledger.projects.list().map((p) => p.nama)).toEqual(["Batas"]);
  });

  test("bawaan 64 KiB bila batas tidak diberikan", async () => {
    const { kirim } = siap();
    expect((await kirim("/ledger/projects", projectBerukuran(64 * 1024))).status).toBe(201);
    terlaluBesar(await kirim("/ledger/projects", projectBerukuran(64 * 1024 + 1)), 64 * 1024);
  });

  test("UTF-8 dihitung dalam byte, bukan karakter", async () => {
    const { kirim } = siap(MAKS);
    // 400 karakter "é" = 800 byte; JSON + padding tepat MAKS + 1 byte.
    const isi = JSON.stringify({ nama: "é".repeat(400), tujuan: "t" });
    const byte = new TextEncoder().encode(isi).length;
    terlaluBesar(await kirim("/ledger/projects", isi + " ".repeat(MAKS + 1 - byte)));
  });

  test("chunked tanpa Content-Length tetap dihitung saat dibaca", async () => {
    const { kirim, ledger } = siap(MAKS);
    const pas = await kirim("/ledger/projects", aliran(projectBerukuran(MAKS)));
    expect(pas.status).toBe(201);
    terlaluBesar(await kirim("/ledger/projects", aliran(projectBerukuran(MAKS + 1, "Lebih"))));
    // Aliran besar: ditolak tanpa menunggu seluruh body dibaca.
    let ditarik = 0;
    const besar = new ReadableStream<Uint8Array>({
      pull(c) {
        ditarik++;
        c.enqueue(new Uint8Array(512).fill(32));
      },
    });
    terlaluBesar(await kirim("/ledger/projects", besar));
    expect(ditarik).toBeLessThan(10);
    expect(ledger.projects.list()).toHaveLength(1);
  });

  test("Content-Length di atas batas ditolak tanpa membaca body", async () => {
    const { kirim } = siap(MAKS);
    let ditarik = 0;
    // highWaterMark 0: pull hanya dipanggil bila ada yang benar-benar membaca.
    const body = new ReadableStream<Uint8Array>(
      {
        pull(c) {
          ditarik++;
          c.enqueue(new Uint8Array(10).fill(32));
          c.close();
        },
      },
      { highWaterMark: 0 },
    );
    terlaluBesar(await kirim("/ledger/projects", body, { "content-length": String(MAKS + 1) }));
    expect(ditarik).toBe(0);
  });

  test("berlaku untuk semua POST /ledger/*, termasuk /decide dan rute tak dikenal", async () => {
    const { kirim } = siap(MAKS);
    const besar = " ".repeat(MAKS + 1);
    for (const path of [
      "/ledger/tasks",
      "/ledger/approvals/APR-1/decide",
      "/ledger/locks/acquire",
      "/ledger/tidak-ada",
    ]) {
      const auth = path.includes("decide")
        ? TOKEN.owner
        : path.includes("locks")
          ? TOKEN.system
          : TOKEN.agent;
      terlaluBesar(await kirim(path, besar, {}, auth));
    }
  });

  test("413 tidak menyimpan apa pun di idempotensi; kunci yang sama tetap bisa dipakai", async () => {
    const { kirim, jumlahIdem } = siap(MAKS);
    const kunci = { "idempotency-key": "k-besar" };
    terlaluBesar(await kirim("/ledger/projects", projectBerukuran(MAKS + 1), kunci));
    terlaluBesar(await kirim("/ledger/projects", aliran(projectBerukuran(MAKS + 1)), kunci));
    expect(jumlahIdem()).toBe(0);
    const ok = await kirim("/ledger/projects", projectBerukuran(MAKS), kunci);
    expect(ok.status).toBe(201);
    expect(ok.header.get("idempotent-replayed")).toBeNull();
    expect(jumlahIdem()).toBe(1);
  });

  test("tanpa token tetap 401 dan readonly tetap 403, sebelum body dibaca", async () => {
    const { kirim } = siap(MAKS);
    const tarikan = { n: 0 };
    const body = () =>
      new ReadableStream<Uint8Array>(
        {
          pull(c) {
            tarikan.n++;
            c.enqueue(new Uint8Array(4096).fill(32));
          },
        },
        { highWaterMark: 0 },
      );
    const tanpa = await kirim("/ledger/projects", body(), {}, null);
    expect(tanpa.status).toBe(401);
    expect(tanpa.body.error.kode).toBe("TIDAK_TEROTENTIKASI");
    const salah = await kirim("/ledger/projects", body(), {}, "x".repeat(40));
    expect(salah.status).toBe(401);
    const ro = await kirim("/ledger/projects", body(), {}, RO);
    expect(ro.status).toBe(403);
    expect(ro.body.error.kode).toBe("TERLARANG");
    expect(tarikan.n).toBe(0);
  });

  test("pesan 413 tidak memuat token", async () => {
    const { kirim } = siap(MAKS);
    for (const auth of Object.values(TOKEN)) {
      const r = await kirim("/ledger/projects", `${auth}${" ".repeat(MAKS)}`, {}, auth);
      expect(r.status).toBe(413);
      for (const t of [...Object.values(TOKEN), RO]) expect(r.teks).not.toContain(t);
    }
  });

  test("GET tidak terpengaruh, bahkan dengan batas 1 byte", async () => {
    const { app } = siap(1);
    for (const path of ["/health", "/ledger/projects", "/ledger/events", "/ledger/locks"]) {
      const res = await app.request(path, { headers: { authorization: `Bearer ${TOKEN.agent}` } });
      expect(res.status).toBe(200);
    }
  });
});

describe("CAIRN_BODY_MAKS_KB", () => {
  const env = {
    CAIRN_TOKEN_OWNER: TOKEN.owner,
    CAIRN_TOKEN_SYSTEM: TOKEN.system,
    CAIRN_TOKEN_AGENT: TOKEN.agent,
  };
  const kb = (v?: string) =>
    bacaKonfig(v === undefined ? env : { ...env, CAIRN_BODY_MAKS_KB: v }).bodyMaksKb;

  test("bawaan 64; bilangan bulat 1..1024 diterima", () => {
    expect(kb()).toBe(64);
    expect(kb("")).toBe(64);
    expect(kb(" 16 ")).toBe(16);
    expect(kb("1")).toBe(1);
    expect(kb("1024")).toBe(1024);
  });

  test("nilai tidak valid membuat server menolak start", () => {
    for (const v of [
      "0",
      "1025",
      "-1",
      "64.5",
      "1e2",
      "0x40",
      "Infinity",
      "abc",
      "64kb",
      "00000",
    ]) {
      expect(() => kb(v), v).toThrow(/CAIRN_BODY_MAKS_KB harus bilangan bulat 1\.\.1024/);
    }
  });
});

describe("server Node nyata", () => {
  let server: ServerType | undefined;
  afterEach(() => {
    server?.close();
    server = undefined;
  });

  async function mulai(): Promise<number> {
    const ledger = Ledger.buka(":memory:");
    await new Promise<void>((ok) => {
      server = serve(
        {
          fetch: buatApp({ ledger, token: TOKEN, bodyMaksByte: MAKS }).fetch,
          port: 0,
          hostname: "127.0.0.1",
        },
        () => ok(),
      );
    });
    return ((server as ServerType).address() as AddressInfo).port;
  }

  /** POST mentah lewat node:http; `chunked` = tanpa Content-Length. */
  function posMentah(port: number, potongan: string[], chunked: boolean) {
    return new Promise<{ status: number; teks: string; koneksi?: string }>((ok, gagal) => {
      const total = potongan.reduce((n, p) => n + Buffer.byteLength(p), 0);
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port,
          method: "POST",
          path: "/ledger/projects",
          headers: {
            authorization: `Bearer ${TOKEN.agent}`,
            "content-type": "application/json",
            ...(chunked ? { "transfer-encoding": "chunked" } : { "content-length": total }),
          },
        },
        (res) => {
          let teks = "";
          res.setEncoding("utf8");
          res.on("data", (d) => {
            teks += d;
          });
          res.on("end", () =>
            ok({ status: res.statusCode ?? 0, teks, koneksi: res.headers.connection }),
          );
        },
      );
      req.on("error", gagal);
      for (const p of potongan) req.write(p);
      req.end();
    });
  }

  test("413 JSON terkirim utuh untuk chunked dan Content-Length besar; batas pas tetap 201", async () => {
    const port = await mulai();
    const besar = Array.from({ length: 256 }, () => " ".repeat(1024));
    // Beberapa kali berurutan: agent bawaan Node memakai keep-alive, jadi soket yang menyisakan
    // body tidak boleh dipakai ulang (413 membawa `Connection: close`).
    for (let i = 0; i < 3; i++) {
      for (const chunked of [true, false]) {
        const r = await posMentah(port, besar, chunked);
        expect(r.status).toBe(413);
        expect(r.koneksi).toBe("close");
        expect(JSON.parse(r.teks).error.kode).toBe("TERLALU_BESAR");
      }
    }
    const pas = await posMentah(port, [projectBerukuran(MAKS)], true);
    expect(pas.status).toBe(201);
  });
});
