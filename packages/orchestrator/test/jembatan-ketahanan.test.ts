import { readFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { GalatJembatan, type PemeriksaPeer, RegistriKapabilitas } from "../src/index.js";
import {
  bersihkanSemua,
  CGROUP_P1,
  Klien,
  PeerPalsu,
  siap,
  tungguHingga,
  UID,
} from "./jembatan-helpers.js";

let s: Awaited<ReturnType<typeof siap>> | undefined;
const mulai = async (...a: Parameters<typeof siap>) => {
  s = await siap(...a);
  return s;
};
afterEach(async () => {
  await bersihkanSemua();
  s = undefined;
});

const CG_P2 = "0::/seneschal.slice/seneschal-kotak-p2@s9.service";
const info = (cgroup = CGROUP_P1, uid = UID) => ({ uid, pid: 1, cgroup });
const PING = (id: unknown) => `${JSON.stringify({ jsonrpc: "2.0", id, method: "ping" })}\n`;

/** Kapabilitas kedua (slot p2, sesi s9, uid lain) untuk menguji isolasi antar-peer. */
function kapKedua(t: NonNullable<typeof s>) {
  const b = t.registri.terbitkan({
    dirSpool: t.dirSpool,
    slot: "p2",
    sesi: "s9",
    uid: UID + 1,
    task: "T-8",
    project: "PRJ-1",
    ttlMs: 60_000,
  });
  return readFileSync(b.path, "utf8").trim();
}

describe("DoS pra-jabat-tangan", () => {
  it("koneksi diam dari satu peer dibatasi per kapabilitas dan tak memblok peer sesi lain", async () => {
    const t = await mulai({ batas: { maksKoneksiPerKap: 4, jabatMs: 60_000 } });
    const tokenB = kapKedua(t);
    const diam = [];
    for (let i = 0; i < 20; i++) diam.push(await Klien.hubung(t.socketPath));
    // Hanya 4 yang ditahan; sisanya ditolak segera tanpa mengirim apa pun.
    const jawaban = await Promise.all(diam.slice(4).map((k) => k.baca()));
    expect(jawaban.every((j) => j?.galat === "LAJU_TERLAMPAUI")).toBe(true);
    // Peer sesi lain tetap bisa jabat tangan walau peer A memenuhi jatahnya.
    (t.peer as PeerPalsu).antri.push(info(CG_P2, UID + 1));
    expect((await t.hubung(tokenB)).jawab).toEqual({ ok: true });
    // Peer A sendiri masih punya 4 koneksi, tapi yang ke-5 untuk jabat tangan ditolak.
    expect((await t.hubung()).jawab).toEqual({ galat: "LAJU_TERLAMPAUI" });
    for (const k of diam) k.tutup();
  });

  it("peer yang bukan pemilik kapabilitas mana pun ditolak seketika, sebelum mengirim apa pun", async () => {
    const t = await mulai({
      peer: new PeerPalsu(info(CGROUP_P1, UID + 77)),
      batas: { jabatMs: 60_000 },
    });
    for (let i = 0; i < 40; i++) {
      const k = await Klien.hubung(t.socketPath);
      expect(await k.baca()).toEqual({ galat: "PEER_DITOLAK" });
      k.tutup();
    }
    expect(t.panggilan).toEqual([]);
  });

  it("koneksi tanpa jabat tangan diputus setelah batas waktu", async () => {
    const t = await mulai({ batas: { jabatMs: 150 } });
    const k = await Klien.hubung(t.socketPath);
    expect(await k.baca()).toBeNull();
  });

  it("batas jabat tangan mutlak: mengirim lambat per byte tak memperpanjangnya", async () => {
    const t = await mulai({ batas: { jabatMs: 200, idleMs: 60_000 } });
    const k = await Klien.hubung(t.socketPath);
    const pengirim = setInterval(() => k.s.write("{"), 40);
    const awal = Date.now();
    expect(await k.baca()).toBeNull();
    clearInterval(pengirim);
    expect(Date.now() - awal).toBeLessThan(1500);
  });

  it("jabat tangan sukses menghentikan batas jabat tangan (hanya idle yang berlaku)", async () => {
    const t = await mulai({ batas: { jabatMs: 100, idleMs: 60_000 } });
    const { k, jawab } = await t.hubung();
    expect(jawab).toEqual({ ok: true });
    await new Promise((r) => setTimeout(r, 300));
    expect(k.tertutup).toBe(false);
    expect((await k.rpc("ping")).result).toEqual({});
  });

  it("klien half-open setelah end() dihancurkan oleh timer tutup", async () => {
    const t = await mulai({
      peer: new PeerPalsu(info(CGROUP_P1, UID + 77)),
      batas: { tutupMs: 100, jabatMs: 60_000 },
    });
    const klien = connect({ path: t.socketPath, allowHalfOpen: true }); // tak pernah menutup sisinya
    klien.on("error", () => {});
    klien.resume();
    await tungguHingga(() => t.server.statistik().koneksi === 1);
    expect(await tungguHingga(() => t.server.statistik().koneksi === 0)).toBe(true);
    klien.destroy();
  });

  it("perKap tidak tumbuh: bersih setelah koneksi ditutup/dicabut", async () => {
    const t = await mulai();
    const tokenB = kapKedua(t);
    const a = [(await t.hubung()).k, (await t.hubung()).k];
    (t.peer as PeerPalsu).antri.push(info(CG_P2, UID + 1));
    a.push((await t.hubung(tokenB)).k);
    expect(t.server.statistik().kapDipantau).toBe(2);
    t.registri.cabut(t.kap.id);
    t.registri.cabut("seneschal-kotak-p2@s9.service");
    for (const k of a) k.tutup();
    expect(await tungguHingga(() => t.server.statistik().kapDipantau === 0)).toBe(true);
    expect(t.server.statistik().koneksi).toBe(0);
  });
});

describe("banjir koneksi (regresi review ke-2)", () => {
  it("peer lain yang membanjiri tanpa menutup sisinya tak menghabiskan slot; peer sah tetap bisa jabat tangan", async () => {
    const peerB = new PeerPalsu(info(CGROUP_P1, UID + 77)); // bukan pemilik kapabilitas mana pun
    const t = await mulai({ peer: peerB, batas: { tutupMs: 60_000, jabatMs: 60_000 } });
    const tahan: Socket[] = [];
    let percobaanA = 0;
    let sukses = 0;
    const akhir = Date.now() + 1500;
    const darurat = Date.now() + 15_000;
    for (let i = 1; (Date.now() < akhir || tahan.length < 300) && Date.now() < darurat; i++) {
      if (i % 20 === 0) {
        // Tunggu semua koneksi sebelumnya selesai diperiksa agar antrean identitas tak salah alamat.
        await tungguHingga(() => peerB.dipanggil === i - 1);
        peerB.antri.push(info());
        percobaanA++;
        const { k, jawab } = await t.hubung();
        if (jawab?.ok === true) sukses++;
        k.tutup();
      } else {
        const so = connect({ path: t.socketPath, allowHalfOpen: true }); // tak pernah menutup sisinya
        so.on("error", () => {});
        so.resume();
        tahan.push(so);
        await new Promise<void>((r) => so.once("connect", () => r()));
      }
      await new Promise((r) => setTimeout(r, 2));
    }
    for (const so of tahan) so.destroy();
    expect(percobaanA).toBeGreaterThan(10);
    expect(tahan.length).toBeGreaterThanOrEqual(300); // lebih banyak dari batas global bawaan 256
    expect(sukses).toBe(percobaanA);
  }, 30_000);
});

describe("batas ukuran hasil tool", () => {
  it("hasil baca raksasa dipotong; balasan tak melewati batas tulis dan koneksi tetap hidup", async () => {
    const t = await mulai({ ledgerBesar: true });
    const { k } = await t.hubung();
    const apr = (await k.tool("cairn_get_approvals")).data;
    expect(apr.terpotong).toBe(true);
    expect(apr.total).toBe(5000);
    expect(apr.item.length).toBeGreaterThan(0);
    expect(apr.item.length).toBeLessThan(5000);
    const tugas = (await k.tool("cairn_get_task")).data;
    expect(tugas.terpotong).toBe(true);
    expect(tugas.teks.length).toBeLessThanOrEqual(32 * 1024);
    const digest = (await k.tool("cairn_get_digest")).data;
    expect(digest.terpotong).toBe(true);
    expect(k.maksBaris).toBeLessThan((1024 * 1024) / 2);
    expect(t.log.some((l) => l.kejadian === "tulis_terlalu_besar")).toBe(false);
    expect((await k.rpc("ping", undefined, 9)).result).toEqual({});
  });

  it("hasil kecil tak diubah", async () => {
    const t = await mulai();
    const { k } = await t.hubung();
    expect((await k.tool("cairn_get_approvals")).data).toEqual([{ id: "APR-1", task: "T-7" }]);
  });
});

describe("backpressure dan laju per pesan", () => {
  const LAJU_LONGGAR = { pesanBurst: 10_000, pesanPerMenit: 600_000, burst: 1000, perMenit: 6000 };

  it("klien yang tak membaca: buffer tulis tak melewati batas, koneksi akhirnya diputus", async () => {
    const t = await mulai({
      batas: { maksTulisByte: 256 * 1024, idleMs: 400 },
      laju: LAJU_LONGGAR,
    });
    const idPanjang = "a".repeat(128);
    const mentah = connect(t.socketPath);
    mentah.on("error", () => {});
    mentah.pause(); // tak pernah membaca
    mentah.write(`${JSON.stringify({ kap: t.token })}\n`);
    let banjir = "";
    for (let i = 0; i < 3000; i++)
      banjir += `${JSON.stringify({ jsonrpc: "2.0", id: `${idPanjang}${i}`.slice(0, 128), method: "tools/list" })}\n`;
    mentah.write(banjir);
    await tungguHingga(() => t.server.statistik().koneksi === 1);
    expect(await tungguHingga(() => t.server.statistik().koneksi === 0, 5000)).toBe(true);
    // Baca dijeda sampai `drain` (HWM soket), jadi buffer jauh di bawah ambang hancur-seketika;
    // koneksi gugur karena idle, bukan karena buffer melewati batas.
    expect(t.server.statistik().puncakTulisByte).toBeLessThan(128 * 1024);
    expect(t.log.some((l) => l.kejadian === "tulis_terlalu_besar")).toBe(false);
    mentah.destroy();
  });

  it("buffer tulis melewati maksTulisByte → koneksi dihancurkan seketika dan dicatat (bukan menunggu idle)", async () => {
    const t = await mulai({ batas: { maksTulisByte: 2048 }, laju: LAJU_LONGGAR });
    const mentah = connect(t.socketPath);
    mentah.on("error", () => {});
    mentah.pause();
    mentah.write(`${JSON.stringify({ kap: t.token })}\n`);
    mentah.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }).concat("\n").repeat(3000)}`,
    );
    expect(
      await tungguHingga(() => t.log.some((l) => l.kejadian === "tulis_terlalu_besar"), 5000),
    ).toBe(true);
    expect(await tungguHingga(() => t.server.statistik().koneksi === 0)).toBe(true);
    mentah.destroy();
  });

  it("banjir ping/baris rusak kena laju per pesan, juga yang bukan tools/call", async () => {
    const t = await mulai({ laju: { pesanBurst: 5, pesanPerMenit: 1 }, ttlMs: 3_600_000 });
    const { k } = await t.hubung();
    for (let i = 0; i < 5; i++) expect((await k.rpc("ping", undefined, i)).result).toEqual({});
    // Galat laju memantulkan `id` asli; notifikasi (tanpa id) tak dibalas; baris rusak/besar id null.
    const ping = await k.rpc("ping", undefined, 99);
    expect(ping.error).toEqual({ code: -32000, message: "LAJU_TERLAMPAUI" });
    expect(ping.id).toBe(99);
    k.kirim(PING("abc"));
    expect((await k.baca()).id).toBe("abc");
    k.kirim(PING("x".repeat(129)));
    expect((await k.baca()).id).toBeNull();
    // Id dipantulkan sampai 2 KiB; di atasnya baris tak di-parse (id null).
    k.kirim(
      `${JSON.stringify({ jsonrpc: "2.0", id: 5, method: "ping", params: "z".repeat(1500) })}\n`,
    );
    expect((await k.baca()).id).toBe(5);
    k.kirim(
      `${JSON.stringify({ jsonrpc: "2.0", id: 6, method: "ping", params: "z".repeat(3000) })}\n`,
    );
    expect((await k.baca()).id).toBeNull();
    k.kirim("bukan json\n");
    const rusak = await k.baca();
    expect(rusak.error.message).toBe("LAJU_TERLAMPAUI");
    expect(rusak.id).toBeNull();
    k.kirim({ jsonrpc: "2.0", method: "notifications/initialized" });
    k.kirim(PING("setelah-notifikasi"));
    expect((await k.baca()).id).toBe("setelah-notifikasi"); // tak ada balasan untuk notifikasi
    t.jam.t += 60_000;
    expect((await k.rpc("ping", undefined, 100)).result).toEqual({});
  });

  it("id: string ≤128 dan angka dipantulkan; id lebih panjang / bertipe lain ditolak", async () => {
    const t = await mulai();
    const { k } = await t.hubung();
    const id128 = "x".repeat(128);
    k.kirim(PING(id128));
    expect((await k.baca()).id).toBe(id128);
    k.kirim(PING(7));
    expect((await k.baca()).id).toBe(7);
    for (const salah of ["x".repeat(129), "x".repeat(60_000), true, { a: 1 }, [1], null]) {
      k.kirim(PING(salah));
      const r = await k.baca();
      expect(r.error.message).toBe("PROTOKOL_TIDAK_VALID");
      expect(r.id).toBeNull();
    }
  });
});

describe("pemeriksa peer yang rusak", () => {
  const kasus: [string, PemeriksaPeer][] = [
    [
      "melempar sinkron",
      {
        periksa: () => {
          throw new Error("rusak");
        },
      },
    ],
    ["menolak Promise", { periksa: () => Promise.reject(new Error("rusak")) }],
    ["bukan Promise (null)", { periksa: (() => null) as unknown as PemeriksaPeer["periksa"] }],
    ["bukan objek", { periksa: (() => "root") as unknown as PemeriksaPeer["periksa"] }],
    ["uid string", { periksa: async () => ({ uid: "2001", pid: 1, cgroup: CGROUP_P1 }) as never }],
    ["uid negatif", { periksa: async () => info(CGROUP_P1, -1) }],
    ["uid pecahan", { periksa: async () => info(CGROUP_P1, 1.5) }],
    ["cgroup bukan string", { periksa: async () => ({ uid: UID, pid: 1, cgroup: 5 }) as never }],
    ["cgroup raksasa", { periksa: async () => info(`0::/${"a".repeat(5000)}`) }],
  ];
  it.each(kasus)(
    "%s → PEER_DITOLAK, tanpa unhandled rejection, soket tidak menggantung",
    async (_n, peer) => {
      const t = await mulai({ peer, batas: { tutupMs: 100 } });
      const k = await Klien.hubung(t.socketPath);
      expect(await k.baca()).toEqual({ galat: "PEER_DITOLAK" });
      k.tutup();
      expect(await tungguHingga(() => t.server.statistik().koneksi === 0)).toBe(true);
    },
  );

  it("periksa non-Promise yang mengembalikan info sah tetap diterima", async () => {
    const peer = { periksa: () => info() } as unknown as PemeriksaPeer;
    const t = await mulai({ peer });
    expect((await t.hubung()).jawab).toEqual({ ok: true });
  });

  it("periksa yang menggantung → koneksi diputus oleh batas jabat tangan", async () => {
    const peer: PemeriksaPeer = { periksa: () => new Promise(() => {}) };
    const t = await mulai({ peer, batas: { jabatMs: 150 } });
    const k = await Klien.hubung(t.socketPath);
    expect(await k.baca()).toBeNull();
    expect(await tungguHingga(() => t.server.statistik().koneksi === 0)).toBe(true);
  });
});

describe("pencocokan cgroup persis", () => {
  it("awalan slice bisa dikonfigurasi", async () => {
    const t = await mulai({ awalanCgroup: "/custom.slice" });
    (t.peer as PeerPalsu).info = info("0::/custom.slice/seneschal-kotak-p1@s1.service");
    expect((await t.hubung()).jawab).toEqual({ ok: true });
    (t.peer as PeerPalsu).info = info(CGROUP_P1); // slice bawaan kini salah
    expect((await t.hubung()).jawab).toEqual({ galat: "PEER_DITOLAK" });
  });

  it("awalan tak valid ditolak", () => {
    for (const salah of ["seneschal.slice", "/a/", "//a", "/a b", "/a/../b"])
      expect(() => new RegistriKapabilitas(Date.now, salah)).toThrow(GalatJembatan);
    expect(() => new RegistriKapabilitas(Date.now, "")).not.toThrow();
  });
});
