import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { akhiriPohonSesi, type HasilSystemctl } from "../src/index.js";

const dibuat: string[] = [];
afterEach(() => {
  for (const d of dibuat.splice(0)) rmSync(d, { recursive: true, force: true });
});

function spool(sesi: string, o: { tanpaAkar?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "seneschal-pohon-"));
  dibuat.push(dir);
  mkdirSync(join(dir, "sesi", sesi, "masuk"), { recursive: true });
  // Pohon yang sudah pernah dikunci pra punya `akar/<slot>/<id>` (semua slot disiapkan agar tes tak peduli slot).
  if (!o.tanpaAkar)
    for (const slot of ["p1", "p2", "rev", "plan"])
      mkdirSync(join(dir, "akar", slot, sesi), { recursive: true });
  return dir;
}

interface OpsiSystemd {
  unitAktif?: string | null;
  /** Kode `start`; 0 = pasca menghapus pohon (kecuali `pohonTetap`). */
  kodeStart?: number | null;
  pohonTetap?: boolean;
  tundaStart?: Promise<void>;
  /** Pohon baru hilang setelah `is-active` dikueri sebanyak ini (pasca lambat). */
  hapusSetelahPoll?: number;
  /** `start` melapor gagal tetapi pasca sudah menghapus pohon. */
  hapusLaluGagal?: boolean;
}

/** systemctl palsu: `start` meniru pasca (menghapus pohon) dan mencatat isi `masuk/` saat itu. */
function systemd(sp: string, sesi: string, o: OpsiSystemd = {}) {
  const argv: string[][] = [];
  const masukSaatStart: string[][] = [];
  let polls = 0;
  const f = async (a: readonly string[]): Promise<HasilSystemctl> => {
    argv.push([...a]);
    if (a[0] === "list-units") {
      if (o.unitAktif === null) return { kode: 1, stdout: "" };
      return { kode: 0, stdout: o.unitAktif ?? "" };
    }
    if (a.includes("start")) {
      if (o.tundaStart) await o.tundaStart;
      masukSaatStart.push(readdirSync(join(sp, "sesi", sesi, "masuk")));
      if (o.kodeStart !== undefined && o.kodeStart !== 0) return { kode: o.kodeStart, stdout: "" };
      if (o.hapusLaluGagal) {
        rmSync(join(sp, "sesi", sesi), { recursive: true, force: true });
        return { kode: 1, stdout: "" };
      }
      if (!o.pohonTetap && o.hapusSetelahPoll === undefined)
        rmSync(join(sp, "sesi", sesi), { recursive: true, force: true });
      return { kode: 0, stdout: "" };
    }
    if (a[0] === "is-active") {
      polls++;
      if (o.hapusSetelahPoll !== undefined) {
        if (polls <= o.hapusSetelahPoll) return { kode: 0, stdout: "deactivating\n" };
        rmSync(join(sp, "sesi", sesi), { recursive: true, force: true });
      }
      return { kode: 3, stdout: "inactive\n" };
    }
    return { kode: 0, stdout: "" };
  };
  return { f, argv, masukSaatStart, polls: () => polls };
}

const jenisPerintah = (argv: string[][]) =>
  argv.map((a) => a.find((x) => x !== "--no-ask-password"));

describe("akhiriPohonSesi: masuk/akhir + start sekali lagi (jalur yang sama dengan probe)", () => {
  it("slot kosong → akhir ditulis SEBELUM start, unit seneschal-sesi-<slot>@<id>, pohon hilang → diakhiri", async () => {
    const sesi = randomUUID();
    const sp = spool(sesi);
    const s = systemd(sp, sesi);
    const h = await akhiriPohonSesi({ slot: "p1", sesi, spool: sp, systemctl: s.f, pollMs: 1 });
    expect(h).toBe("diakhiri");
    expect(s.masukSaatStart).toEqual([["akhir"]]);
    const start = s.argv.find((a) => a.includes("start"));
    expect(start).toEqual([
      "--no-ask-password",
      "start",
      "--",
      `seneschal-sesi-p1@${sesi}.service`,
    ]);
  });

  it("pohon tak ada → tidak_ada, tanpa systemctl", async () => {
    const sesi = randomUUID();
    const sp = spool(sesi);
    rmSync(join(sp, "sesi", sesi), { recursive: true });
    const s = systemd(sp, sesi);
    expect(await akhiriPohonSesi({ slot: "p1", sesi, spool: sp, systemctl: s.f })).toBe(
      "tidak_ada",
    );
    expect(s.argv).toEqual([]);
  });

  it("slot dipegang sesi lain (unit aktif) → slot_sibuk: tak ada akhir, tak ada start", async () => {
    const sesi = randomUUID();
    const lain = randomUUID();
    const sp = spool(sesi);
    const s = systemd(sp, sesi, {
      unitAktif: `seneschal-sesi-p1@${lain}.service loaded active running x\n`,
    });
    expect(await akhiriPohonSesi({ slot: "p1", sesi, spool: sp, systemctl: s.f })).toBe(
      "slot_sibuk",
    );
    expect(jenisPerintah(s.argv)).toEqual(["list-units"]);
    expect(readdirSync(join(sp, "sesi", sesi, "masuk"))).toEqual([]);
  });

  it("daftar unit tak terbaca → gagal-tertutup: tanpa akhir/start", async () => {
    const sesi = randomUUID();
    const sp = spool(sesi);
    const s = systemd(sp, sesi, { unitAktif: null });
    expect(await akhiriPohonSesi({ slot: "p2", sesi, spool: sp, systemctl: s.f })).toBe("gagal");
    expect(jenisPerintah(s.argv)).toEqual(["list-units"]);
    expect(existsSync(join(sp, "sesi", sesi))).toBe(true);
  });

  it("start gagal (kode 1) → gagal tanpa melempar, pohon tertinggal", async () => {
    const sesi = randomUUID();
    const sp = spool(sesi);
    const s = systemd(sp, sesi, { kodeStart: 1 });
    expect(await akhiriPohonSesi({ slot: "p1", sesi, spool: sp, systemctl: s.f, pollMs: 1 })).toBe(
      "gagal",
    );
    expect(existsSync(join(sp, "sesi", sesi))).toBe(true);
  });

  it("klien start dibunuh (kode null) → unit di-stop agar tak hidup tanpa pengawas, hasil gagal", async () => {
    const sesi = randomUUID();
    const sp = spool(sesi);
    const s = systemd(sp, sesi, { kodeStart: null });
    expect(await akhiriPohonSesi({ slot: "p1", sesi, spool: sp, systemctl: s.f, pollMs: 1 })).toBe(
      "gagal",
    );
    expect(jenisPerintah(s.argv)).toContain("stop");
  });

  it("start sukses tetapi pohon belum hilang → gagal (tak dilaporkan diakhiri)", async () => {
    const sesi = randomUUID();
    const sp = spool(sesi);
    const s = systemd(sp, sesi, { pohonTetap: true });
    expect(await akhiriPohonSesi({ slot: "p1", sesi, spool: sp, systemctl: s.f, pollMs: 1 })).toBe(
      "gagal",
    );
  });

  it("mutex slot: akhir kedua di slot yang sama selagi yang pertama berjalan → slot_sibuk; slot lain bebas", async () => {
    const sesi = randomUUID();
    const sesi2 = randomUUID();
    const sp = spool(sesi);
    mkdirSync(join(sp, "sesi", sesi2, "masuk"), { recursive: true });
    let lepas: () => void = () => {};
    const tunda = new Promise<void>((r) => {
      lepas = r;
    });
    const s = systemd(sp, sesi, { tundaStart: tunda });
    const pertama = akhiriPohonSesi({ slot: "p1", sesi, spool: sp, systemctl: s.f, pollMs: 1 });
    // Beri kesempatan pertama mengambil mutex dan menunggu `start`.
    await new Promise((r) => setTimeout(r, 20));
    const kedua = await akhiriPohonSesi({
      slot: "p1",
      sesi: sesi2,
      spool: sp,
      systemctl: s.f,
      pollMs: 1,
    });
    expect(kedua).toBe("slot_sibuk");
    lepas();
    expect(await pertama).toBe("diakhiri");
    // Mutex dilepas sesudahnya.
    const s2 = systemd(sp, sesi2);
    expect(
      await akhiriPohonSesi({ slot: "p1", sesi: sesi2, spool: sp, systemctl: s2.f, pollMs: 1 }),
    ).toBe("diakhiri");
  });

  it("anomali di daftar unit (nama tak terurai) → slot_sibuk tanpa akhir/start", async () => {
    const sesi = randomUUID();
    const sp = spool(sesi);
    const s = systemd(sp, sesi, {
      unitAktif: `seneschal-sesi-zz${"@"}bukan-uuid.service loaded active\n`,
    });
    expect(await akhiriPohonSesi({ slot: "p1", sesi, spool: sp, systemctl: s.f })).toBe(
      "slot_sibuk",
    );
    expect(jenisPerintah(s.argv)).toEqual(["list-units"]);
    expect(readdirSync(join(sp, "sesi", sesi, "masuk"))).toEqual([]);
  });

  it("menunggu unit: pohon baru hilang sesudah beberapa kali is-active (deactivating) → diakhiri sesudah polling", async () => {
    const sesi = randomUUID();
    const sp = spool(sesi);
    const s = systemd(sp, sesi, { hapusSetelahPoll: 3 });
    const h = await akhiriPohonSesi({ slot: "p1", sesi, spool: sp, systemctl: s.f, pollMs: 1 });
    expect(h).toBe("diakhiri");
    expect(s.polls()).toBeGreaterThanOrEqual(4);
  });

  it("start melapor gagal tetapi pohon sudah hilang (pasca) → diakhiri, bukan gagal", async () => {
    const sesi = randomUUID();
    const sp = spool(sesi);
    const s = systemd(sp, sesi, { hapusLaluGagal: true });
    expect(await akhiriPohonSesi({ slot: "p1", sesi, spool: sp, systemctl: s.f, pollMs: 1 })).toBe(
      "diakhiri",
    );
  });

  it("tanpa akar/<slot>/<id> (tak pernah dikunci pra) → dihapus langsung di bawah mutex slot, tanpa systemctl", async () => {
    const sesi = randomUUID();
    const sp = spool(sesi, { tanpaAkar: true });
    const s = systemd(sp, sesi);
    expect(await akhiriPohonSesi({ slot: "p1", sesi, spool: sp, systemctl: s.f })).toBe("diakhiri");
    expect(s.argv).toEqual([]);
    expect(existsSync(join(sp, "sesi", sesi))).toBe(false);
  });

  it("tanpa akar tetapi slot sedang dipegang giliran lain di proses ini → slot_sibuk, pohon tetap", async () => {
    const sesi = randomUUID();
    const sesi2 = randomUUID();
    const sp = spool(sesi);
    mkdirSync(join(sp, "sesi", sesi2, "masuk"), { recursive: true });
    let lepas: () => void = () => {};
    const tunda = new Promise<void>((r) => {
      lepas = r;
    });
    const s = systemd(sp, sesi, { tundaStart: tunda });
    const pertama = akhiriPohonSesi({ slot: "p1", sesi, spool: sp, systemctl: s.f, pollMs: 1 });
    await new Promise((r) => setTimeout(r, 20));
    expect(await akhiriPohonSesi({ slot: "p1", sesi: sesi2, spool: sp, systemctl: s.f })).toBe(
      "slot_sibuk",
    );
    expect(existsSync(join(sp, "sesi", sesi2))).toBe(true);
    lepas();
    await pertama;
  });

  it("deps.json dan bundle milik daemon di masuk/ dibuang sebelum akhir ditulis (pra tak bekerja berat)", async () => {
    const sesi = randomUUID();
    const sp = spool(sesi);
    const masuk = join(sp, "sesi", sesi, "masuk");
    for (const n of ["deps.json", "basis.bundle", "review.bundle", "prompt.txt"])
      writeFileSync(join(masuk, n), "x");
    const s = systemd(sp, sesi);
    expect(await akhiriPohonSesi({ slot: "p1", sesi, spool: sp, systemctl: s.f, pollMs: 1 })).toBe(
      "diakhiri",
    );
    expect(s.masukSaatStart[0]?.sort()).toEqual(["akhir", "prompt.txt"]);
  });

  it("akar ada hanya di slot LAIN → bukan 'tak pernah dikunci': lewat akhir + start (bukan hapus langsung)", async () => {
    const sesi = randomUUID();
    const sp = spool(sesi, { tanpaAkar: true });
    mkdirSync(join(sp, "akar", "rev", sesi), { recursive: true });
    const s = systemd(sp, sesi);
    expect(await akhiriPohonSesi({ slot: "p1", sesi, spool: sp, systemctl: s.f, pollMs: 1 })).toBe(
      "diakhiri",
    );
    expect(jenisPerintah(s.argv)).toContain("start");
  });

  it("masukan tak sah (slot/uuid) → gagal tanpa melempar", async () => {
    const sp = spool(randomUUID());
    // biome-ignore lint/suspicious/noExplicitAny: masukan sengaja salah
    expect(await akhiriPohonSesi({ slot: "x" as any, sesi: randomUUID(), spool: sp })).toBe(
      "gagal",
    );
    expect(await akhiriPohonSesi({ slot: "p1", sesi: "../etc", spool: sp })).toBe("gagal");
  });
});
