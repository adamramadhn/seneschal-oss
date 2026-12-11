import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  GalatJembatan,
  jalurCgroup,
  PemeriksaTolakSemua,
  RegistriKapabilitas,
  ServerJembatan,
  TokenBucket,
} from "../src/index.js";
import {
  bersihkanSemua,
  CGROUP_P1,
  dirSementara,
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

const PENDING = { judul: "tunda X", alasan: "belum ada API", blocking_for: "none" };

describe("kapabilitas", () => {
  it("token 256 bit hex, berkas 0600, tak bisa diterbitkan dua kali, dicabut bersama berkasnya", async () => {
    const t = await mulai();
    expect(t.token).toMatch(/^[0-9a-f]{64}$/);
    expect(lstatSync(t.kap.path).mode & 0o777).toBe(0o600);
    expect(t.kap.id).toBe("seneschal-kotak-p1@s1.service");
    const ulang = () =>
      t.registri.terbitkan({
        dirSpool: t.dirSpool,
        slot: "p1",
        sesi: "s1",
        uid: UID,
        task: "T-7",
        project: "PRJ-1",
        ttlMs: 1000,
      });
    expect(ulang).toThrow(GalatJembatan);
    t.registri.cabut(t.kap.id);
    expect(existsSync(t.kap.path)).toBe(false);
    expect(t.registri.cari(t.token)).toBeUndefined();
  });

  it("menolak argumen tak valid, direktori symlink, dan berkas symlink (O_NOFOLLOW)", () => {
    const r = new RegistriKapabilitas();
    const akar = dirSementara();
    const dir = join(akar, "masuk");
    mkdirSync(dir);
    const dasar = {
      dirSpool: dir,
      slot: "p1",
      sesi: "a",
      uid: UID,
      task: "T-1",
      project: "PRJ-1",
      ttlMs: 1000,
    };
    for (const salah of [
      { uid: 0 },
      { uid: 1.5 },
      { task: "T-0" },
      { task: "../x" },
      { project: "P" },
      { slot: "P1/x" },
      { sesi: "a/b" },
      { ttlMs: 0 },
      { laju: { burst: 0 } },
      { laju: { maksPending: -1 } },
    ]) {
      expect(() => r.terbitkan({ ...dasar, ...salah })).toThrow(GalatJembatan);
    }
    const tautan = join(akar, "tautan");
    symlinkSync(dir, tautan);
    expect(() => r.terbitkan({ ...dasar, dirSpool: tautan })).toThrow(GalatJembatan);
    symlinkSync(join(akar, "target"), join(dir, "jembatan.b.kap"));
    expect(() => r.terbitkan({ ...dasar, sesi: "b" })).toThrow(GalatJembatan);
    expect(existsSync(join(akar, "target"))).toBe(false);
    expect(() => r.terbitkan(dasar)).not.toThrow();
  });
});

describe("jabat tangan, peer, kapabilitas", () => {
  it("kapabilitas benar + peer cocok → ok", async () => {
    const t = await mulai();
    expect((await t.hubung()).jawab).toEqual({ ok: true });
  });

  it.each([
    ["salah", "0".repeat(64)],
    ["kosong", ""],
    ["bukan hex", "zz"],
    ["terlalu panjang", "a".repeat(5000)],
  ])("kapabilitas %s → KAP_TIDAK_SAH", async (_n, token) => {
    const t = await mulai();
    const { k, jawab } = await t.hubung(token);
    expect(jawab).toEqual({ galat: "KAP_TIDAK_SAH" });
    expect(await k.baca()).toBeNull();
  });

  it("jabat tangan bukan JSON / tanpa field kap → KAP_TIDAK_SAH", async () => {
    const t = await mulai();
    for (const baris of ["bukan json\n", `${JSON.stringify({ lain: 1 })}\n`, "[1]\n", "null\n"]) {
      const k = await Klien.hubung(t.socketPath);
      k.kirim(baris);
      expect(await k.baca()).toEqual({ galat: "KAP_TIDAK_SAH" });
    }
  });

  it("kapabilitas kedaluwarsa ditolak dan dicabut; yang sedang terbuka ikut gugur", async () => {
    const t = await mulai({ ttlMs: 5000 });
    const { k } = await t.hubung();
    expect((await k.tool("cairn_get_task")).isError).toBe(false);
    t.jam.t += 5000;
    expect((await k.rpc("tools/list", undefined, 2)).error.message).toBe("KAP_TIDAK_SAH");
    // Sudah dicabut: peer tak lagi memiliki kapabilitas terdaftar apa pun.
    expect((await t.hubung()).jawab).toEqual({ galat: "PEER_DITOLAK" });
    expect(existsSync(t.kap.path)).toBe(false);
  });

  it("kedaluwarsa terdeteksi langsung di jabat tangan baru (tanpa pemicu lain) → KAP_TIDAK_SAH", async () => {
    const t = await mulai({ ttlMs: 5000 });
    t.jam.t += 5000;
    const { k, jawab } = await t.hubung();
    expect(jawab).toEqual({ galat: "KAP_TIDAK_SAH" });
    expect(await k.baca()).toBeNull();
    expect(existsSync(t.kap.path)).toBe(false);
    // Satu milidetik sebelum batas masih sah.
    const u = await mulai({ ttlMs: 5000 });
    u.jam.t += 4999;
    expect((await u.hubung()).jawab).toEqual({ ok: true });
  });

  it("J2: cabutKapabilitas memutus AKTIF koneksi terbuka (yang sudah jabat tangan maupun belum)", async () => {
    const t = await mulai();
    const a = await t.hubung();
    const b = await t.hubung();
    expect([a.jawab, b.jawab]).toEqual([{ ok: true }, { ok: true }]);
    // Koneksi ketiga: peer terbukti, belum mengirim jabat tangan.
    const c = await Klien.hubung(t.socketPath);
    await tungguHingga(() => t.server.statistik().koneksi === 3);
    await tungguHingga(() => t.server.statistik().kapDipantau === 1);
    expect(t.server.cabutKapabilitas(t.kap.id)).toBe(3);
    // Tanpa pesan berikutnya dari klien: semua koneksi ditutup server.
    expect(await a.k.baca()).toBeNull();
    expect(await b.k.baca()).toBeNull();
    expect(await c.baca()).toBeNull();
    await tungguHingga(() => t.server.statistik().koneksi === 0);
    expect(t.server.statistik().kapDipantau).toBe(0);
    expect(existsSync(t.kap.path)).toBe(false);
    expect((await t.hubung()).jawab).toEqual({ galat: "PEER_DITOLAK" });
    expect(t.server.cabutKapabilitas(t.kap.id)).toBe(0); // idempoten
    expect(t.log).toContainEqual({ kejadian: "kap_dicabut", kap: t.kap.id, putus: 3 });
  });

  it("#78: kapabilitas kedaluwarsa memutus AKTIF koneksinya pada sapuan (tanpa pesan klien)", async () => {
    const t = await mulai({ ttlMs: 5000 });
    const { k } = await t.hubung();
    await tungguHingga(() => t.server.statistik().kapDipantau === 1);
    expect(t.server.sapuKedaluwarsa()).toBe(0); // masih berlaku
    t.jam.t += 5000;
    expect(t.server.sapuKedaluwarsa()).toBe(1);
    expect(await k.baca()).toBeNull();
    expect(existsSync(t.kap.path)).toBe(false);
  });

  it("#93 S2: sapuan menelusuri SELURUH registri: kapabilitas kedaluwarsa tanpa koneksi ikut dicabut", async () => {
    const t = await mulai({ ttlMs: 5000 });
    const lain = t.registri.terbitkan({
      dirSpool: t.dirSpool,
      slot: "p2",
      sesi: "s2",
      uid: UID,
      task: "T-8",
      project: "PRJ-1",
      ttlMs: 1000,
    });
    expect(t.server.sapuKedaluwarsa()).toBe(0);
    expect(existsSync(lain.path)).toBe(true);
    t.jam.t += 1000;
    expect(t.server.sapuKedaluwarsa()).toBe(0); // tak ada koneksi yang diputus…
    expect(existsSync(lain.path)).toBe(false); // …tapi berkas + memori kapabilitas dicabut
    expect(t.registri.berlakuId(lain.id)).toBe(false);
    expect(existsSync(t.kap.path)).toBe(true); // yang masih berlaku tak tersentuh
    expect(t.registri.sapu()).toEqual([]);
    t.jam.t += 4000;
    expect(t.registri.sapu()).toEqual([t.kap.id]);
  });

  it("catatan #93: koneksi terikat OBJEK kapabilitas: terbit ulang ber-id sama tak menghidupkan koneksi lama", async () => {
    const t = await mulai();
    const { k } = await t.hubung();
    await tungguHingga(() => t.server.statistik().kapDipantau === 1);
    // Dicabut langsung di registri (bukan lewat server), lalu diterbitkan ulang untuk unit yang sama.
    t.registri.cabut(t.kap.id);
    const baru = t.registri.terbitkan({
      dirSpool: t.dirSpool,
      slot: "p1",
      sesi: "s1",
      uid: UID,
      task: "T-7",
      project: "PRJ-1",
      ttlMs: 60_000,
    });
    expect(baru.id).toBe(t.kap.id);
    expect(t.server.sapuKedaluwarsa()).toBe(1); // koneksi milik kapabilitas lama diputus
    expect(await k.baca()).toBeNull();
    expect(t.registri.berlakuId(baru.id)).toBe(true); // kapabilitas baru tak ikut dicabut
    expect(existsSync(baru.path)).toBe(true);
  });

  it("catatan #93: sapuMs di luar 100 ms–60 dtk → KAP_TIDAK_VALID", () => {
    for (const sapuMs of [0, 99, 60_001, Number.NaN, 1.5])
      expect(
        () =>
          new ServerJembatan({
            socketPath: "/tidak/dipakai.sock",
            registri: new RegistriKapabilitas(),
            ledger: {} as never,
            batas: { sapuMs },
          }),
      ).toThrow(expect.objectContaining({ kode: "KAP_TIDAK_VALID" }));
  });

  it("dicabut saat sesi selesai: koneksi baru dan koneksi lama ditolak", async () => {
    const t = await mulai();
    const { k } = await t.hubung();
    t.registri.cabut(t.kap.id);
    expect((await k.rpc("ping")).error.message).toBe("KAP_TIDAK_SAH");
    expect((await t.hubung()).jawab).toEqual({ galat: "PEER_DITOLAK" });
  });

  it.each([
    ["uid salah", { uid: UID + 1, pid: 1, cgroup: CGROUP_P1 }],
    ["uid root", { uid: 0, pid: 1, cgroup: CGROUP_P1 }],
    [
      "unit lain (slot lain)",
      { uid: UID, pid: 1, cgroup: "0::/x.slice/seneschal-kotak-p2@s1.service" },
    ],
    [
      "unit lain (sesi lain)",
      { uid: UID, pid: 1, cgroup: "0::/x.slice/seneschal-kotak-p1@s2.service" },
    ],
    ["bukan unit sesi", { uid: UID, pid: 1, cgroup: "0::/user.slice/session-1.scope" }],
    ["cgroup v1/hibrida", { uid: UID, pid: 1, cgroup: `1:name=systemd:/a\n${CGROUP_P1}` }],
    ["cgroup kosong", { uid: UID, pid: 1, cgroup: "" }],
    ["tanpa info", null],
  ])("peer: %s → PEER_DITOLAK", async (_n, info) => {
    const t = await mulai({ peer: new PeerPalsu(info) });
    const { k, jawab } = await t.hubung();
    expect(jawab).toEqual({ galat: "PEER_DITOLAK" });
    expect(await k.baca()).toBeNull();
    expect(t.panggilan).toEqual([]);
  });

  it("kapabilitas sesi A dipakai unit B → PEER_DITOLAK, sesi A tetap bisa memakainya", async () => {
    const t = await mulai();
    const b = t.registri.terbitkan({
      dirSpool: t.dirSpool,
      slot: "p2",
      sesi: "s9",
      uid: UID + 1,
      task: "T-8",
      project: "PRJ-1",
      ttlMs: 1000,
    });
    const tokenB = readFileSync(b.path, "utf8").trim();
    // Peer = unit B (uid/cgroup B) memakai token A.
    (t.peer as PeerPalsu).info = {
      uid: UID + 1,
      pid: 7,
      cgroup: "0::/seneschal.slice/seneschal-kotak-p2@s9.service",
    };
    expect((await t.hubung(t.token)).jawab).toEqual({ galat: "PEER_DITOLAK" });
    expect((await t.hubung(tokenB)).jawab).toEqual({ ok: true });
    // Peer = unit A memakai token B → ditolak juga.
    (t.peer as PeerPalsu).info = { uid: UID, pid: 8, cgroup: CGROUP_P1 };
    expect((await t.hubung(tokenB)).jawab).toEqual({ galat: "PEER_DITOLAK" });
    expect((await t.hubung(t.token)).jawab).toEqual({ ok: true });
  });

  it("tanpa pemeriksa peer produksi, server default-deny (juga untuk kapabilitas sah)", async () => {
    const t = await mulai({ peer: "bawaan" });
    const { k, jawab } = await t.hubung();
    expect(jawab).toEqual({ galat: "PEER_DITOLAK" });
    expect(await k.baca()).toBeNull();
    expect(await new PemeriksaTolakSemua().periksa()).toBeNull();
  });

  it("batas koneksi per kapabilitas: yang ditolak dihancurkan segera, bukan menunggu klien", async () => {
    const t = await mulai({ batas: { maksKoneksiPerKap: 2, tutupMs: 60_000 } });
    await t.hubung();
    await t.hubung();
    const { k, jawab } = await t.hubung();
    expect(jawab).toEqual({ galat: "LAJU_TERLAMPAUI" });
    expect(await k.baca()).toBeNull();
    // Hanya 2 yang ditahan; slot yang ditolak sudah bebas tanpa menunggu timer 60 dtk.
    expect(await tungguHingga(() => t.server.statistik().koneksi === 2)).toBe(true);
  });

  it("batas koneksi total (cadangan): kelebihan ditutup tanpa jawaban", async () => {
    const t = await mulai({ batas: { maksKoneksiPerKap: 10, maksKoneksi: 3 } });
    for (let i = 0; i < 3; i++) await t.hubung();
    const k4 = await Klien.hubung(t.socketPath);
    expect(await k4.baca()).toBeNull();
  });

  it("idle melewati batas → koneksi ditutup", async () => {
    const t = await mulai({ batas: { idleMs: 100 } });
    const { k } = await t.hubung();
    expect(await k.baca()).toBeNull();
  });
});

describe("protokol", () => {
  it("initialize, ping, tools/list, notifikasi tanpa jawaban", async () => {
    const t = await mulai();
    const { k } = await t.hubung();
    const i = await k.rpc("initialize", { protocolVersion: "2025-03-26" });
    expect(i.result.protocolVersion).toBe("2025-03-26");
    expect(i.result.capabilities).toEqual({ tools: {} });
    k.kirim({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect((await k.rpc("initialize", { protocolVersion: "x" }, "a")).result.protocolVersion).toBe(
      "2025-06-18",
    );
    expect((await k.rpc("ping", undefined, 3)).result).toEqual({});
    const nama = (await k.rpc("tools/list", undefined, 4)).result.tools.map(
      (x: { name: string }) => x.name,
    );
    expect(nama.sort()).toEqual([
      "cairn_create_pending",
      "cairn_get_approvals",
      "cairn_get_digest",
      "cairn_get_task",
    ]);
  });

  it("JSON-RPC rusak / metode tak dikenal → galat tetap, koneksi tetap hidup", async () => {
    const t = await mulai();
    const { k } = await t.hubung();
    k.kirim("bukan json\n");
    expect((await k.baca()).error.code).toBe(-32700);
    k.kirim({ jsonrpc: "1.0", id: 1, method: "ping" });
    expect((await k.baca()).error.code).toBe(-32600);
    k.kirim([{ jsonrpc: "2.0", id: 1, method: "ping" }]);
    expect((await k.baca()).error.code).toBe(-32600);
    expect((await k.rpc("resources/list")).error.message).toBe("METODE_TIDAK_DIKENAL");
    expect((await k.rpc("tools/call", { name: 5 })).error.code).toBe(-32602);
    expect((await k.rpc("ping", undefined, 9)).result).toEqual({});
  });

  it("pesan melebihi batas → PESAN_TERLALU_BESAR lalu tutup (sebelum dan sesudah jabat tangan)", async () => {
    const t = await mulai({ batas: { maksPesanByte: 1024 } });
    const sebelum = await Klien.hubung(t.socketPath);
    sebelum.kirim(`${"a".repeat(5000)}\n`);
    expect(await sebelum.baca()).toEqual({ galat: "PESAN_TERLALU_BESAR" });
    const { k } = await t.hubung();
    k.kirim("b".repeat(5000)); // tanpa newline: dibatasi juga
    expect((await k.baca()).error.message).toBe("PESAN_TERLALU_BESAR");
    expect(await k.baca()).toBeNull();
    expect(t.panggilan).toEqual([]);
  });
});

describe("cakupan tool", () => {
  it("tool baca terkunci pada task/project kapabilitas", async () => {
    const t = await mulai();
    const { k } = await t.hubung();
    expect((await k.tool("cairn_get_task")).data).toEqual({ id: "T-7", status: "build" });
    expect((await k.tool("cairn_get_task", { task: "T-7" })).isError).toBe(false);
    expect((await k.tool("cairn_get_task", { task: "T-8" })).data).toEqual({
      kode: "CAKUPAN_DITOLAK",
    });
    // approval hanya milik task itu, bukan task lain / approval tanpa task
    expect((await k.tool("cairn_get_approvals")).data).toEqual([{ id: "APR-1", task: "T-7" }]);
    expect((await k.tool("cairn_get_approvals", { task: "T-8" })).data).toEqual({
      kode: "CAKUPAN_DITOLAK",
    });
    expect((await k.tool("cairn_get_digest")).data).toEqual({ project: "PRJ-1" });
    expect((await k.tool("cairn_get_digest", { project: "PRJ-2" })).data).toEqual({
      kode: "CAKUPAN_DITOLAK",
    });
    expect(t.panggilan.map((p) => p.metode)).toEqual([
      "ambilTask",
      "ambilTask",
      "daftarApproval",
      "ambilDigest",
    ]);
    expect(t.panggilan[0]?.args).toEqual(["T-7"]);
  });

  it.each([
    "cairn_resolve_pending",
    "cairn_enqueue_pr",
    "cairn_list_waiting_approvals",
    "cairn_decide",
    "cairn_transition",
    "constructor",
    "__proto__",
    "",
    "x".repeat(10000),
  ])("tool terlarang %j → TOOL_DITOLAK dan tak menyentuh ledger", async (nama) => {
    const t = await mulai();
    const { k } = await t.hubung();
    expect((await k.tool(nama, { pending_id: "PND-1", pr: "x" })).data).toEqual({
      kode: "TOOL_DITOLAK",
    });
    expect(t.panggilan).toEqual([]);
  });

  it("create_pending: task_asal & project dipaksa dari kapabilitas, kunci idempoten deterministik", async () => {
    const t = await mulai();
    const { k } = await t.hubung();
    expect((await k.tool("cairn_create_pending", PENDING)).data).toEqual({ id: "PND-1" });
    expect(
      (await k.tool("cairn_create_pending", { ...PENDING, task_asal: "T-7", project: "PRJ-1" }))
        .isError,
    ).toBe(false);
    const [a, b] = t.panggilan;
    expect(a?.args[0]).toEqual({ project: "PRJ-1", task_asal: "T-7", ...PENDING });
    expect(a?.args[1]).toMatch(/^[0-9a-f]{64}$/);
    expect(a?.args[1]).toBe(b?.args[1]);
    expect((await k.tool("cairn_create_pending", { ...PENDING, task_asal: "T-8" })).data).toEqual({
      kode: "CAKUPAN_DITOLAK",
    });
    expect((await k.tool("cairn_create_pending", { ...PENDING, project: "PRJ-2" })).data).toEqual({
      kode: "CAKUPAN_DITOLAK",
    });
    expect(t.panggilan).toHaveLength(2);
  });

  it("blocking_for hanya task:<task itu> | none | rilis", async () => {
    const t = await mulai();
    const { k } = await t.hubung();
    for (const ok of ["none", "rilis", "task:T-7"])
      expect((await k.tool("cairn_create_pending", { ...PENDING, blocking_for: ok })).isError).toBe(
        false,
      );
    expect(
      (await k.tool("cairn_create_pending", { ...PENDING, blocking_for: "task:T-8" })).data,
    ).toEqual({ kode: "CAKUPAN_DITOLAK" });
    for (const salah of ["task:T-7 ", "TASK:T-7", "task:", "semua", "none\n", "task:T-7;rilis"])
      expect(
        (await k.tool("cairn_create_pending", { ...PENDING, blocking_for: salah })).data,
      ).toEqual({ kode: "INPUT_TIDAK_VALID" });
    expect(t.panggilan).toHaveLength(3);
  });

  it.each([
    ["field tak dikenal", { ...PENDING, status: "resolved" }],
    [
      "field __proto__",
      JSON.parse('{"judul":"a","alasan":"b","blocking_for":"none","__proto__":{"x":1}}'),
    ],
    ["judul hilang", { alasan: "a", blocking_for: "none" }],
    ["judul kosong/spasi", { ...PENDING, judul: "  " }],
    ["judul bukan string", { ...PENDING, judul: 5 }],
    ["judul terlalu panjang", { ...PENDING, judul: "a".repeat(301) }],
    ["alasan terlalu panjang", { ...PENDING, alasan: "a".repeat(4001) }],
    ["task_asal format salah", { ...PENDING, task_asal: "T-7; DROP" }],
    ["argumen array", [PENDING]],
    ["argumen string", "x"],
    ["argumen null", null],
  ])("input tak valid (%s) → INPUT_TIDAK_VALID", async (_n, args) => {
    const t = await mulai();
    const { k } = await t.hubung();
    expect((await k.tool("cairn_create_pending", args)).data).toEqual({
      kode: "INPUT_TIDAK_VALID",
    });
    expect(t.panggilan).toEqual([]);
  });

  it("tool baca menolak field tak dikenal", async () => {
    const t = await mulai();
    const { k } = await t.hubung();
    expect((await k.tool("cairn_get_task", { id: "T-9" })).data).toEqual({
      kode: "INPUT_TIDAK_VALID",
    });
    expect((await k.tool("cairn_get_approvals", { project: "PRJ-1" })).data).toEqual({
      kode: "INPUT_TIDAK_VALID",
    });
  });

  it("galat ledger → CAIRN_GAGAL tanpa bocor teks/URL/stack; detail hanya di log daemon", async () => {
    const t = await mulai({ ledgerGagal: true });
    const { k } = await t.hubung();
    const r = await k.rpc("tools/call", { name: "cairn_get_task", arguments: {} });
    expect(JSON.parse(r.result.content[0].text)).toEqual({ kode: "CAIRN_GAGAL" });
    expect(JSON.stringify(r)).not.toMatch(/7420|rahasia|stack|Error:/);
    expect(JSON.stringify(t.log)).not.toMatch(/7420|rahasia/);
  });
});

describe("batas laju (R2)", () => {
  it("burst habis → LAJU_TERLAMPAUI (termasuk panggilan invalid/terlarang), pulih seiring waktu", async () => {
    const t = await mulai({ laju: { burst: 3, perMenit: 60 } });
    const { k } = await t.hubung();
    expect((await k.tool("cairn_get_task")).isError).toBe(false);
    expect((await k.tool("tidak_ada")).data).toEqual({ kode: "TOOL_DITOLAK" });
    expect((await k.tool("cairn_get_task", { x: 1 })).data).toEqual({ kode: "INPUT_TIDAK_VALID" });
    expect((await k.tool("cairn_get_task")).data).toEqual({ kode: "LAJU_TERLAMPAUI" });
    t.jam.t += 1000; // 60/menit = 1 token per detik
    expect((await k.tool("cairn_get_task")).isError).toBe(false);
    expect((await k.tool("cairn_get_task")).data).toEqual({ kode: "LAJU_TERLAMPAUI" });
  });

  it("laju dipakai bersama semua koneksi satu sesi, bukan per koneksi", async () => {
    const t = await mulai({ laju: { burst: 2, perMenit: 1 } });
    const a = (await t.hubung()).k;
    const b = (await t.hubung()).k;
    await a.tool("cairn_get_task");
    await b.tool("cairn_get_task");
    expect((await a.tool("cairn_get_task")).data).toEqual({ kode: "LAJU_TERLAMPAUI" });
  });

  it("maksPending: percobaan ke-3 ditolak sebelum menyentuh ledger", async () => {
    const t = await mulai({
      laju: { maksPending: 2, burst: 100, perMenit: 6000 },
      ttlMs: 3_600_000,
    });
    const { k } = await t.hubung();
    for (const i of [1, 2]) await k.tool("cairn_create_pending", { ...PENDING, judul: `j${i}` });
    t.jam.t += 60_000;
    expect((await k.tool("cairn_create_pending", { ...PENDING, judul: "j3" })).data).toEqual({
      kode: "LAJU_TERLAMPAUI",
    });
    expect(t.panggilan).toHaveLength(2);
    expect((await k.tool("cairn_get_task")).isError).toBe(false);
  });
});

describe("unit murni", () => {
  it("jalurCgroup", () => {
    expect(jalurCgroup(CGROUP_P1)).toBe("/seneschal.slice/seneschal-kotak-p1@s1.service");
    expect(jalurCgroup("0::/a/b/c.scope")).toBe("/a/b/c.scope");
    for (const salah of ["", "\n", "0::", "1:x:/a", "0::a/b", "0::/a\n0::/b", "0::/a\n1:x:/b"])
      expect(jalurCgroup(salah)).toBeNull();
  });

  it("TokenBucket", () => {
    let t = 0;
    const b = new TokenBucket(2, 60, () => t);
    expect([b.ambil(), b.ambil(), b.ambil()]).toEqual([true, true, false]);
    t = 500;
    expect(b.ambil()).toBe(false);
    t = 1000;
    expect(b.ambil()).toBe(true);
    t = -5000; // jam mundur tak boleh mengisi/menguras
    expect(b.ambil()).toBe(false);
  });
});
