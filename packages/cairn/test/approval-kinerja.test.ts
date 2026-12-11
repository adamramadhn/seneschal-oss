import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { Ledger } from "../src/service/ledger.js";
import { acak, isiAcak } from "./bench/data-acak.js";

/** Kueri `digantikan_oleh` lama (subquery berkorelasi, kuadratik) sebagai acuan kesetaraan. */
const NOMOR = (k: string) => `CAST(substr(${k}, 5) AS INTEGER)`;
const SELECT_LAMA = `
  SELECT a.*, (
    SELECT b.id FROM approval b
    WHERE b.status <> 'dibatalkan' AND b.jenis = a.jenis AND ${NOMOR("b.id")} > ${NOMOR("a.id")}
      AND ((a.jenis = 'tunda' AND b.pending = a.pending AND b.gerbang = a.gerbang)
        OR (a.jenis <> 'tunda' AND b.task = a.task))
    ORDER BY ${NOMOR("b.id")} DESC LIMIT 1
  ) AS digantikan_oleh
  FROM approval a`;

type Baris = Record<string, unknown>;
const versiLama = (r: Baris) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        r.id,
        r.status,
        r.keputusan,
        r.catatan,
        r.diputuskan,
        r.diputuskan_oleh,
        r.digantikan_oleh,
      ]),
    )
    .digest("hex")
    .slice(0, 16);
const keLama = (r: Baris): Baris => ({
  ...r,
  kartu: JSON.parse(r.kartu as string),
  versi: versiLama(r),
});

function lama(l: Ledger, where = "", arg: string[] = []) {
  return (l.core.db.prepare(`${SELECT_LAMA} ${where} ORDER BY a.rowid`).all(...arg) as Baris[]).map(
    keLama,
  );
}

/** Mengacak status sebagian approval lagi (memutuskan/membatalkan) agar kasus lebih beragam. */
function ubahAcak(l: Ledger, benih: number) {
  const r = acak(benih);
  const ids = (l.core.db.prepare("SELECT id FROM approval").all() as { id: string }[]).map(
    (x) => x.id,
  );
  const st = l.core.db.prepare(
    "UPDATE approval SET status = ?, keputusan = ?, catatan = ?, diputuskan = ?, diputuskan_oleh = ? WHERE id = ?",
  );
  for (let i = 0; i < ids.length / 5; i++) {
    const s = r.pilih(["waiting", "decided", "dibatalkan"] as const);
    const k = s === "decided" ? r.pilih(["setuju", "tolak"]) : null;
    st.run(
      s,
      k,
      k ? "c" : null,
      k ? "2026-12-02T00:00:00.000Z" : null,
      k ? "o" : null,
      r.pilih(ids),
    );
  }
}

describe("digantikan_oleh: implementasi O(N) setara dengan kueri lama", () => {
  for (const benih of [1, 2, 3, 4, 5, 6, 7, 8]) {
    test(`data acak benih ${benih}`, () => {
      const l = Ledger.buka(":memory:");
      // Sedikit task dan banyak approval → banyak penggantian per kunci.
      isiAcak(l, { nTask: 1 + (benih % 4) * 3, nApproval: 150 + benih * 40, benih });
      for (let putaran = 0; putaran < 2; putaran++) {
        if (putaran) ubahAcak(l, benih * 101);
        const acuan = lama(l);
        expect(acuan.some((a) => a.digantikan_oleh)).toBe(true);
        expect(l.approvals.list()).toEqual(acuan);
        for (const status of ["waiting", "decided", "dibatalkan"] as const) {
          expect(l.approvals.list({ status })).toEqual(lama(l, "WHERE a.status = ?", [status]));
          expect(l.approvals.list({ status, project: "PRJ-1" })).toEqual(
            lama(l, "WHERE a.status = ? AND a.project = ?", [status, "PRJ-1"]),
          );
        }
        expect(l.approvals.list({ project: "PRJ-X" })).toEqual([]);
        for (const a of acuan) expect(l.approvals.get(a.id as string)).toEqual(a);
        // Urutan kunci JSON respons tetap sama (digantikan_oleh di akhir kolom).
        expect(Object.keys(l.approvals.list()[0] as object)).toEqual(
          Object.keys(acuan[0] as object),
        );
      }
      l.tutup();
    });
  }

  test("APR-10 menggantikan APR-9 (numerik, bukan leksikal); jenis lain bukan pengganti", () => {
    const l = Ledger.buka(":memory:");
    isiAcak(l, { nTask: 1, nApproval: 0, benih: 1 });
    const db = l.core.db;
    const sisip = db.prepare(
      `INSERT INTO approval (id, project, task, jenis, kartu, status, pending, gerbang, dibuat)
       VALUES (?, 'PRJ-1', ?, ?, '"k"', 'waiting', ?, ?, 'x')`,
    );
    sisip.run("APR-10", "T-1", "spec", null, null);
    sisip.run("APR-9", "T-1", "spec", null, null);
    sisip.run("APR-11", "T-1", "kontrak", null, null);
    sisip.run("APR-12", "T-1", "tunda", "PND-1", "task");
    sisip.run("APR-13", null, "tunda", "PND-1", "rilis");
    sisip.run("APR-14", "T-1", "tunda", "PND-1", "task");
    const peta = Object.fromEntries(l.approvals.list().map((a) => [a.id, a.digantikan_oleh]));
    expect(peta).toEqual({
      "APR-9": "APR-10",
      "APR-10": null,
      "APR-11": null,
      "APR-12": "APR-14",
      "APR-13": null,
      "APR-14": null,
    });
    expect(l.approvals.list()).toEqual(lama(l));
  });
});

describe("pembersihan idempotency", () => {
  test("hanya entri lebih tua dari batas yang dihapus; per batch; 0 = mati", () => {
    let sekarang = new Date("2026-12-05T00:00:00.000Z").getTime();
    const l = Ledger.buka(":memory:", { now: () => new Date(sekarang) });
    const sisip = l.core.db.prepare(
      "INSERT INTO idempotency (peran, kunci, hash, status, body, dibuat) VALUES ('agent', ?, 'h', 201, '{}', ?)",
    );
    const HARI = 86_400_000;
    for (let i = 0; i < 1203; i++) {
      sisip.run(`k${i}`, new Date(sekarang - (i % 60) * HARI - 1).toISOString());
    }
    const sisa = () =>
      (l.core.db.prepare("SELECT COUNT(*) AS n FROM idempotency").get() as { n: number }).n;
    expect(l.core.bersihkanIdempotency(0)).toBe(0);
    expect(sisa()).toBe(1203);
    // i % 60 ≥ 30 → umur > 30 hari: 30 dari tiap 60 → 600 baris (+3 sisa: i=1200..1202 → 0..2 hari).
    expect(l.core.bersihkanIdempotency(30 * HARI, 7)).toBe(600);
    expect(sisa()).toBe(603);
    expect(l.core.bersihkanIdempotency(30 * HARI)).toBe(0);
    sekarang += 365 * HARI;
    expect(l.core.bersihkanIdempotency(30 * HARI)).toBe(603);
  });

  test("kunci yang sudah dibersihkan dieksekusi sebagai permintaan baru", async () => {
    const { buatApp } = await import("../src/http/app.js");
    let sekarang = new Date("2026-12-05T00:00:00.000Z").getTime();
    const l = Ledger.buka(":memory:", { now: () => new Date(sekarang) });
    const token = { owner: "o".repeat(40), system: "s".repeat(40), agent: "a".repeat(40) };
    const app = buatApp({ ledger: l, token });
    const kirim = () =>
      app.request("/ledger/projects", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token.agent}`,
          "content-type": "application/json",
          "idempotency-key": "k-1",
        },
        body: JSON.stringify({ nama: "A", tujuan: "t" }),
      });
    const a = await kirim();
    const b = await kirim();
    expect(b.headers.get("idempotent-replayed")).toBe("true");
    expect((await b.json()).id).toBe((await a.json()).id);
    sekarang += 31 * 86_400_000;
    expect(l.core.bersihkanIdempotency(30 * 86_400_000)).toBe(1);
    const c = await kirim();
    expect(c.headers.get("idempotent-replayed")).toBeNull();
    expect((await c.json()).id).toBe("PRJ-2");
  });

  test("CAIRN_IDEMPOTENCY_HARI: bawaan 30, pecahan boleh, negatif/bukan angka ditolak", async () => {
    const { bacaKonfig } = await import("../src/http/config.js");
    const env = {
      CAIRN_TOKEN_OWNER: "o".repeat(40),
      CAIRN_TOKEN_SYSTEM: "s".repeat(40),
      CAIRN_TOKEN_AGENT: "a".repeat(40),
    };
    expect(bacaKonfig(env).idempotencyHari).toBe(30);
    expect(bacaKonfig({ ...env, CAIRN_IDEMPOTENCY_HARI: "" }).idempotencyHari).toBe(30);
    expect(bacaKonfig({ ...env, CAIRN_IDEMPOTENCY_HARI: "0" }).idempotencyHari).toBe(0);
    expect(bacaKonfig({ ...env, CAIRN_IDEMPOTENCY_HARI: "0.5" }).idempotencyHari).toBe(0.5);
    expect(() => bacaKonfig({ ...env, CAIRN_IDEMPOTENCY_HARI: "-1" })).toThrow(/desimal 0\.\.3650/);
    expect(() => bacaKonfig({ ...env, CAIRN_IDEMPOTENCY_HARI: "tiga" })).toThrow(/desimal/);
  });
});
