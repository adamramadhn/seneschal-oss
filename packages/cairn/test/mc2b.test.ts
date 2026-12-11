import { describe, expect, test } from "vitest";
import type { CairnError } from "../src/domain/errors.js";
import { buatApp } from "../src/http/app.js";
import { AGENT, events, ledgerUji, majukan, OWNER, SYSTEM } from "./helpers.js";

/** MC2b: idempotensi transisi antrean (W2a), ganti head saat ci (W2b), pr/head hanya system. */

function galat(fn: () => unknown): CairnError {
  try {
    fn();
  } catch (e) {
    return e as CairnError;
  }
  throw new Error("tidak gagal");
}

const H1 = "a".repeat(40);
const H2 = "b".repeat(40);
const M = "c".repeat(40);
const TOKEN = {
  owner: "owner-token-0123456789abcdef0123456789",
  system: "system-token-0123456789abcdef012345678",
  agent: "agent-token-0123456789abcdef0123456789",
};

function siap() {
  const ctx = ledgerUji();
  const { l, project } = ctx;
  const t = l.tasks.create(AGENT, { project: project.id, judul: "PR" });
  majukan(l, t.id, "review");
  const kunci = () => l.locks.acquire(SYSTEM, { repo: t.repo, holder: "antrean" }).token;
  const app = buatApp({ ledger: l, token: TOKEN });
  const minta = async (
    peran: keyof typeof TOKEN,
    path: string,
    body: unknown,
    kunciIdem?: string,
  ) => {
    const res = await app.request(path, {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN[peran]}`,
        "content-type": "application/json",
        ...(kunciIdem ? { "idempotency-key": kunciIdem } : {}),
      },
      body: JSON.stringify(body),
    });
    return {
      status: res.status,
      replay: res.headers.get("idempotent-replayed"),
      // biome-ignore lint/suspicious/noExplicitAny: respons uji dibaca bebas
      body: (await res.json()) as any,
    };
  };
  const dataEvent = (aksi: string) =>
    events(l, aksi)
      .filter((e) => e.rujukan === t.id)
      .map((e) => JSON.parse(e.data));
  return { ...ctx, t, kunci, minta, dataEvent };
}

describe("W2a: Idempotency-Key pada transisi antrean", () => {
  test("replay merged dengan kunci + body sama → 200 jawaban pertama; tanpa kunci → 409", async () => {
    const { l, t, kunci, minta } = siap();
    l.queue.enqueue(SYSTEM, { task: t.id, branch: "b", base: "main", head_sha: H1 });
    const k = kunci();
    l.queue.transisi(SYSTEM, t.id, { status: "ci", token: k });
    const path = `/ledger/queue/${t.id}/transition`;
    const body = { status: "merged", token: k, merge_sha: M };
    const idem = `merged:${t.id}:${H1}`;
    const pertama = await minta("system", path, body, idem);
    expect(pertama.status).toBe(200);
    expect(pertama.body).toMatchObject({ status: "merged", merge_sha: M });
    const ulang = await minta("system", path, body, idem);
    expect(ulang).toMatchObject({ status: 200, replay: "true", body: pertama.body });
    const tanpaKunci = await minta("system", path, body);
    expect(tanpaKunci.status).toBe(409);
    const bodyLain = await minta("system", path, { ...body, alasan: "lain" }, idem);
    expect(bodyLain.status).toBe(422);
    expect(
      events(l, "queue.status").filter((e) => JSON.parse(e.data).ke === "merged"),
    ).toHaveLength(1);
  });

  test("transisi yang gagal tidak disimpan: kunci yang sama boleh dipakai lagi setelah diperbaiki", async () => {
    const { l, t, kunci, minta } = siap();
    l.queue.enqueue(SYSTEM, { task: t.id, branch: "b", base: "main" });
    const path = `/ledger/queue/${t.id}/transition`;
    expect((await minta("system", path, { status: "ci", token: "salah" }, "ci-1")).status).toBe(
      409,
    );
    const k = kunci();
    expect((await minta("system", path, { status: "ci", token: k }, "ci-2")).status).toBe(200);
  });
});

describe("W2b: ganti head saat ci (R5, update-merge)", () => {
  function diCi() {
    const s = siap();
    s.l.queue.enqueue(SYSTEM, { task: s.t.id, branch: "b", base: "main", head_sha: H1 });
    const k = s.kunci();
    s.l.queue.transisi(SYSTEM, s.t.id, { status: "ci", token: k });
    return { ...s, k };
  }

  test("ci → ci dengan head baru oleh pemegang kunci: head berganti, event memuat head lama; merged tetap jalan", () => {
    const { l, t, k, dataEvent } = diCi();
    expect(l.queue.transisi(SYSTEM, t.id, { status: "ci", token: k, head_sha: H2 })).toMatchObject({
      status: "ci",
      head_sha: H2,
    });
    expect(dataEvent("queue.status").at(-1)).toMatchObject({
      dari: "ci",
      ke: "ci",
      head_sha: H2,
      head_sha_sebelumnya: H1,
    });
    l.queue.transisi(SYSTEM, t.id, { status: "merged", token: k, merge_sha: M });
    expect(l.queue.get(t.id)).toMatchObject({ status: "merged", head_sha: H2, merge_sha: M });
  });

  test("tanpa head_sha → 422 head_wajib; head sama → 409 head_sama; head rusak → 422", () => {
    const { l, t, k } = diCi();
    const e1 = galat(() => l.queue.transisi(SYSTEM, t.id, { status: "ci", token: k }));
    expect([e1.kode, e1.detail?.aturan]).toEqual(["VALIDASI", "head_wajib"]);
    const e2 = galat(() =>
      l.queue.transisi(SYSTEM, t.id, { status: "ci", token: k, head_sha: H1 }),
    );
    expect([e2.kode, e2.detail?.aturan]).toEqual(["KONFLIK", "head_sama"]);
    expect(
      galat(() => l.queue.transisi(SYSTEM, t.id, { status: "ci", token: k, head_sha: "x" })).kode,
    ).toBe("VALIDASI");
    expect(l.queue.get(t.id).head_sha).toBe(H1);
  });

  test("tanpa kunci sah → 409; peran selain system → 403", () => {
    const { l, t, k } = diCi();
    expect(
      galat(() => l.queue.transisi(SYSTEM, t.id, { status: "ci", token: "lain", head_sha: H2 }))
        .kode,
    ).toBe("KONFLIK");
    for (const ctx of [AGENT, OWNER]) {
      expect(
        galat(() => l.queue.transisi(ctx, t.id, { status: "ci", token: k, head_sha: H2 })).kode,
      ).toBe("TERLARANG");
    }
    expect(l.queue.get(t.id).head_sha).toBe(H1);
  });
});

describe("butir 3: pr/head_sha enqueue hanya dari system; requeue owner bisa mengosongkan", () => {
  test("agent/owner mengirim pr atau head_sha → 403, tidak ada item; tanpa field tetap boleh", async () => {
    const { l, t, minta } = siap();
    for (const ctx of [AGENT, OWNER]) {
      for (const extra of [{ pr: 999 }, { head_sha: H1 }]) {
        const e = galat(() =>
          l.queue.enqueue(ctx, { task: t.id, branch: "b", base: "main", ...extra }),
        );
        expect(e.kode).toBe("TERLARANG");
      }
    }
    expect(l.queue.ada(t.id)).toBe(false);
    const http = await minta("agent", "/ledger/queue", {
      task: t.id,
      branch: "b",
      base: "main",
      pr: 999,
    });
    expect(http.status).toBe(403);
    expect(l.queue.enqueue(AGENT, { task: t.id, branch: "b", base: "main" }).pr).toBeNull();
  });

  test("requeue owner dari halted mengosongkan pr/head_sha (urutan tetap, event tercatat)", async () => {
    const { l, t, minta, dataEvent } = siap();
    const awal = l.queue.enqueue(SYSTEM, {
      task: t.id,
      branch: "b",
      base: "main",
      pr: 999,
      head_sha: H1,
    });
    l.queue.transisi(SYSTEM, t.id, { status: "halted", alasan: "PR salah" });
    const r = await minta("owner", `/ledger/queue/${t.id}/requeue`, {
      kosongkan: ["pr", "head_sha"],
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      status: "ready",
      pr: null,
      head_sha: null,
      urutan: awal.urutan,
    });
    expect(dataEvent("queue.jejak_dikosongkan")).toEqual([
      { kolom: ["pr", "head_sha"], pr_sebelumnya: 999, head_sha_sebelumnya: H1 },
    ]);
    // Sesudah dikosongkan, daemon bisa mengisi PR yang benar.
    l.queue.enqueue(SYSTEM, { task: t.id, branch: "b", base: "main", pr: 12, head_sha: H2 });
    expect(l.queue.get(t.id)).toMatchObject({ pr: 12, head_sha: H2 });
  });

  test("requeue tanpa kosongkan mempertahankan pr; kosongkan tidak valid → 422; agent → 403", () => {
    const { l, t } = siap();
    l.queue.enqueue(SYSTEM, { task: t.id, branch: "b", base: "main", pr: 5 });
    l.queue.transisi(SYSTEM, t.id, { status: "halted" });
    expect(galat(() => l.queue.requeue(OWNER, t.id, { kosongkan: ["merge_sha"] })).kode).toBe(
      "VALIDASI",
    );
    expect(galat(() => l.queue.requeue(AGENT, t.id, { kosongkan: ["pr"] })).kode).toBe("TERLARANG");
    expect(l.queue.requeue(OWNER, t.id).pr).toBe(5);
  });
});

describe("butir 4: item lama tanpa pr/head_sha", () => {
  test("enqueue system dengan pr + head mengisi kolom yang masih NULL; sesudahnya head lain → 409", () => {
    const { l, t, dataEvent } = siap();
    l.queue.enqueue(AGENT, { task: t.id, branch: "b", base: "main" });
    const v = l.queue.enqueue(SYSTEM, {
      task: t.id,
      branch: "b",
      base: "main",
      pr: 8,
      head_sha: H1,
    });
    expect(v).toMatchObject({ pr: 8, head_sha: H1 });
    expect(dataEvent("queue.jejak_diisi")).toEqual([{ pr: 8, head_sha: H1 }]);
    // Ulang dengan nilai sama: idempoten tanpa event baru.
    l.queue.enqueue(SYSTEM, { task: t.id, branch: "b", base: "main", pr: 8, head_sha: H1 });
    expect(dataEvent("queue.jejak_diisi")).toHaveLength(1);
    expect(
      galat(() => l.queue.enqueue(SYSTEM, { task: t.id, branch: "b", base: "main", head_sha: H2 }))
        .kode,
    ).toBe("KONFLIK");
  });
});

describe("review MC2b: batas cabang dan pemulihan", () => {
  test.each([
    [["pr"], { pr: null, head_sha: H1 }],
    [["head_sha"], { pr: 7, head_sha: null }],
  ] as const)("requeue kosongkan %j hanya mengosongkan kolom itu", (kolom, harap) => {
    const { l, t } = siap();
    l.queue.enqueue(SYSTEM, { task: t.id, branch: "b", base: "main", pr: 7, head_sha: H1 });
    l.queue.transisi(SYSTEM, t.id, { status: "halted" });
    expect(l.queue.requeue(OWNER, t.id, { kosongkan: [...kolom] })).toMatchObject(harap);
  });

  test("kosongkan mempertahankan dibuat, urutan, branch, base; diperbarui maju", () => {
    const { l, t, jam } = siap();
    const awal = l.queue.enqueue(SYSTEM, { task: t.id, branch: "b", base: "dev", pr: 7 });
    l.queue.transisi(SYSTEM, t.id, { status: "halted" });
    jam.maju(60_000);
    const r = l.queue.requeue(OWNER, t.id, { kosongkan: ["pr"] });
    expect(r).toMatchObject({
      dibuat: awal.dibuat,
      urutan: awal.urutan,
      branch: "b",
      base: "dev",
      repo: awal.repo,
      project: awal.project,
      pr: null,
    });
    expect(r.diperbarui > awal.diperbarui).toBe(true);
  });

  test("S5: item ci/merged tanpa head tidak diisi lewat enqueue (409), head tetap NULL", () => {
    const { l, t, kunci } = siap();
    l.queue.enqueue(AGENT, { task: t.id, branch: "b", base: "main" });
    const k = kunci();
    l.queue.transisi(SYSTEM, t.id, { status: "ci", token: k });
    const masuk = () =>
      l.queue.enqueue(SYSTEM, { task: t.id, branch: "b", base: "main", pr: 1, head_sha: H1 });
    const e = galat(masuk);
    expect([e.kode, e.detail?.aturan]).toEqual(["KONFLIK", "isi_hanya_waiting_ready"]);
    expect(l.queue.get(t.id)).toMatchObject({ pr: null, head_sha: null });
    l.queue.transisi(SYSTEM, t.id, { status: "merged", token: k });
    expect(galat(masuk).detail?.aturan).toBe("isi_hanya_waiting_ready");
    expect(l.queue.get(t.id)).toMatchObject({ pr: null, head_sha: null });
  });

  test("S5: item waiting (dependensi belum merged) tetap boleh diisi", () => {
    const { l, project, t } = siap();
    const dep = l.tasks.create(AGENT, { project: project.id, judul: "Dep" });
    l.queue.enqueue(AGENT, { task: t.id, branch: "b", base: "main", depends_on: [dep.id] });
    expect(l.queue.get(t.id).status).toBe("waiting");
    expect(
      l.queue.enqueue(SYSTEM, { task: t.id, branch: "b", base: "main", head_sha: H1 }).head_sha,
    ).toBe(H1);
  });

  test("cabang ci → ci hanya untuk status ci: waiting/halted + head → 409 dan head tidak berubah", () => {
    const { l, project, t, kunci } = siap();
    const dep = l.tasks.create(AGENT, { project: project.id, judul: "Dep" });
    l.queue.enqueue(SYSTEM, {
      task: t.id,
      branch: "b",
      base: "main",
      head_sha: H1,
      depends_on: [dep.id],
    });
    const k = kunci();
    const ke = () => l.queue.transisi(SYSTEM, t.id, { status: "ci", token: k, head_sha: H2 });
    expect(galat(ke).kode).toBe("KONFLIK");
    expect(l.queue.get(t.id)).toMatchObject({ status: "waiting", head_sha: H1 });
    l.queue.transisi(SYSTEM, t.id, { status: "halted" });
    expect(galat(ke).kode).toBe("KONFLIK");
    expect(l.queue.get(t.id)).toMatchObject({ status: "halted", head_sha: H1 });
  });
});

test("S5: item halted tanpa head tidak diisi lewat enqueue (409), head tetap NULL", () => {
  const { l, t } = siap();
  l.queue.enqueue(AGENT, { task: t.id, branch: "b", base: "main" });
  l.queue.transisi(SYSTEM, t.id, { status: "halted", alasan: "uji" });
  const e = galat(() =>
    l.queue.enqueue(SYSTEM, { task: t.id, branch: "b", base: "main", head_sha: H1 }),
  );
  expect(e.kode).toBe("KONFLIK");
  expect(l.queue.get(t.id)).toMatchObject({ status: "halted", head_sha: null });
});
