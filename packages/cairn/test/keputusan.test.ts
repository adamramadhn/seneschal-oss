import { describe, expect, test } from "vitest";
import type { CairnError } from "../src/domain/errors.js";
import { buatApp } from "../src/http/app.js";
import { Ledger } from "../src/service/ledger.js";
import { AGENT, events, jamPalsu, ledgerUji, majukan, OWNER } from "./helpers.js";

function galat(fn: () => unknown): CairnError {
  try {
    fn();
  } catch (e) {
    return e as CairnError;
  }
  throw new Error("tidak gagal");
}

function siap() {
  const ctx = ledgerUji();
  const t = ctx.l.tasks.create(AGENT, { project: ctx.project.id, judul: "Login" });
  const pending = (blocking_for: string) =>
    ctx.l.pending.create(AGENT, {
      project: ctx.project.id,
      task_asal: t.id,
      judul: "Rate limit",
      alasan: "butuh Redis",
      blocking_for,
    });
  return { ...ctx, t, pending };
}

describe("catatan wajib ditegakkan di Cairn", () => {
  test("Tolak tanpa catatan (kosong, spasi, null) ditolak 422 dan approval tetap waiting", () => {
    const { l, t } = siap();
    const a = l.approvals.create(AGENT, { task: t.id, jenis: "spec", kartu: "x" });
    for (const body of [
      { keputusan: "tolak" },
      { keputusan: "tolak", catatan: "" },
      { keputusan: "tolak", catatan: "   " },
      { keputusan: "tolak", catatan: null },
    ]) {
      const e = galat(() => l.approvals.decide(OWNER, a.id, body));
      expect(e.kode).toBe("VALIDASI");
      expect(e.message).toBe("catatan wajib untuk Tolak");
      expect(e.detail).toMatchObject({ aturan: "catatan_wajib" });
    }
    expect(l.approvals.get(a.id).status).toBe("waiting");
    expect(events(l, "approval.diputuskan")).toHaveLength(0);
    const d = l.approvals.decide(OWNER, a.id, { keputusan: "tolak", catatan: "  revisi  " });
    expect(d).toMatchObject({ status: "decided", keputusan: "tolak", catatan: "revisi" });
  });

  test("Setuju waiver (tunda) tanpa catatan ditolak; dengan catatan waiver tercatat", () => {
    const { l, pending } = siap();
    const p = pending("rilis");
    const a = l.approvals.create(AGENT, {
      jenis: "tunda",
      pending_id: p.id,
      gerbang: "rilis",
      kartu: "x",
    });
    const e = galat(() => l.approvals.decide(OWNER, a.id, { keputusan: "setuju" }));
    expect(e.kode).toBe("VALIDASI");
    expect(e.message).toBe("catatan wajib untuk Setuju pada waiver (tunda)");
    expect(l.pending.get(p.id).waivers).toEqual([]);
    l.approvals.decide(OWNER, a.id, { keputusan: "setuju", catatan: "teks sementara cukup" });
    expect(l.pending.get(p.id).waivers).toEqual(["rilis"]);
  });

  test("Setuju non-tunda boleh tanpa catatan (aturan asli hermes-client); catatan kosong jadi null", () => {
    const { l, t } = siap();
    const a = l.approvals.create(AGENT, { task: t.id, jenis: "spec", kartu: "x" });
    const d = l.approvals.decide(OWNER, a.id, { keputusan: "setuju", catatan: "  " });
    expect(d).toMatchObject({ status: "decided", keputusan: "setuju", catatan: null });
  });
});

describe("keputusan dari tampilan basi", () => {
  test("approval yang sudah diputuskan atau dibatalkan → 409 dengan keadaan sekarang", () => {
    const { l, t } = siap();
    const a = l.approvals.create(AGENT, { task: t.id, jenis: "sensitif", kartu: "x" });
    l.approvals.decide(OWNER, a.id, { keputusan: "setuju" });
    const e = galat(() => l.approvals.decide(OWNER, a.id, { keputusan: "setuju" }));
    expect(e.kode).toBe("KONFLIK");
    expect(e.detail).toMatchObject({
      aturan: "bukan_waiting",
      status: "decided",
      keputusan: "setuju",
      diputuskan_oleh: "owner-uji",
    });
    expect(events(l, "approval.diputuskan")).toHaveLength(1);
  });

  test("approval yang sudah digantikan approval lebih baru → 409, yang terbaru tetap bisa", () => {
    const { l, t } = siap();
    const lama = l.approvals.create(AGENT, { task: t.id, jenis: "spec", kartu: "v1" });
    const baru = l.approvals.create(AGENT, { task: t.id, jenis: "spec", kartu: "v2" });
    const lain = l.approvals.create(AGENT, { task: t.id, jenis: "sensitif", kartu: "s" });
    expect(l.approvals.get(lama.id).digantikan_oleh).toBe(baru.id);
    expect(l.approvals.get(baru.id).digantikan_oleh).toBeNull();
    expect(l.approvals.get(lain.id).digantikan_oleh).toBeNull();
    const e = galat(() => l.approvals.decide(OWNER, lama.id, { keputusan: "setuju" }));
    expect(e.kode).toBe("KONFLIK");
    expect(e.detail).toMatchObject({ aturan: "digantikan", digantikan_oleh: baru.id });
    expect(l.approvals.get(lama.id).status).toBe("waiting");
    l.approvals.decide(OWNER, baru.id, { keputusan: "setuju" });
    l.approvals.decide(OWNER, lain.id, { keputusan: "setuju" });
    expect(l.tasks.get(t.id).status).toBe("spec");
  });

  test("pengganti yang dibatalkan tidak dihitung; tunda dicocokkan per pending + gerbang", () => {
    const { l, t, pending } = siap();
    majukan(l, t.id, "kontrak");
    const k1 = l.approvals.create(AGENT, { task: t.id, jenis: "kontrak", kartu: "1" });
    l.tasks.transisi(AGENT, t.id, { status: "desain" }); // membatalkan k1
    l.tasks.transisi(AGENT, t.id, { status: "kontrak" });
    const k2 = l.approvals.create(AGENT, { task: t.id, jenis: "kontrak", kartu: "2" });
    expect(l.approvals.get(k1.id)).toMatchObject({ status: "dibatalkan", digantikan_oleh: k2.id });
    expect(l.approvals.get(k2.id).digantikan_oleh).toBeNull();

    const p = pending(`task:${t.id}`);
    const rilis = l.approvals.create(AGENT, {
      jenis: "tunda",
      pending_id: p.id,
      gerbang: "rilis",
      kartu: "r",
    });
    const tugas = l.approvals.create(AGENT, {
      jenis: "tunda",
      pending_id: p.id,
      gerbang: "task",
      kartu: "t",
    });
    expect(l.approvals.get(rilis.id).digantikan_oleh).toBeNull();
    expect(l.approvals.get(tugas.id).digantikan_oleh).toBeNull();
  });

  test("versi: cocok → diputuskan; basi atau format salah → ditolak", () => {
    const { l, t } = siap();
    const a = l.approvals.create(AGENT, { task: t.id, jenis: "spec", kartu: "x" });
    expect(a.versi).toMatch(/^[0-9a-f]{16}$/);
    expect(l.approvals.list({ status: "waiting" })[0]?.versi).toBe(a.versi);
    expect(
      galat(() => l.approvals.decide(OWNER, a.id, { keputusan: "setuju", versi: "x" })).kode,
    ).toBe("VALIDASI");
    // Approval lain menggantikan a: versi a berubah, keputusan dengan versi lama ditolak.
    const b = l.approvals.create(AGENT, { task: t.id, jenis: "spec", kartu: "y" });
    expect(l.approvals.get(a.id).versi).not.toBe(a.versi);
    const e = galat(() => l.approvals.decide(OWNER, a.id, { keputusan: "setuju", versi: a.versi }));
    expect(e.kode).toBe("KONFLIK");
    expect(e.detail).toMatchObject({ aturan: "versi_basi", digantikan_oleh: b.id });
    const d = l.approvals.decide(OWNER, b.id, { keputusan: "setuju", versi: b.versi });
    expect(d.status).toBe("decided");
    expect(d.versi).not.toBe(b.versi);
  });

  test("CAIRN_DECIDE_WAJIB_VERSI: tanpa versi ditolak 422", () => {
    const l = Ledger.buka(":memory:", { wajibVersiKeputusan: true });
    const p = l.projects.create(AGENT, { nama: "K", tujuan: "x", repo: "r/x" });
    const t = l.tasks.create(AGENT, { project: p.id, judul: "Login" });
    const a = l.approvals.create(AGENT, { task: t.id, jenis: "spec", kartu: "x" });
    const e = galat(() => l.approvals.decide(OWNER, a.id, { keputusan: "setuju" }));
    expect(e).toMatchObject({ kode: "VALIDASI", detail: { aturan: "versi_wajib" } });
    expect(l.approvals.decide(OWNER, a.id, { keputusan: "setuju", versi: a.versi }).status).toBe(
      "decided",
    );
  });
});

describe("Idempotency-Key pada POST /decide", () => {
  const TOKEN = {
    owner: "owner-token-0123456789abcdef0123456789",
    system: "system-token-0123456789abcdef012345678",
    agent: "agent-token-0123456789abcdef0123456789",
  };

  async function siapHttp() {
    const ledger = Ledger.buka(":memory:", { now: jamPalsu().now });
    const app = buatApp({ ledger, token: TOKEN });
    const minta = async (
      peran: keyof typeof TOKEN,
      path: string,
      body: unknown,
      header: Record<string, string> = {},
    ) => {
      const res = await app.request(path, {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN[peran]}`,
          "content-type": "application/json",
          ...header,
        },
        body: JSON.stringify(body),
      });
      // biome-ignore lint/suspicious/noExplicitAny: respons uji dibaca bebas
      return { status: res.status, body: (await res.json()) as any, header: res.headers };
    };
    const p = await minta("agent", "/ledger/projects", { nama: "K", tujuan: "x", repo: "r/x" });
    const t = await minta("agent", "/ledger/tasks", { project: p.body.id, judul: "Login" });
    /** Jenis berbeda per approval agar tidak saling menggantikan. */
    const apr = async (jenis = "sensitif") =>
      (
        await minta("agent", "/ledger/approvals", {
          task: t.body.id,
          jenis,
          kartu: "x",
        })
      ).body.id as string;
    return { ledger, minta, apr };
  }

  test("ulang dengan kunci + isi sama → 200 respons sama, tanpa keputusan/event ganda", async () => {
    const { ledger, minta, apr } = await siapHttp();
    const id = await apr();
    const k = { "idempotency-key": "hc-1b2c3d4e-0000-4000-8000-000000000001" };
    const body = { keputusan: "tolak", catatan: "belum aman" };
    const r1 = await minta("owner", `/ledger/approvals/${id}/decide`, body, k);
    const r2 = await minta("owner", `/ledger/approvals/${id}/decide`, body, k);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r2.body).toEqual(r1.body);
    expect(r1.header.get("idempotent-replayed")).toBeNull();
    expect(r2.header.get("idempotent-replayed")).toBe("true");
    expect(events(ledger, "approval.diputuskan")).toHaveLength(1);
    // Tanpa kunci, ulangan tetap 409 seperti sebelumnya.
    expect((await minta("owner", `/ledger/approvals/${id}/decide`, body)).status).toBe(409);
  });

  test("kunci sama dengan isi berbeda atau approval lain → 422, tidak ada keputusan baru", async () => {
    const { ledger, minta, apr } = await siapHttp();
    const a = await apr();
    const b = await apr("spec");
    const k = { "idempotency-key": "kunci-decide-1" };
    await minta("owner", `/ledger/approvals/${a}/decide`, { keputusan: "setuju" }, k);
    const beda = await minta(
      "owner",
      `/ledger/approvals/${a}/decide`,
      { keputusan: "tolak", catatan: "x" },
      k,
    );
    expect(beda.status).toBe(422);
    expect(beda.body.error.pesan).toMatch(/Idempotency-Key sudah dipakai/);
    const lain = await minta("owner", `/ledger/approvals/${b}/decide`, { keputusan: "setuju" }, k);
    expect(lain.status).toBe(422);
    expect(ledger.approvals.get(b).status).toBe("waiting");
    expect(events(ledger, "approval.diputuskan")).toHaveLength(1);
  });

  test("permintaan gagal tidak disimpan: kunci sama boleh dipakai setelah diperbaiki", async () => {
    const { minta, apr } = await siapHttp();
    const id = await apr();
    const k = { "idempotency-key": "kunci-decide-2" };
    const gagal = await minta("owner", `/ledger/approvals/${id}/decide`, { keputusan: "tolak" }, k);
    expect(gagal.status).toBe(422);
    expect(gagal.body.error.detail).toMatchObject({ aturan: "catatan_wajib" });
    // Isi berbeda dari percobaan gagal → tetap diterima karena kegagalan tidak disimpan.
    const ok = await minta(
      "owner",
      `/ledger/approvals/${id}/decide`,
      { keputusan: "tolak", catatan: "alasan" },
      k,
    );
    expect(ok.status).toBe(200);
  });

  test("bentuk permintaan PWA hermes-client (proxy) tetap diterima", async () => {
    const { minta, apr } = await siapHttp();
    // Proxy mengirim {keputusan} saat catatan kosong, {keputusan, catatan} bila ada, + kunci hc-<uuid>.
    const a = await apr();
    const r = await minta(
      "owner",
      `/ledger/approvals/${a}/decide`,
      { keputusan: "setuju" },
      {
        "idempotency-key": "hc-6f1c2a4e-1111-4222-8333-944455556666",
        "x-cairn-actor": "owner:a@b.id",
      },
    );
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      status: "decided",
      diputuskan_oleh: "owner:a@b.id",
      catatan: null,
    });
  });
});
