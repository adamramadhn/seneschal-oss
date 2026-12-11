import { afterEach, describe, expect, test, vi } from "vitest";
import { buatApp } from "../src/http/app.js";
import { peranDariHeader, validasiToken } from "../src/http/auth.js";
import { bacaKonfig } from "../src/http/config.js";
import { Ledger } from "../src/service/ledger.js";

const TOKEN = {
  owner: "owner-token-0123456789abcdef0123456789",
  system: "system-token-0123456789abcdef012345678",
  agent: "agent-token-0123456789abcdef0123456789",
};

afterEach(() => vi.restoreAllMocks());

describe("pembandingan token", () => {
  test("peran dari token yang tepat; token salah, kosong, atau beda panjang ditolak", () => {
    expect(peranDariHeader(`Bearer ${TOKEN.owner}`, TOKEN)).toBe("owner");
    expect(peranDariHeader(`bearer ${TOKEN.system}`, TOKEN)).toBe("system");
    expect(peranDariHeader(`Bearer ${TOKEN.agent}`, TOKEN)).toBe("agent");
    expect(peranDariHeader(`Bearer ${TOKEN.agent}x`, TOKEN)).toBeNull();
    expect(peranDariHeader(`Bearer ${TOKEN.agent.slice(0, -1)}`, TOKEN)).toBeNull();
    expect(peranDariHeader("Bearer ", TOKEN)).toBeNull();
    expect(peranDariHeader(undefined, TOKEN)).toBeNull();
    expect(peranDariHeader(TOKEN.owner, TOKEN)).toBeNull();
  });
});

describe("token tidak pernah bocor", () => {
  test("tidak masuk event, respons error, log, maupun pesan validasi konfigurasi", async () => {
    const log = {
      error: vi.spyOn(console, "error").mockImplementation(() => {}),
      log: vi.spyOn(console, "log").mockImplementation(() => {}),
      warn: vi.spyOn(console, "warn").mockImplementation(() => {}),
    };
    const ledger = Ledger.buka(":memory:");
    const app = buatApp({ ledger, token: TOKEN });
    const teksRespons: string[] = [];
    const minta = async (
      peran: keyof typeof TOKEN | "salah" | null,
      method: string,
      path: string,
      body?: unknown,
    ) => {
      const authorization =
        peran === null
          ? undefined
          : peran === "salah"
            ? `Bearer ${TOKEN.agent}-salah`
            : `Bearer ${TOKEN[peran]}`;
      const res = await app.request(path, {
        method,
        headers: {
          ...(authorization ? { authorization } : {}),
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          "x-cairn-actor": "uji",
        },
        body:
          body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
      });
      const teks = await res.text();
      teksRespons.push(teks);
      return { status: res.status, teks };
    };

    // Jalur sukses dan gagal: 401, 403, 404, 409, 422, JSON rusak, kunci repo.
    await minta(null, "GET", "/ledger/projects");
    await minta("salah", "GET", "/ledger/projects");
    await minta("agent", "POST", "/ledger/projects", { nama: "P", tujuan: "t", repo: "a/b" });
    await minta("agent", "POST", "/ledger/tasks", { project: "PRJ-1", judul: "T" });
    await minta("agent", "POST", "/ledger/approvals", { task: "T-1", jenis: "spec", kartu: "x" });
    await minta("agent", "POST", "/ledger/approvals/APR-1/decide", { keputusan: "setuju" });
    await minta("agent", "POST", "/ledger/projects", "{rusak");
    await minta("agent", "GET", "/ledger/tasks/T-99");
    await minta("agent", "POST", "/ledger/locks/acquire", { repo: "a/b", holder: "x" });
    const kunci = await minta("system", "POST", "/ledger/locks/acquire", {
      repo: "a/b",
      holder: "q",
    });
    const tokenKunci = (JSON.parse(kunci.teks) as { token: string }).token;
    await minta("system", "POST", "/ledger/locks/acquire", { repo: "a/b", holder: "q2" });
    await minta("system", "POST", "/ledger/locks/heartbeat", { repo: "a/b", token: "salah" });
    await minta("system", "POST", "/ledger/locks/release", { repo: "a/b", token: tokenKunci });
    await minta("system", "POST", "/ledger/locks/acquire", { repo: "a/c", holder: "q" });
    const daftarKunci = await minta("agent", "GET", "/ledger/locks");

    const semuaToken = [...Object.values(TOKEN), tokenKunci];
    const event = JSON.stringify(ledger.core.db.prepare("SELECT * FROM event").all());
    const idem = JSON.stringify(ledger.core.db.prepare("SELECT * FROM idempotency").all());
    const keluaranLog = JSON.stringify([
      log.error.mock.calls,
      log.log.mock.calls,
      log.warn.mock.calls,
    ]);
    const galatKonfig = [
      () => validasiToken({ ...TOKEN, agent: "pendek" }),
      () => validasiToken({ ...TOKEN, agent: TOKEN.owner }),
      () => validasiToken({ ...TOKEN, owner: undefined }),
      () =>
        bacaKonfig({
          CAIRN_TOKEN_OWNER: TOKEN.owner,
          CAIRN_TOKEN_SYSTEM: TOKEN.owner,
          CAIRN_TOKEN_AGENT: TOKEN.agent,
        }),
    ].map((f) => {
      try {
        f();
      } catch (e) {
        return (e as Error).message;
      }
      return "";
    });

    for (const t of semuaToken.filter((x) => x !== tokenKunci)) {
      for (const [nama, isi] of [
        ["event", event],
        ["idempotency", idem],
        ["respons", teksRespons.join("\n")],
        ["log", keluaranLog],
        ["galat konfigurasi", galatKonfig.join("\n")],
      ] as const) {
        expect(isi, `token bocor ke ${nama}`).not.toContain(t);
      }
    }
    // Token kunci repo hanya boleh ada di respons acquire milik pemegangnya.
    expect(event).not.toContain(tokenKunci);
    expect(idem).not.toContain(tokenKunci);
    expect(keluaranLog).not.toContain(tokenKunci);
    expect(daftarKunci.teks).not.toContain(tokenKunci);
    const responsLain = teksRespons.filter((r) => r !== kunci.teks);
    expect(responsLain.join("\n")).not.toContain(tokenKunci);
    expect(galatKonfig.every((m) => m.length > 0)).toBe(true);
  });
});

describe("konfigurasi server", () => {
  test("bind default 127.0.0.1, port 7420", () => {
    const k = bacaKonfig({
      CAIRN_TOKEN_OWNER: TOKEN.owner,
      CAIRN_TOKEN_SYSTEM: TOKEN.system,
      CAIRN_TOKEN_AGENT: TOKEN.agent,
    });
    expect(k.host).toBe("127.0.0.1");
    expect(k.port).toBe(7420);
  });

  test("host bisa diubah eksplisit; token tetap wajib", () => {
    const k = bacaKonfig({
      CAIRN_HOST: "100.64.0.1",
      CAIRN_TOKEN_OWNER: TOKEN.owner,
      CAIRN_TOKEN_SYSTEM: TOKEN.system,
      CAIRN_TOKEN_AGENT: TOKEN.agent,
    });
    expect(k.host).toBe("100.64.0.1");
    expect(() => bacaKonfig({})).toThrow(/wajib/);
  });
});
