import { describe, expect, test } from "vitest";
import { saringNilai, saringTeks } from "../src/http/saring.js";
import { Ledger } from "../src/service/ledger.js";
import { AGENT, majukan, OWNER } from "./helpers.js";

describe("penyaring: alamat & kredensial tambahan", () => {
  test.each([
    ["connect fe80::1%eth0 gagal", "connect [host] gagal", ["fe80", "eth0"]],
    ["ke 2001:db8::7 mati", "ke [host] mati", ["2001", "db8"]],
    ["::ffff:10.0.0.5 ditolak", "[host] ditolak", ["ffff", "10.0.0.5"]],
    ["2001:0db8:0000:0000:0000:ff00:0042:8329 x", "[host] x", ["0db8"]],
    ["[fe80::1%eth0]:80 x", "[host] x", ["eth0"]],
    ["cairn:7420 mati", "[host] mati", ["cairn", "7420"]],
    ["connect cairn:7420.", "connect [host].", ["7420"]],
    ["user:pass@db.internal:5432 gagal", "[kredensial]@[host] gagal", ["pass", "db.internal"]],
    ["postgres:s3cr3t@db/x", "[kredensial]@[host]/x", ["s3cr3t"]],
    ["admin:pw@10.0.0.5 x", "[kredensial]@[host] x", ["pw@", "10.0.0.5"]],
    ["owner:pw@db.internal:5432", "[kredensial]@[host]", ["pw", "db.internal"]],
    ["root@10.0.0.5 menolak", "root@[host] menolak", ["10.0.0.5"]],
    ["gagal /app/dist/server.js:10", "gagal [path]:10", ["/app", "server.js"]],
    ["baca ./data/cairn.db", "baca [path]", ["data", "cairn.db"]],
    ["~/x/y dan ../etc/z", "[path] dan [path]", ["~/", "etc"]],
    ["buka /cairn.db", "buka [path]", ["cairn.db"]],
    ["ke 1.2.3.4", "ke [host]", ["1.2.3.4"]],
  ])("%s", (kotor, bersih, bocor) => {
    expect(saringTeks(kotor)).toBe(bersih);
    for (const b of bocor) expect(saringTeks(kotor)).not.toContain(b);
  });

  test("string versi & data domain tidak disensor", () => {
    for (const s of [
      "versi 1.2.3.4",
      "version 1.2.3.4",
      "v1.2.3.4",
      "1.2.3.4.5",
      "999.1.1.1",
      "oleh pemilik@contoh.id pada 2026-12-04T00:00:00.000Z",
      "rute GET /ledger/approvals/APR-1 tidak ada",
      "repo adamramadhn/kerangka-api, blocking_for: task:T-1",
      "catatan_wajib versi_dikirim digantikan_oleh APR-10 PRJ-2 T-3 PND-4",
      "Idempotency-Key harus 1-200 karakter ASCII tanpa spasi",
      "pada 12:30:45, baris:1, setuju/tolak, std::io::Error, aa:bb:cc:dd:ee:ff",
      "a.b@c.id",
    ]) {
      expect(saringTeks(s), s).toBe(s);
    }
  });

  test("galat validasi nyata dari ledger lolos utuh", () => {
    const l = Ledger.buka(":memory:");
    const p = l.projects.create(AGENT, { nama: "K", tujuan: "x", repo: "o/r" });
    const t = l.tasks.create(AGENT, { project: p.id, judul: "T" });
    majukan(l, t.id, "review");
    const a1 = l.approvals.create(AGENT, { task: t.id, jenis: "sensitif", kartu: "x" });
    const a2 = l.approvals.create(AGENT, { task: t.id, jenis: "sensitif", kartu: "y" });
    const galat: unknown[] = [];
    const tangkap = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        galat.push({ pesan: (e as Error).message, detail: (e as { detail?: unknown }).detail });
      }
    };
    tangkap(() => l.approvals.decide(OWNER, a2.id, { keputusan: "tolak" }));
    tangkap(() => l.approvals.decide(OWNER, a1.id, { keputusan: "setuju" }));
    tangkap(() => l.approvals.decide(OWNER, a2.id, { keputusan: "setuju", versi: "0".repeat(16) }));
    l.approvals.decide({ peran: "owner", pelaku: "owner:pemilik@contoh.id" }, a2.id, {
      keputusan: "setuju",
    });
    tangkap(() => l.approvals.decide(OWNER, a2.id, { keputusan: "setuju" }));
    tangkap(() => l.tasks.get("T-99"));
    expect(galat).toHaveLength(5);
    const json = JSON.stringify(galat);
    expect(json).toContain("owner:pemilik@contoh.id");
    expect(json).toContain("versi_dikirim");
    expect(json).toContain("digantikan");
    for (const g of galat as { pesan: string; detail?: Record<string, unknown> }[]) {
      expect(saringTeks(g.pesan)).toBe(g.pesan);
      // diputuskan_oleh `owner:pemilik@contoh.id` utuh lewat kunci pelaku (saringNilai), bukan teks bebas.
      expect(saringNilai(g.detail ?? null)).toEqual(g.detail ?? null);
    }
  });
});
