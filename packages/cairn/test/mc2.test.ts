import { describe, expect, test } from "vitest";
import type { CairnError } from "../src/domain/errors.js";
import { buatApp } from "../src/http/app.js";
import { versiApproval } from "../src/service/approvals.js";
import { AGENT, events, ledgerUji, majukan, OWNER, SYSTEM } from "./helpers.js";

/** MC2 (fase-3 §5.6, R3, R5, S8): approval.dibuat_peran dan jejak PR/SHA di antrean + event. */

function galat(fn: () => unknown): CairnError {
  try {
    fn();
  } catch (e) {
    return e as CairnError;
  }
  throw new Error("tidak gagal");
}

const H1 = "a".repeat(40);
const H2 = "0123456789abcdef0123456789abcdef01234567";
const M = "f".repeat(40);

function siap() {
  const ctx = ledgerUji();
  const { l, project } = ctx;
  const t = l.tasks.create(AGENT, { project: project.id, judul: "PR" });
  majukan(l, t.id, "review");
  const masuk = (extra: Record<string, unknown> = {}) =>
    l.queue.enqueue(SYSTEM, { task: t.id, branch: `seneschal/${t.id}`, base: "main", ...extra });
  const kunci = () => l.locks.acquire(SYSTEM, { repo: t.repo, holder: "antrean" }).token;
  const dataEvent = (aksi: string) =>
    events(l, aksi)
      .filter((e) => e.rujukan === t.id)
      .map((e) => JSON.parse(e.data));
  return { ...ctx, t, masuk, kunci, dataEvent };
}

describe("approval.dibuat_peran", () => {
  test("diisi dari peran token pembuat, bukan pelaku", () => {
    const { l, t } = siap();
    const dari = (peran: "owner" | "system" | "agent") =>
      l.approvals.create({ peran, pelaku: "system" }, { task: t.id, jenis: "sensitif", kartu: "x" })
        .dibuat_peran;
    expect(dari("agent")).toBe("agent");
    expect(dari("system")).toBe("system");
    expect(dari("owner")).toBe("owner");
  });

  test("tidak mengubah sidik versi; immutable di DB; ikut di daftar", () => {
    const { l, t } = siap();
    const a = l.approvals.create(SYSTEM, { task: t.id, jenis: "sensitif", kartu: "x" });
    const row = l.approvals.row(a.id);
    expect(a.versi).toBe(versiApproval({ ...row, dibuat_peran: null }));
    expect(() =>
      l.core.db.prepare("UPDATE approval SET dibuat_peran = 'owner' WHERE id = ?").run(a.id),
    ).toThrow(/tidak bisa diubah/);
    expect(l.approvals.list().find((x) => x.id === a.id)?.dibuat_peran).toBe("system");
  });
});

describe("antrean: pr, head_sha, merge_sha", () => {
  test("enqueue menyimpan pr + head_sha dan mencatatnya di event", () => {
    const { masuk, dataEvent } = siap();
    expect(masuk({ pr: 12, head_sha: H1 })).toMatchObject({
      pr: 12,
      head_sha: H1,
      merge_sha: null,
    });
    expect(dataEvent("queue.masuk")[0]).toMatchObject({ pr: 12, head_sha: H1 });
  });

  test("tanpa pr/head_sha tetap seperti dulu (null)", () => {
    const { masuk } = siap();
    expect(masuk()).toMatchObject({ pr: null, head_sha: null, merge_sha: null });
  });

  test.each([
    ["pr 0", { pr: 0 }],
    ["pr negatif", { pr: -1 }],
    ["pr pecahan", { pr: 1.5 }],
    ["pr string", { pr: "12" }],
    ["head_sha pendek", { head_sha: "abc123" }],
    ["head_sha huruf besar", { head_sha: "A".repeat(40) }],
    ["head_sha bukan heks", { head_sha: "g".repeat(40) }],
    ["merge_sha saat enqueue", { merge_sha: M }],
  ])("enqueue %s → 422", (_n, extra) => {
    const { masuk } = siap();
    expect(galat(() => masuk(extra)).kode).toBe("VALIDASI");
  });

  test("enqueue ulang: sama → idempoten; head/pr berbeda → 409 (ganti head lewat transisi)", () => {
    const { masuk } = siap();
    masuk({ pr: 12, head_sha: H1 });
    expect(masuk({ pr: 12, head_sha: H1 }).head_sha).toBe(H1);
    expect(masuk().head_sha).toBe(H1); // klien lama tanpa field: tetap idempoten
    const e = galat(() => masuk({ pr: 12, head_sha: H2 }));
    expect(e.kode).toBe("KONFLIK");
    expect(e.detail).toEqual({ pr: 12, head_sha: H1 });
    expect(galat(() => masuk({ pr: 13 })).kode).toBe("KONFLIK");
  });

  test("Idempotency-Key enqueue (task + head) tetap replay setelah head berganti lewat transisi", async () => {
    const { l, t, kunci } = siap();
    const TOKEN = {
      owner: "owner-token-0123456789abcdef0123456789",
      system: "system-token-0123456789abcdef012345678",
      agent: "agent-token-0123456789abcdef0123456789",
    };
    const app = buatApp({ ledger: l, token: TOKEN });
    const body = JSON.stringify({ task: t.id, branch: "b", base: "main", pr: 5, head_sha: H1 });
    const kirim = () =>
      app.request("/ledger/queue", {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN.system}`,
          "content-type": "application/json",
          "idempotency-key": `enqueue:${t.id}:${H1}`,
        },
        body,
      });
    expect((await kirim()).status).toBe(201);
    l.queue.transisi(SYSTEM, t.id, { status: "ci", token: kunci(), head_sha: H2 });
    const ulang = await kirim();
    expect(ulang.status).toBe(201);
    expect(ulang.headers.get("idempotent-replayed")).toBe("true");
    expect(l.queue.get(t.id).head_sha).toBe(H2);
  });

  test("transisi membawa head_sha baru (R5) dan pr; merged membawa merge_sha; semuanya di event", () => {
    const { l, t, masuk, kunci, dataEvent } = siap();
    masuk({ head_sha: H1 });
    const k = kunci();
    l.queue.transisi(SYSTEM, t.id, { status: "ci", token: k, pr: 7, head_sha: H2 });
    expect(l.queue.get(t.id)).toMatchObject({ status: "ci", pr: 7, head_sha: H2, merge_sha: null });
    l.queue.transisi(SYSTEM, t.id, { status: "merged", token: k, head_sha: H2, merge_sha: M });
    expect(l.queue.get(t.id)).toMatchObject({
      status: "merged",
      pr: 7,
      head_sha: H2,
      merge_sha: M,
    });
    const st = dataEvent("queue.status");
    expect(st.find((d) => d.ke === "ci")).toMatchObject({
      pr: 7,
      head_sha: H2,
      head_sha_sebelumnya: H1,
    });
    expect(st.find((d) => d.ke === "merged")).toMatchObject({ head_sha: H2, merge_sha: M });
    expect(st.find((d) => d.ke === "merged")).not.toHaveProperty("head_sha_sebelumnya");
    expect(dataEvent("task.transisi").find((d) => d.ke === "merged")).toMatchObject({
      lewat: "antrean",
      merge_sha: M,
    });
  });

  test("merge_sha hanya pada merged: ci/halted dengan merge_sha → 422; peran selain system → 403", () => {
    const { l, t, masuk, kunci } = siap();
    masuk();
    const k = kunci();
    expect(
      galat(() => l.queue.transisi(SYSTEM, t.id, { status: "ci", token: k, merge_sha: M })).kode,
    ).toBe("VALIDASI");
    expect(
      galat(() => l.queue.transisi(SYSTEM, t.id, { status: "halted", merge_sha: M })).kode,
    ).toBe("VALIDASI");
    for (const ctx of [AGENT, OWNER]) {
      expect(
        galat(() => l.queue.transisi(ctx, t.id, { status: "merged", token: k, merge_sha: M })).kode,
      ).toBe("TERLARANG");
    }
    expect(
      galat(() => l.queue.transisi(SYSTEM, t.id, { status: "ci", token: k, head_sha: "x" })).kode,
    ).toBe("VALIDASI");
    expect(l.queue.get(t.id)).toMatchObject({ status: "ready", merge_sha: null, head_sha: null });
  });

  test("1 task = 1 PR: pr lain pada transisi → 409, dan DB menolak mengubah pr/merge_sha", () => {
    const { l, t, masuk, kunci } = siap();
    masuk({ pr: 3 });
    const k = kunci();
    const e = galat(() => l.queue.transisi(SYSTEM, t.id, { status: "ci", token: k, pr: 4 }));
    expect(e.kode).toBe("KONFLIK");
    expect(l.queue.get(t.id).status).toBe("ready");
    l.queue.transisi(SYSTEM, t.id, { status: "ci", token: k, pr: 3 });
    l.queue.transisi(SYSTEM, t.id, { status: "merged", token: k, merge_sha: M });
    expect(() => l.core.db.prepare("UPDATE queue SET pr = 9 WHERE task = ?").run(t.id)).toThrow(
      /1 task = 1 PR/,
    );
    expect(() =>
      l.core.db.prepare("UPDATE queue SET merge_sha = ? WHERE task = ?").run(H1, t.id),
    ).toThrow(/tidak bisa diubah/);
  });

  test("CHECK DB: merge_sha hanya pada item merged, SHA 40 heks huruf kecil", () => {
    const { l, t, masuk } = siap();
    masuk();
    const ubah = (kolom: string, nilai: unknown) =>
      l.core.db.prepare(`UPDATE queue SET ${kolom} = ? WHERE task = ?`).run(nilai, t.id);
    expect(() => ubah("merge_sha", M)).toThrow(/CHECK/);
    expect(() => ubah("head_sha", "A".repeat(40))).toThrow(/CHECK/);
    expect(() => ubah("pr", 0)).toThrow(/CHECK/);
    expect(() => ubah("pr", "abc")).toThrow(/CHECK/);
  });
});
