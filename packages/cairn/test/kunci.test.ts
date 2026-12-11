import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import type { CairnError } from "../src/domain/errors.js";
import { Ledger } from "../src/service/ledger.js";
import { AGENT, events, jamPalsu, OWNER, SYSTEM } from "./helpers.js";

const jalankan = promisify(execFile);
const REPO = "adamramadhn/kerangka-api";

function kode(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    return (e as CairnError).kode;
  }
  return "TIDAK_GAGAL";
}

function siap() {
  const jam = jamPalsu();
  return { l: Ledger.buka(":memory:", { now: jam.now }), jam };
}

describe("kunci per repo", () => {
  test("acquire mengembalikan token; acquire kedua ditolak sampai dilepas", () => {
    const { l } = siap();
    const k = l.locks.acquire(SYSTEM, { repo: REPO, holder: "antrean-1" });
    expect(k.token).toMatch(/[0-9a-f-]{36}/);
    expect(kode(() => l.locks.acquire(SYSTEM, { repo: REPO, holder: "antrean-2" }))).toBe(
      "KONFLIK",
    );
    expect(l.locks.release(SYSTEM, { repo: REPO, token: k.token })).toEqual({
      repo: REPO,
      dilepas: true,
    });
    expect(l.locks.acquire(SYSTEM, { repo: REPO, holder: "antrean-2" }).holder).toBe("antrean-2");
  });

  test("repo berbeda tidak saling mengunci", () => {
    const { l } = siap();
    l.locks.acquire(SYSTEM, { repo: REPO, holder: "a" });
    expect(l.locks.acquire(SYSTEM, { repo: "adamramadhn/kerangka-web", holder: "b" }).holder).toBe(
      "b",
    );
  });

  test("hanya peran system yang boleh memegang kunci (403)", () => {
    const { l } = siap();
    expect(kode(() => l.locks.acquire(AGENT, { repo: REPO, holder: "x" }))).toBe("TERLARANG");
    expect(kode(() => l.locks.acquire(OWNER, { repo: REPO, holder: "x" }))).toBe("TERLARANG");
  });

  test("release dengan token salah ditolak", () => {
    const { l } = siap();
    l.locks.acquire(SYSTEM, { repo: REPO, holder: "a" });
    expect(kode(() => l.locks.release(SYSTEM, { repo: REPO, token: "palsu" }))).toBe("KONFLIK");
  });

  test("heartbeat memperpanjang lease", () => {
    const { l, jam } = siap();
    const k = l.locks.acquire(SYSTEM, { repo: REPO, holder: "a", ttl_detik: 60 });
    jam.maju(50_000);
    l.locks.heartbeat(SYSTEM, { repo: REPO, token: k.token, ttl_detik: 60 });
    jam.maju(50_000);
    expect(kode(() => l.locks.acquire(SYSTEM, { repo: REPO, holder: "b" }))).toBe("KONFLIK");
  });

  test("lease lewat: kunci boleh direbut, token lama tidak berlaku lagi", () => {
    const { l, jam } = siap();
    const lama = l.locks.acquire(SYSTEM, { repo: REPO, holder: "a", ttl_detik: 60 });
    jam.maju(61_000);
    expect(kode(() => l.locks.heartbeat(SYSTEM, { repo: REPO, token: lama.token }))).toBe(
      "KONFLIK",
    );
    const baru = l.locks.acquire(SYSTEM, { repo: REPO, holder: "b" });
    expect(baru.token).not.toBe(lama.token);
    expect(kode(() => l.locks.release(SYSTEM, { repo: REPO, token: lama.token }))).toBe("KONFLIK");
    expect(events(l, "kunci.direbut")).toHaveLength(1);
  });

  test("daftar kunci tidak membocorkan token", () => {
    const { l } = siap();
    l.locks.acquire(SYSTEM, { repo: REPO, holder: "a" });
    const [k] = l.locks.list();
    expect(k).not.toHaveProperty("token");
    expect(k?.holder).toBe("a");
  });
});

describe("dua push bersamaan ke repo yang sama diserialisasi", () => {
  test("dua proses terpisah: bagian kritis tidak tumpang tindih dan tidak ada update hilang", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cairn-kunci-"));
    const dbPath = join(dir, "ledger.db");
    Ledger.buka(dbPath).tutup();
    const log = join(dir, "log.txt");
    const penghitung = join(dir, "n.txt");
    writeFileSync(log, "");
    writeFileSync(penghitung, "0");
    const tsx = join(import.meta.dirname, "../node_modules/.bin/tsx");
    const pekerja = join(import.meta.dirname, "fixtures/pekerja-kunci.ts");
    await Promise.all(
      ["A", "B"].map((nama) => jalankan(tsx, [pekerja, dbPath, REPO, nama, "3", log, penghitung])),
    );

    expect(readFileSync(penghitung, "utf8")).toBe("6");
    const baris = readFileSync(log, "utf8").trim().split("\n");
    expect(baris).toHaveLength(12);
    // Setiap "mulai" harus langsung diikuti "selesai" milik pekerja yang sama.
    for (let i = 0; i < baris.length; i += 2) {
      const [namaMulai, aksiMulai] = (baris[i] as string).split(" ");
      const [namaSelesai, aksiSelesai] = (baris[i + 1] as string).split(" ");
      expect([aksiMulai, aksiSelesai]).toEqual(["mulai", "selesai"]);
      expect(namaSelesai).toBe(namaMulai);
    }
    expect(new Set(baris.map((b) => b.split(" ")[0]))).toEqual(new Set(["A", "B"]));
  });
});
