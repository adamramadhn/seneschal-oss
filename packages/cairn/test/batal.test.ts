import { describe, expect, test } from "vitest";
import { MAKS_ALASAN_BATAL } from "../src/domain/skema.js";
import { buatApp } from "../src/http/app.js";
import { AGENT, events, ledgerUji, majukan, OWNER, SYSTEM, sisipApproval } from "./helpers.js";

/** Status akhir task `dibatalkan` (migrasi 4): aturan, efek samping, peran, HTTP. */

const ALASAN = "Duplikat pilot; sudah selesai lewat T-4";

function dengan(nTask: number) {
  const u = ledgerUji();
  const ids: string[] = [];
  for (let i = 0; i < nTask; i++) {
    ids.push(u.l.tasks.create(AGENT, { project: u.project.id, judul: `Task ${i + 1}` }).id);
  }
  return { ...u, ids };
}

describe("membatalkan task", () => {
  test("spec → dibatalkan: status akhir, alasan tersimpan, event, transisi apa pun ditolak", () => {
    const { l, ids } = dengan(1);
    const t = l.tasks.batalkan(OWNER, ids[0] as string, { alasan: `  ${ALASAN}  ` });
    expect(t).toMatchObject({
      status: "dibatalkan",
      alasan_dibatalkan: ALASAN,
      resume_status: null,
      alasan_blocked: [],
    });
    const ev = events(l, "task.dibatalkan");
    expect(ev).toHaveLength(1);
    expect(JSON.parse(ev[0]?.data as string)).toMatchObject({ dari: "spec", alasan: ALASAN });
    for (const status of ["spec", "desain", "merged", "dibatalkan", "blocked"]) {
      expect(() => l.tasks.transisi(SYSTEM, ids[0] as string, { status })).toThrow(/dibatalkan/);
    }
    // Task lain tak terpengaruh; list memuat task dibatalkan dengan alasan.
    expect(l.tasks.list().map((x) => x.alasan_dibatalkan)).toEqual([ALASAN]);
  });

  test("task aktif lain berstatus null pada alasan_dibatalkan", () => {
    const { l, ids } = dengan(2);
    l.tasks.batalkan(OWNER, ids[0] as string, { alasan: ALASAN });
    expect(l.tasks.get(ids[1] as string).alasan_dibatalkan).toBeNull();
  });

  test("blocked (approval waiting) → dibatalkan; approval waiting ikut dibatalkan, decided tetap", () => {
    const { l, ids } = dengan(1);
    const id = ids[0] as string;
    const spec = sisipApproval(l, {
      task: id,
      jenis: "spec",
      status: "decided",
      keputusan: "setuju",
    });
    const kontrak = l.approvals.create(AGENT, { task: id, jenis: "kontrak", kartu: "k" }).id;
    expect(l.tasks.get(id).status).toBe("blocked");
    const t = l.tasks.batalkan(OWNER, id, { alasan: ALASAN });
    expect(t).toMatchObject({ status: "dibatalkan", resume_status: null, alasan_blocked: [] });
    expect(l.approvals.get(kontrak).status).toBe("dibatalkan");
    expect(l.approvals.get(spec)).toMatchObject({ status: "decided", keputusan: "setuju" });
    expect(JSON.parse(events(l, "task.dibatalkan")[0]?.data as string)).toMatchObject({
      dari: "blocked",
      efektif: "spec",
      approval_dibatalkan: [kontrak],
    });
    // Approval dibatalkan tidak bisa diputuskan; approval baru ditolak.
    expect(() => l.approvals.decide(OWNER, kontrak, { keputusan: "setuju" })).toThrow(
      /bukan waiting/,
    );
    expect(() => l.approvals.create(AGENT, { task: id, jenis: "sensitif", kartu: "x" })).toThrow(
      /dibatalkan/,
    );
  });

  test("merged tidak bisa dibatalkan (409 sudah_merged), juga di DB", () => {
    const { l, ids } = dengan(1);
    const id = ids[0] as string;
    majukan(l, id, "review");
    l.tasks.transisi(SYSTEM, id, { status: "merged" });
    expect(() => l.tasks.batalkan(OWNER, id, { alasan: ALASAN })).toThrow(/merged/);
    expect(() =>
      l.core.db
        .prepare("UPDATE task SET status = 'dibatalkan', alasan_dibatalkan = 'x' WHERE id = ?")
        .run(id),
    ).toThrow(/merged tidak bisa dibatalkan/);
  });

  test("DB menegakkan status akhir dan pasangan status/alasan", () => {
    const { l, ids } = dengan(2);
    l.tasks.batalkan(OWNER, ids[0] as string, { alasan: ALASAN });
    for (const sql of [
      "UPDATE task SET status = 'spec', alasan_dibatalkan = NULL WHERE id = ?",
      "UPDATE task SET alasan_dibatalkan = 'lain' WHERE id = ?",
      "UPDATE task SET diperbarui = 'x' WHERE id = ?",
    ]) {
      expect(() => l.core.db.prepare(sql).run(ids[0])).toThrow(/status akhir/);
    }
    expect(() =>
      l.core.db.prepare("UPDATE task SET status = 'dibatalkan' WHERE id = ?").run(ids[1]),
    ).toThrow(/CHECK/);
    expect(() =>
      l.core.db.prepare("UPDATE task SET alasan_dibatalkan = 'x' WHERE id = ?").run(ids[1]),
    ).toThrow(/CHECK/);
  });

  test("idempoten: alasan sama → apa adanya tanpa event baru; alasan lain → 409", () => {
    const { l, ids } = dengan(1);
    const id = ids[0] as string;
    const a = l.tasks.batalkan(OWNER, id, { alasan: ALASAN });
    const b = l.tasks.batalkan(SYSTEM, id, { alasan: ALASAN });
    expect(b).toEqual(a);
    expect(events(l, "task.dibatalkan")).toHaveLength(1);
    expect(() => l.tasks.batalkan(OWNER, id, { alasan: "lain" })).toThrow(/alasan lain/);
  });

  test("peran: owner dan system boleh; agent ditolak", () => {
    const { l, ids } = dengan(2);
    expect(() => l.tasks.batalkan(AGENT, ids[0] as string, { alasan: ALASAN })).toThrow(
      /batalkanTask/,
    );
    expect(l.tasks.batalkan(SYSTEM, ids[0] as string, { alasan: ALASAN }).status).toBe(
      "dibatalkan",
    );
    expect(l.tasks.batalkan(OWNER, ids[1] as string, { alasan: ALASAN }).status).toBe("dibatalkan");
  });

  test.each([
    [{}, /wajib|expected string/i],
    [{ alasan: "" }, /wajib/],
    [{ alasan: "   " }, /wajib/],
    [{ alasan: "a".repeat(MAKS_ALASAN_BATAL + 1) }, /maksimal/],
    [{ alasan: "baris\nbaru" }, /kontrol/],
    [{ alasan: "tab\there" }, /kontrol/],
    [{ alasan: "nul\u0000" }, /kontrol/],
    [{ alasan: "c1\u0085" }, /kontrol/],
    [{ alasan: "pemisah\u2028baris" }, /kontrol/],
    [{ alasan: "bidi\u202eabc" }, /kontrol/],
    [{ alasan: 5 }, /expected string|string/i],
  ])("alasan tidak sah ditolak 422: %j", (body, pesan) => {
    const { l, ids } = dengan(1);
    try {
      l.tasks.batalkan(OWNER, ids[0] as string, body);
      expect.unreachable();
    } catch (e) {
      const err = e as { kode: string; detail: { masalah: { pesan: string }[] } };
      expect(err.kode).toBe("VALIDASI");
      expect(err.detail.masalah.map((m) => m.pesan).join(" ")).toMatch(pesan);
    }
    expect(l.tasks.get(ids[0] as string).status).toBe("spec");
  });

  test("alasan tepat di batas panjang diterima; emoji dan aksara non-latin diterima", () => {
    const { l, ids } = dengan(2);
    expect(
      l.tasks.batalkan(OWNER, ids[0] as string, { alasan: "a".repeat(MAKS_ALASAN_BATAL) })
        .alasan_dibatalkan,
    ).toHaveLength(MAKS_ALASAN_BATAL);
    expect(
      l.tasks.batalkan(OWNER, ids[1] as string, { alasan: "Duplikat 👍 — ganda ✓ مكرر" })
        .alasan_dibatalkan,
    ).toBe("Duplikat 👍 — ganda ✓ مكرر");
  });

  test("task tak ada → 404", () => {
    const { l } = dengan(0);
    expect(() => l.tasks.batalkan(OWNER, "T-99", { alasan: ALASAN })).toThrow(/tidak ditemukan/);
  });
});

describe("induk/anak dan dependensi", () => {
  test("induk dengan anak aktif ditolak (anak_aktif); setelah anak dibatalkan, induk bisa", () => {
    const { l, project, ids } = dengan(1);
    const induk = ids[0] as string;
    const a1 = l.tasks.create(AGENT, { project: project.id, judul: "anak 1", induk }).id;
    const a2 = l.tasks.create(AGENT, { project: project.id, judul: "anak 2", induk }).id;
    try {
      l.tasks.batalkan(OWNER, induk, { alasan: ALASAN });
      expect.unreachable();
    } catch (e) {
      expect(e).toMatchObject({
        kode: "KONFLIK",
        detail: { aturan: "anak_aktif", anak: [a1, a2] },
      });
    }
    l.tasks.batalkan(OWNER, a1, { alasan: ALASAN });
    // Anak merged tidak menahan.
    majukan(l, a2, "review");
    l.tasks.transisi(SYSTEM, a2, { status: "merged" });
    expect(l.tasks.batalkan(OWNER, induk, { alasan: ALASAN }).status).toBe("dibatalkan");
    // Induk dibatalkan tidak bisa mendapat anak baru.
    expect(() => l.tasks.create(AGENT, { project: project.id, judul: "anak 3", induk })).toThrow(
      /tidak bisa menjadi induk/,
    );
  });

  test("anak dibatalkan: rekonsiliasi induk tidak menyentuhnya", () => {
    const { l, project, ids } = dengan(1);
    const induk = ids[0] as string;
    const anak = l.tasks.create(AGENT, { project: project.id, judul: "anak", induk }).id;
    l.tasks.batalkan(OWNER, anak, { alasan: ALASAN });
    l.approvals.create(AGENT, { task: induk, jenis: "spec", kartu: "s" });
    expect(l.tasks.get(induk).status).toBe("blocked");
    expect(l.tasks.get(anak)).toMatchObject({ status: "dibatalkan", alasan_dibatalkan: ALASAN });
  });

  test("dependen aktif menolak (dependen_aktif); dependensi baru ke task dibatalkan ditolak", () => {
    const { l, project, ids } = dengan(2);
    const [a, b] = ids as [string, string];
    l.tasks.tambahDeps(AGENT, b, [a]);
    expect(() => l.tasks.batalkan(OWNER, a, { alasan: ALASAN })).toThrow(/dependensi task aktif/);
    l.tasks.batalkan(OWNER, b, { alasan: ALASAN });
    l.tasks.batalkan(OWNER, a, { alasan: ALASAN });
    const c = l.tasks.create(AGENT, { project: project.id, judul: "C" }).id;
    expect(() => l.tasks.tambahDeps(AGENT, c, [a])).toThrow(/tidak bisa menjadi dependensi/);
    expect(() =>
      l.tasks.create(AGENT, { project: project.id, judul: "D", depends_on: [a] }),
    ).toThrow(/tidak bisa menjadi dependensi/);
    expect(() => l.tasks.tambahDeps(AGENT, a, [c])).toThrow(/dependensi tidak bisa ditambah/);
  });
});

describe("antrean dan pending", () => {
  function diAntrean() {
    const u = dengan(1);
    const id = u.ids[0] as string;
    majukan(u.l, id, "review");
    u.l.queue.enqueue(AGENT, { task: id, branch: "f/x", base: "main" });
    return { ...u, id };
  }

  test("item ready → halted akar dengan alasan; requeue dan enqueue ditolak", () => {
    const { l, id } = diAntrean();
    expect(l.queue.get(id).status).toBe("ready");
    l.tasks.batalkan(OWNER, id, { alasan: ALASAN });
    expect(l.queue.get(id)).toMatchObject({
      status: "halted",
      halted_by: null,
      alasan: `task dibatalkan: ${ALASAN}`,
    });
    expect(() => l.queue.requeue(OWNER, id)).toThrow(/review/);
    expect(() => l.queue.enqueue(AGENT, { task: id, branch: "f/x", base: "main" })).toThrow(
      /tidak bisa masuk antrean/,
    );
  });

  test("item ci → 409 antrean_ci, tidak ada yang berubah", () => {
    const { l, id } = diAntrean();
    const k = l.locks.acquire(SYSTEM, { repo: "adamramadhn/kerangka-api", holder: "q" }).token;
    l.queue.transisi(SYSTEM, id, { status: "ci", token: k });
    try {
      l.tasks.batalkan(OWNER, id, { alasan: ALASAN });
      expect.unreachable();
    } catch (e) {
      expect(e).toMatchObject({ kode: "KONFLIK", detail: { aturan: "antrean_ci" } });
    }
    expect(l.tasks.get(id).status).toBe("review");
    expect(l.queue.get(id).status).toBe("ci");
    expect(events(l, "task.dibatalkan")).toHaveLength(0);
  });

  test("item halted (akar) tetap; task tetap bisa dibatalkan", () => {
    const { l, id } = diAntrean();
    l.queue.transisi(SYSTEM, id, { status: "halted", alasan: "manual" });
    l.tasks.batalkan(OWNER, id, { alasan: ALASAN });
    expect(l.queue.get(id)).toMatchObject({ status: "halted", alasan: "manual" });
  });

  test("pending: target/asal dibatalkan ditolak; pending task:X tak lagi menahan gerbang rilis", () => {
    const { l, project, ids } = dengan(2);
    const [a, b] = ids as [string, string];
    const p = l.pending.create(AGENT, {
      project: project.id,
      task_asal: b,
      judul: "sisa",
      alasan: "nanti",
      blocking_for: `task:${a}`,
    });
    expect(l.pending.gerbangRilis(project.id).penahan.map((x) => x.id)).toEqual([p.id]);
    l.tasks.batalkan(OWNER, a, { alasan: ALASAN });
    expect(l.pending.gerbangRilis(project.id)).toMatchObject({ lolos: true, penahan: [] });
    expect(l.pending.get(p.id).status).toBe("open");
    const baru = { project: project.id, task_asal: b, judul: "x", alasan: "y" };
    expect(() => l.pending.create(AGENT, { ...baru, blocking_for: `task:${a}` })).toThrow(
      /tidak bisa ditahan/,
    );
    l.tasks.batalkan(OWNER, b, { alasan: ALASAN });
    expect(() => l.pending.create(AGENT, { ...baru, blocking_for: "rilis" })).toThrow(
      /tidak bisa mencatat pending/,
    );
  });

  test("approval tunda gerbang task yang waiting ikut dibatalkan", () => {
    const { l, project, ids } = dengan(2);
    const [a, b] = ids as [string, string];
    const p = l.pending.create(AGENT, {
      project: project.id,
      task_asal: b,
      judul: "sisa",
      alasan: "nanti",
      blocking_for: `task:${a}`,
    });
    const w = l.approvals.create(AGENT, {
      jenis: "tunda",
      pending_id: p.id,
      gerbang: "task",
      kartu: "waive",
    });
    expect(w.task).toBe(a);
    l.tasks.batalkan(OWNER, a, { alasan: ALASAN });
    expect(l.approvals.get(w.id).status).toBe("dibatalkan");
  });

  test("digest menghitung task dibatalkan terpisah", () => {
    const { l, project, ids } = dengan(2);
    l.tasks.batalkan(OWNER, ids[0] as string, { alasan: ALASAN });
    expect(l.digest.susun(project.id)).toContain("2 task (1 spec, 1 dibatalkan)");
  });
});

describe("HTTP POST /ledger/tasks/:id/cancel", () => {
  const TOKEN = {
    owner: "owner-token-0123456789abcdef0123456789",
    system: "system-token-0123456789abcdef012345678",
    agent: "agent-token-0123456789abcdef0123456789",
    readonly: "readonly-token-0123456789abcdef01234567",
  };
  function siap() {
    const { l, ids } = dengan(2);
    const app = buatApp({ ledger: l, token: TOKEN });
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
    return { l, ids, minta };
  }

  test("owner 200; ulang dengan Idempotency-Key = replay; agent/readonly 403; 422; 409", async () => {
    const { l, ids, minta } = siap();
    const [a, b] = ids as [string, string];
    const jalur = `/ledger/tasks/${a}/cancel`;
    expect((await minta("agent", jalur, { alasan: ALASAN })).status).toBe(403);
    expect((await minta("readonly", jalur, { alasan: ALASAN })).status).toBe(403);
    expect((await minta("owner", jalur, { alasan: "" })).status).toBe(422);
    const r = await minta("owner", jalur, { alasan: ALASAN }, { "idempotency-key": "batal-1" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: a, status: "dibatalkan", alasan_dibatalkan: ALASAN });
    const ulang = await minta("owner", jalur, { alasan: ALASAN }, { "idempotency-key": "batal-1" });
    expect(ulang.header.get("idempotent-replayed")).toBe("true");
    expect(ulang.body).toEqual(r.body);
    const lain = await minta("owner", jalur, { alasan: "lain" });
    expect(lain).toMatchObject({
      status: 409,
      body: { error: { detail: { aturan: "task_dibatalkan" } } },
    });
    const tr = await minta("system", `/ledger/tasks/${a}/transition`, { status: "spec" });
    expect(tr).toMatchObject({
      status: 409,
      body: { error: { detail: { aturan: "task_dibatalkan" } } },
    });
    const keBatal = await minta("owner", `/ledger/tasks/${b}/transition`, { status: "dibatalkan" });
    expect(keBatal.status).toBe(422);
    expect(keBatal.body.error.pesan).toMatch(/cancel/);
    expect((await minta("system", `/ledger/tasks/${b}/cancel`, { alasan: ALASAN })).status).toBe(
      200,
    );
    expect(l.tasks.list().every((t) => t.status === "dibatalkan")).toBe(true);
  });
});
