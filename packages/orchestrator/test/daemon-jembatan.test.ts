import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  JembatanSlot,
  klienLedgerCairn,
  type Peluncur,
  PemeriksaPeerHelper,
  RegistriKapabilitas,
  ServerJembatan,
  ServerPwa,
  type SpesifikasiProses,
  taskSesiDari,
  uidSlotDariPasswd,
} from "../src/index.js";
import {
  bersihkanSemua,
  dirSementara,
  Klien,
  ledgerPalsu,
  PeerPalsu,
  tungguHingga,
} from "./jembatan-helpers.js";

afterEach(bersihkanSemua);

const SESI = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";
const UID_SLOT = { p1: 2101, p2: 2102, rev: 2103, plan: 2104 };

function siapJembatan(task: string | null = "T-5") {
  const akar = dirSementara();
  const spool = join(akar, "spool");
  const dir = join(akar, "j");
  mkdirSync(join(spool, "sesi", SESI, "masuk"), { recursive: true });
  for (const s of ["p1", "p2", "rev", "plan"]) mkdirSync(join(dir, s), { recursive: true });
  const peer = new PeerPalsu({
    uid: UID_SLOT.p1,
    pid: 1,
    cgroup: `0::/seneschal.slice/seneschal-kotak-p1@${SESI}.service\n`,
  });
  const { ledger, panggilan } = ledgerPalsu();
  const log: Record<string, unknown>[] = [];
  const j = new JembatanSlot({
    spool,
    project: "PRJ-1",
    uidSlot: UID_SLOT,
    taskSesi: (slot, sesi) =>
      (slot === "p1" || slot === "p2") && sesi === SESI ? (task ?? undefined) : undefined,
    ledger,
    dir,
    peer,
    catat: (k) => log.push(k),
  });
  const kap = join(spool, "sesi", SESI, "masuk", `jembatan.${SESI}.kap`);
  return { j, dir, spool, kap, panggilan, log, peer };
}

const spek = (argumen: string[]) =>
  ({ argumen, batasWaktuMs: 60_000 }) as unknown as SpesifikasiProses;

describe("jembatan MCP per slot (M5b-5 PR-2)", () => {
  it("empat socket <dir>/<slot>/sock 0660; henti menutup semuanya", async () => {
    const t = siapJembatan();
    const henti = await t.j.mulai();
    for (const s of ["p1", "p2", "rev", "plan"]) {
      const st = statSync(join(t.dir, s, "sock"));
      expect(st.isSocket()).toBe(true);
      expect(st.mode & 0o777).toBe(0o660);
    }
    await henti();
    for (const s of ["p1", "p2", "rev", "plan"])
      expect(existsSync(join(t.dir, s, "sock"))).toBe(false);
  });

  it("satu server gagal menyala → yang sudah menyala dihentikan, galat diteruskan", async () => {
    const t = siapJembatan();
    chmodSync(join(t.dir, "rev"), 0o500); // tak bisa membuat socket di slot rev
    await expect(t.j.mulai()).rejects.toThrow();
    for (const s of ["p1", "p2"]) expect(existsSync(join(t.dir, s, "sock"))).toBe(false);
    chmodSync(join(t.dir, "rev"), 0o700);
  });

  it("p1: kapabilitas diterbitkan DI DALAM giliran (masuk/jembatan.<id>.kap 0600, unit kotak), dicabut sesudahnya; sesi memakai tool lewat socket slot", async () => {
    const t = siapJembatan();
    const henti = await t.j.mulai();
    let selama: { mode: number; ok: unknown; tugas: unknown } | undefined;
    const dalam: Peluncur = {
      jalankan: async () => {
        const token = readFileSync(t.kap, "utf8").trim();
        const k = await Klien.hubung(join(t.dir, "p1", "sock"));
        k.kirim({ kap: token });
        const ok = await k.baca();
        const tugas = await k.tool("cairn_get_task", {});
        k.tutup();
        selama = { mode: statSync(t.kap).mode & 0o777, ok, tugas };
        return { jenis: "keluar", kode: 0, sinyal: null };
      },
    };
    const p = t.j.bungkus("p1", dalam);
    expect(existsSync(t.kap)).toBe(false); // belum ada sebelum giliran
    expect(await p.jalankan(spek(["--session-id", SESI]))).toMatchObject({ jenis: "keluar" });
    expect(selama).toEqual({
      mode: 0o600,
      ok: { ok: true },
      tugas: { isError: false, data: expect.anything() },
    });
    expect(t.panggilan[0]).toEqual({ metode: "ambilTask", args: ["T-5"] });
    expect(existsSync(t.kap)).toBe(false); // dicabut: berkas hilang
    expect(t.j.registri.berlakuId(`seneschal-kotak-p1@${SESI}.service`)).toBe(false);
    await henti();
  });

  it("peluncur dalam melempar → kapabilitas tetap dicabut; sesi/task tak dikenal → spawn_gagal tanpa menyalakan unit", async () => {
    const t = siapJembatan();
    const gagal = t.j.bungkus("p1", {
      jalankan: async () => {
        throw new Error("x");
      },
    });
    await expect(gagal.jalankan(spek(["--session-id", SESI]))).rejects.toThrow("x");
    expect(existsSync(t.kap)).toBe(false);
    let dipanggil = 0;
    const hitung: Peluncur = {
      jalankan: async () => {
        dipanggil++;
        return { jenis: "keluar", kode: 0, sinyal: null };
      },
    };
    const kap = { jenis: "spawn_gagal", alasan: "KAP_TIDAK_VALID" };
    expect(await t.j.bungkus("p1", hitung).jalankan(spek([]))).toEqual(kap);
    expect(await t.j.bungkus("p1", hitung).jalankan(spek(["--session-id", "x"]))).toEqual(kap);
    expect(
      await t.j.bungkus("p1", hitung).jalankan(spek(["--session-id", SESI, "--resume", SESI])),
    ).toEqual(kap);
    expect(
      await siapJembatan(null)
        .j.bungkus("p1", hitung)
        .jalankan(spek(["--session-id", SESI])),
    ).toEqual(kap);
    // Berkas kapabilitas sudah ada (tanaman) → penerbitan O_EXCL gagal → unit tak dinyalakan.
    writeFileSync(t.kap, "x");
    expect(await t.j.bungkus("p1", hitung).jalankan(spek(["--session-id", SESI]))).toEqual(kap);
    expect(dipanggil).toBe(0);
  });

  it("rev/plan: objek peluncur (sandbox terdaftar) dikembalikan utuh, tanpa kapabilitas", () => {
    const t = siapJembatan();
    const p: Peluncur = { jalankan: async () => ({ jenis: "keluar", kode: 0, sinyal: null }) };
    expect(t.j.bungkus("rev", p)).toBe(p);
    expect(t.j.bungkus("plan", p)).toBe(p);
    expect(t.j.bungkus("p2", p)).not.toBe(p);
  });

  it("cabut (setelahSesi) memutus koneksi sesi yang masih terbuka", async () => {
    const t = siapJembatan();
    const henti = await t.j.mulai();
    let k: Klien | undefined;
    const p = t.j.bungkus("p1", {
      jalankan: async () => {
        k = await Klien.hubung(join(t.dir, "p1", "sock"));
        k.kirim({ kap: readFileSync(t.kap, "utf8").trim() });
        await k.baca();
        t.j.cabut("p1", SESI);
        return { jenis: "keluar", kode: 0, sinyal: null };
      },
    });
    await p.jalankan(spek(["--session-id", SESI]));
    expect(await tungguHingga(() => k?.tertutup === true)).toBe(true);
    await henti();
  });
});

describe("review #112: slot server, pemeriksa per slot, pencabutan, TTL, audit, kap basi", () => {
  const SESI2 = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
  const terbit = (t: ReturnType<typeof siapJembatan>, slot: "p1" | "p2", sesi: string) => {
    const masuk = join(t.spool, "sesi", sesi, "masuk");
    mkdirSync(masuk, { recursive: true });
    return t.j.registri.terbitkan({
      dirSpool: masuk,
      slot,
      sesi,
      uid: UID_SLOT[slot],
      task: "T-5",
      project: "PRJ-1",
      ttlMs: 60_000,
    });
  };

  it("S1: kapabilitas p1 (peer p1) ditolak di socket p2 walau p2 punya kapabilitas; diterima di socket p1", async () => {
    const t = siapJembatan();
    const henti = await t.j.mulai();
    const k1 = terbit(t, "p1", SESI);
    terbit(t, "p2", SESI2); // gerbang S2 p2 terbuka: penolakan berasal dari pemeriksaan slot
    const token = readFileSync(k1.path, "utf8").trim();
    const asing = await Klien.hubung(join(t.dir, "p2", "sock"));
    asing.kirim({ kap: token });
    expect(await asing.baca()).toEqual({ galat: "PEER_DITOLAK" });
    asing.tutup();
    const milik = await Klien.hubung(join(t.dir, "p1", "sock"));
    milik.kirim({ kap: token });
    expect(await milik.baca()).toEqual({ ok: true });
    // S5: panggilan tool sukses dicatat (id kap, tool, task; label slot = slot kapabilitas), tanpa isi.
    expect(await milik.tool("cairn_get_task", {})).toMatchObject({ isError: false });
    expect(t.log).toContainEqual({
      kejadian: "tool_ok",
      kap: `seneschal-kotak-p1@${SESI}.service`,
      tool: "cairn_get_task",
      task: "T-5",
      slot: "p1",
    });
    milik.tutup();
    await henti();
  });

  it("S2: slot tanpa kapabilitas sah → ditolak TANPA memanggil pemeriksa (rev/plan selalu; p1 di antara sesi)", async () => {
    const t = siapJembatan();
    const henti = await t.j.mulai();
    for (const slot of ["rev", "plan", "p1"]) {
      const k = await Klien.hubung(join(t.dir, slot, "sock"));
      expect([slot, await k.baca()]).toEqual([slot, { galat: "PEER_DITOLAK" }]);
      k.tutup();
    }
    expect(t.peer.dipanggil).toBe(0);
    terbit(t, "p1", SESI);
    const k = await Klien.hubung(join(t.dir, "p1", "sock"));
    k.kirim({ kap: "0".repeat(64) });
    await k.baca();
    expect(t.peer.dipanggil).toBe(1);
    k.tutup();
    await henti();
  });

  it("S4: cabut (setelahSesi) sendiri mencabut kapabilitas + berkasnya, di semua server, tanpa finally peluncur", async () => {
    const t = siapJembatan();
    const henti = await t.j.mulai();
    const k = terbit(t, "p1", SESI);
    const klien = await Klien.hubung(join(t.dir, "p1", "sock"));
    klien.kirim({ kap: readFileSync(k.path, "utf8").trim() });
    expect(await klien.baca()).toEqual({ ok: true });
    t.j.cabut("p1", SESI);
    expect(t.j.registri.berlakuId(k.id)).toBe(false);
    expect(existsSync(k.path)).toBe(false);
    expect(await tungguHingga(() => klien.tertutup)).toBe(true);
    await henti();
  });

  it("S4: p2 diterbitkan dengan uid p2 (bukan p1) dan TTL = batas giliran + 10 menit (bukan 24 jam)", async () => {
    const t = siapJembatan();
    let dilihat: { uidP2: boolean; uidP1: boolean; ttl: number } | undefined;
    const p = t.j.bungkus("p2", {
      jalankan: async () => {
        const cg = `0::/seneschal.slice/seneschal-kotak-p2@${SESI}.service\n`;
        const k = t.j.registri.untukPeer({ uid: UID_SLOT.p2, pid: 1, cgroup: cg });
        dilihat = {
          uidP2: k !== undefined,
          uidP1: t.j.registri.untukPeer({ uid: UID_SLOT.p1, pid: 1, cgroup: cg }) !== undefined,
          ttl: (k?.kedaluwarsa ?? 0) - Date.now(),
        };
        return { jenis: "keluar", kode: 0, sinyal: null };
      },
    });
    await p.jalankan(spek(["--session-id", SESI]));
    expect(dilihat?.uidP2).toBe(true);
    expect(dilihat?.uidP1).toBe(false);
    expect(dilihat?.ttl).toBeGreaterThan(60_000 + 600_000 - 5_000);
    expect(dilihat?.ttl).toBeLessThanOrEqual(60_000 + 600_000);
  });

  it("S6: kap basi (crash) di masuk/ dihapus saat start; berkas lain/symlink/non-UUID dibiarkan", async () => {
    const t = siapJembatan();
    const masuk = join(t.spool, "sesi", SESI, "masuk");
    const basi = join(masuk, `jembatan.${SESI}.kap`);
    writeFileSync(basi, "a".repeat(64), { mode: 0o600 });
    writeFileSync(join(masuk, "prompt.txt"), "x");
    const lain = join(t.spool, "sesi", "bukan-uuid", "masuk");
    mkdirSync(lain, { recursive: true });
    writeFileSync(join(lain, `jembatan.${SESI}.kap`), "x");
    const tautan = join(t.spool, "sesi", SESI2);
    mkdirSync(join(tautan, "masuk-asli"), { recursive: true });
    writeFileSync(join(tautan, "masuk-asli", `jembatan.${SESI2}.kap`), "x");
    symlinkSync(join(tautan, "masuk-asli"), join(tautan, "masuk"));
    const henti = await t.j.mulai();
    expect(existsSync(basi)).toBe(false);
    expect(existsSync(join(masuk, "prompt.txt"))).toBe(true);
    expect(existsSync(join(lain, `jembatan.${SESI}.kap`))).toBe(true);
    expect(existsSync(join(tautan, "masuk-asli", `jembatan.${SESI2}.kap`))).toBe(true);
    expect(t.log).toContainEqual({ kejadian: "kap_basi_dihapus", jumlah: 1 });
    await henti();
  });

  it("taskSesiDari: slot, sesi, DAN jenis pekerja wajib cocok", () => {
    const b = [
      { kunci: "T-1", slot: "p1" as const, jenis: "pekerja", sesi: SESI },
      { kunci: "T-2", slot: "rev" as const, jenis: "reviewer", sesi: SESI2 },
      { kunci: "T-3", slot: "p2" as const, jenis: "reviewer", sesi: SESI },
    ];
    expect(taskSesiDari(b, "p1", SESI)).toBe("T-1");
    expect(taskSesiDari(b, "p2", SESI)).toBeUndefined(); // jenis bukan pekerja
    expect(taskSesiDari(b, "p1", SESI2)).toBeUndefined(); // sesi lain
    expect(taskSesiDari(b, "p2", SESI2)).toBeUndefined(); // slot lain
  });
});

describe("uidSlotDariPasswd", () => {
  const baris = (n: string, u: number) => `${n}:x:${u}:${u}::/nonexistent:/usr/sbin/nologin`;
  it("empat user slot dengan uid unik; hilang / uid 0 / ganda → PERAKITAN_TIDAK_LENGKAP", () => {
    const ok = ["p1", "p2", "rev", "plan"].map((s, i) => baris(`seneschal-agent-${s}`, 2101 + i));
    expect(uidSlotDariPasswd(ok.join("\n"))).toEqual(UID_SLOT);
    for (const salah of [
      ok.slice(1),
      [...ok.slice(0, 3), baris("seneschal-agent-plan", 0)],
      [...ok.slice(0, 3), baris("seneschal-agent-plan", 2101)],
      [...ok.slice(0, 3), baris("seneschal-agent-plan", 4_294_967_295)], // S7: > 2^32−2
    ])
      expect(() => uidSlotDariPasswd(salah.join("\n"))).toThrow(
        expect.objectContaining({ kode: "PERAKITAN_TIDAK_LENGKAP" }),
      );
  });
});

describe("klienLedgerCairn (token agent)", () => {
  it("empat panggilan REST; argumen di luar pola ditolak sebelum menjadi URL", async () => {
    const kirim: unknown[][] = [];
    const l = klienLedgerCairn(async (...a) => {
      kirim.push(a);
      return [];
    });
    await l.ambilTask("T-5");
    await l.daftarApproval("PRJ-1");
    await l.ambilDigest("PRJ-1");
    const body = {
      project: "PRJ-1",
      task_asal: "T-5",
      judul: "j",
      alasan: "a",
      blocking_for: "none",
    };
    await l.buatPending(body, "a".repeat(64));
    expect(kirim).toEqual([
      ["GET", "/ledger/tasks/T-5"],
      ["GET", "/ledger/approvals?project=PRJ-1"],
      ["GET", "/ledger/projects/PRJ-1/digest"],
      ["POST", "/ledger/pending", body, "a".repeat(64)],
    ]);
    expect(() => l.ambilTask("T-5/../x")).toThrow();
    expect(() => l.daftarApproval("PRJ-1&status=x")).toThrow();
    expect(() => l.buatPending({ ...body, task_asal: "P-1" }, "a".repeat(64))).toThrow();
    expect(() => l.buatPending(body, "kunci")).toThrow();
    expect(kirim).toHaveLength(4);
  });
});

describe("W1 #112: ServerJembatan + PemeriksaPeerHelper SUNGGUHAN (helper palsu) — jabat tangan selesai", () => {
  it("helper per koneksi (socket di stdio[3]) → kap diterima, tool jalan; tak macet menunggu data", async () => {
    const akar = dirSementara();
    const masuk = join(akar, "masuk");
    mkdirSync(masuk);
    const uid = process.getuid?.() ?? 0;
    const registri = new RegistriKapabilitas();
    const kap = registri.terbitkan({
      dirSpool: masuk,
      slot: "p1",
      sesi: SESI,
      uid,
      task: "T-5",
      project: "PRJ-1",
      ttlMs: 60_000,
    });
    const helper = join(akar, "peer");
    writeFileSync(
      helper,
      `#!${process.execPath}\nconst fs=require("node:fs");if(!fs.fstatSync(3).isSocket())process.exit(9);` +
        `process.stdout.write(JSON.stringify({uid:${uid},pid:1,cgroup:"0::/seneschal.slice/seneschal-kotak-p1@${SESI}.service\\n"}));\n`,
      { mode: 0o755 },
    );
    const { ledger, panggilan } = ledgerPalsu();
    const sock = join(akar, "j.sock");
    const server = new ServerJembatan({
      socketPath: sock,
      registri,
      ledger,
      peer: new PemeriksaPeerHelper({ helper }),
      batas: { jabatMs: 2000 },
    });
    await server.mulai();
    try {
      const k = await Klien.hubung(sock);
      k.kirim({ kap: readFileSync(kap.path, "utf8").trim() });
      expect(await k.baca()).toEqual({ ok: true });
      expect(await k.tool("cairn_get_task", {})).toMatchObject({ isError: false });
      expect(panggilan[0]).toEqual({ metode: "ambilTask", args: ["T-5"] });
      k.tutup();
    } finally {
      await server.henti();
    }
  });
});

describe("W1 #112 untuk PWA (#113): ServerPwa + PemeriksaPeerHelper sungguhan (src/pwa/server.ts tak diubah)", () => {
  it("helper palsu (uid PWA) → permintaan dijawab, tak macet di jabat/peer", async () => {
    const akar = dirSementara();
    const uidPwa = (process.getuid?.() ?? 0) + 1;
    const helper = join(akar, "peer");
    writeFileSync(
      helper,
      `#!${process.execPath}\nconst fs=require("node:fs");if(!fs.fstatSync(3).isSocket())process.exit(9);` +
        `process.stdout.write(JSON.stringify({uid:${uidPwa},pid:1,cgroup:"0::/x\\n"}));\n`,
      { mode: 0o755 },
    );
    const sock = join(akar, "pwa.sock");
    const tolak = async () => {
      throw new Error("tak dipakai");
    };
    const server = new ServerPwa({
      socketPath: sock,
      uidPwa,
      peer: new PemeriksaPeerHelper({ helper }),
      penyedia: {
        status: tolak,
        tugas: async () => ({ tugas: [] }),
        jeda: tolak,
        lanjut: tolak,
        resetHarian: tolak,
        hentiPaksa: tolak,
        arahan: tolak,
        arahanDaftar: tolak,
        kuota: tolak,
        aturAmbang: tolak,
      },
    });
    await server.mulai();
    try {
      const k = await Klien.hubung(sock);
      k.kirim({ v: 1, id: "r-1", op: "tugas" });
      expect(await k.baca()).toMatchObject({ id: "r-1", ok: true, hasil: { tugas: [] } });
      k.tutup();
    } finally {
      await server.henti();
    }
  });
});

describe("PemeriksaPeerHelper (J1)", () => {
  /** Helper palsu: memeriksa fd 3 adalah socket lalu menjalankan `isi` (JS). */
  function helper(isi: string) {
    const d = dirSementara();
    const p = join(d, "peer");
    writeFileSync(
      p,
      `#!${process.execPath}\nconst fs=require("node:fs");if(!fs.fstatSync(3).isSocket())process.exit(9);\n${isi}\n`,
      { mode: 0o755 },
    );
    return p;
  }
  /** Pasangan socket: kembalikan sisi server koneksi. */
  async function pasangan(): Promise<{ s: Socket; tutup: () => void }> {
    const path = join(dirSementara(), "s.sock");
    const srv = createServer();
    await new Promise<void>((ok) => srv.listen(path, ok));
    const diterima = new Promise<Socket>((ok) => srv.once("connection", ok));
    const c = connect(path);
    const s = await diterima;
    return {
      s,
      tutup: () => {
        c.destroy();
        s.destroy();
        srv.close();
      },
    };
  }
  const cetak = (x: unknown) => `process.stdout.write(${JSON.stringify(JSON.stringify(x))});`;

  it("keluaran sah → InfoPeer; env helper kosong", async () => {
    const { s, tutup } = await pasangan();
    const h = helper(
      `if(Object.keys(process.env).length)process.exit(8);${cetak({ uid: 2101, pid: 7, cgroup: "0::/x\n" })}`,
    );
    expect(await new PemeriksaPeerHelper({ helper: h }).periksa(s)).toEqual({
      uid: 2101,
      pid: 7,
      cgroup: "0::/x\n",
    });
    // W1 #112: pemeriksa mewariskan fd, tak menjeda stream pemanggil (`readableFlowing` tak dipaksa false).
    expect(s.readableFlowing).not.toBe(false);
    tutup();
  });

  it("gagal-tertutup: tak ada helper, keluar non-nol, bukan JSON, bentuk salah, terlalu besar, lewat batas waktu", async () => {
    const { s, tutup } = await pasangan();
    const kasus = [
      join(dirSementara(), "tak-ada"),
      helper(`${cetak({ uid: 1, pid: 1, cgroup: "c" })}process.exit(1);`),
      helper(`process.stdout.write("bukan json");`),
      helper(cetak({ uid: -1, pid: 1, cgroup: "c" })),
      helper(`process.stdout.write("x".repeat(20000));`),
      helper(`setTimeout(()=>{${cetak({ uid: 1, pid: 1, cgroup: "c" })}},5000);`),
    ];
    for (const h of kasus)
      expect([h, await new PemeriksaPeerHelper({ helper: h, batasMs: 300 }).periksa(s)]).toEqual([
        h,
        null,
      ]);
    tutup();
  });

  it("S3 #112: helper keluar 0 tetapi cucu menahan stdout → null dalam batas waktu SENDIRI dan jatah dilepas", async () => {
    const { s, tutup } = await pasangan();
    const jejak = join(dirSementara(), "jejak");
    const h = helper(
      `fs.appendFileSync(${JSON.stringify(jejak)},"x");` +
        `require("node:child_process").spawn("/bin/sleep",["3"],{stdio:["ignore","inherit","ignore"],detached:true}).unref();` +
        `${cetak({ uid: 1, pid: 1, cgroup: "c" })}`,
    );
    const p = new PemeriksaPeerHelper({ helper: h, batasMs: 300, maksBersamaan: 1 });
    const t0 = Date.now();
    expect(await p.periksa(s)).toBeNull();
    expect(await p.periksa(s)).toBeNull(); // jatah dilepas: helper benar-benar dijalankan lagi
    expect(Date.now() - t0).toBeLessThan(2500);
    expect(readFileSync(jejak, "utf8")).toBe("xx");
    tutup();
  });

  it("batas bersamaan: kelebihan langsung null tanpa fork; konfigurasi salah ditolak", async () => {
    const { s, tutup } = await pasangan();
    const h = helper(`setTimeout(()=>{${cetak({ uid: 1, pid: 1, cgroup: "c" })}},200);`);
    const p = new PemeriksaPeerHelper({ helper: h, maksBersamaan: 1 });
    const [a, b] = await Promise.all([p.periksa(s), p.periksa(s)]);
    expect(a).toEqual({ uid: 1, pid: 1, cgroup: "c" });
    expect(b).toBeNull();
    for (const o of [{ helper: "relatif" }, { batasMs: 0 }, { maksBersamaan: 0 }])
      expect(() => new PemeriksaPeerHelper(o)).toThrow();
    tutup();
  });
});
