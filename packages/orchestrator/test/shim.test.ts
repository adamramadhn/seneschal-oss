import { execFileSync, spawn } from "node:child_process";
import {
  closeSync,
  constants,
  mkdirSync,
  openSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { OpsiShim } from "../src/index.js";
import * as SRC from "../src/index.js";
import {
  bersihkanSemua,
  CGROUP_P1,
  dirSementara,
  PeerPalsu,
  siap,
  tungguHingga,
  UID,
} from "./jembatan-helpers.js";

type T = Awaited<ReturnType<typeof siap>>;
let t: T | undefined;
afterEach(async () => {
  await bersihkanSemua();
  t = undefined;
});

/** Tulis berkas `x` di `d` lalu kembalikan path-nya. */
const tulis = (d: string, isi: string) => {
  writeFileSync(join(d, "x"), isi);
  return join(d, "x");
};
const TOKEN_LAIN = "ab".repeat(32);
const rpc = (id: number | string, method: string, params?: unknown) =>
  `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;

/** Penampung stdout/stderr shim; `tunggu(n)` menunggu n baris JSON. */
function penampung(opsi: { tahan?: boolean; hwm?: number } = {}) {
  const w = {
    teks: "",
    tahan: opsi.tahan ?? false,
    tertunda: [] as (() => void)[],
    puncak: 0,
  };
  const s = new Writable({
    highWaterMark: opsi.hwm ?? 16 * 1024,
    write(c, _e, cb) {
      w.teks += c;
      w.puncak = Math.max(w.puncak, s.writableLength);
      if (w.tahan) w.tertunda.push(cb);
      else cb();
    },
  });
  const baris = () =>
    w.teks
      .split("\n")
      .filter(Boolean)
      .map((b) => JSON.parse(b));
  return {
    s,
    w,
    baris,
    lepas() {
      w.tahan = false;
      for (const cb of w.tertunda.splice(0)) cb();
    },
    // biome-ignore lint/suspicious/noExplicitAny: bentuk JSON dicek tes
    async tunggu(n: number): Promise<any[]> {
      await tungguHingga(() => baris().length >= n, 5000);
      return baris();
    },
  };
}

const PAKET = join(dirname(fileURLToPath(import.meta.url)), "..");
const BERKAS_SHIM_DEPLOY = join(PAKET, "../../deploy/lib/seneschal-mcp-shim.cjs");
type ApiShim = Pick<typeof SRC, "ambilArgumen" | "jalankanShim" | "KELUAR">;
/**
 * S7 (M5b): shim terpasang = berkas mandiri `deploy/lib/seneschal-mcp-shim.cjs` (hanya `node:`), terjemahan
 * JS dari src/jembatan/{shim,baris}.ts. Seluruh suite dijalankan terhadap KEDUA implementasi, jadi perilaku
 * yang dipasang di host identik dengan yang diuji untuk kode sumber.
 */
const IMPL: (ApiShim & { nama: string; bin: string[] })[] = [
  {
    nama: "src (TypeScript)",
    ambilArgumen: SRC.ambilArgumen,
    jalankanShim: SRC.jalankanShim,
    KELUAR: SRC.KELUAR,
    bin: ["--import", "tsx", join(PAKET, "src/bin/seneschal-mcp-shim.ts")],
  },
  {
    nama: "deploy mandiri (seneschal-mcp-shim.cjs)",
    ...(createRequire(import.meta.url)(BERKAS_SHIM_DEPLOY) as ApiShim),
    bin: [BERKAS_SHIM_DEPLOY],
  },
];

describe.each(IMPL)("$nama", ({ ambilArgumen, jalankanShim, KELUAR, bin }) => {
  function jalankan(srv: T, extra: Partial<OpsiShim> = {}, opsiOut = {}) {
    const stdin = new PassThrough();
    const out = penampung(opsiOut);
    const err = penampung();
    const hasil = jalankanShim({
      socketPath: srv.socketPath,
      berkasKap: srv.kap.path,
      stdin,
      stdout: out.s,
      stderr: err.s,
      jedaAwalMs: 20,
      ...extra,
    });
    return { stdin, out, err, hasil };
  }

  describe("shim end-to-end dengan server jembatan", () => {
    it("initialize, tools/list, tools/call, notifikasi; EOF stdin → keluar 0 dan koneksi tertutup", async () => {
      t = await siap();
      const { stdin, out, hasil } = jalankan(t);
      stdin.write(rpc(1, "initialize", { protocolVersion: "2025-06-18" }));
      stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
      stdin.write(rpc(2, "tools/list"));
      stdin.write(rpc(3, "tools/call", { name: "cairn_get_task", arguments: {} }));
      stdin.write(rpc(4, "tools/call", { name: "cairn_resolve_pending", arguments: {} }));
      const [init, daftar, task, terlarang] = await out.tunggu(4);
      expect(init.result.serverInfo.name).toBe("seneschal-jembatan");
      expect(daftar.result.tools.map((x: { name: string }) => x.name).sort()).toEqual([
        "cairn_create_pending",
        "cairn_get_approvals",
        "cairn_get_digest",
        "cairn_get_task",
      ]);
      expect(JSON.parse(task.result.content[0].text)).toEqual({ id: "T-7", status: "build" });
      expect(JSON.parse(terlarang.result.content[0].text)).toEqual({ kode: "TOOL_DITOLAK" });
      expect(out.baris().map((x) => x.id)).toEqual([1, 2, 3, 4]); // notifikasi tak dibalas
      stdin.end();
      expect(await hasil).toBe(KELUAR.OK);
      expect(await tungguHingga(() => t?.server.statistik().koneksi === 0)).toBe(true);
    });

    it("stdin EOF langsung setelah jabat tangan → keluar bersih 0", async () => {
      t = await siap();
      const { stdin, hasil } = jalankan(t);
      stdin.end();
      expect(await hasil).toBe(KELUAR.OK);
    });

    it("proses nyata (bin): initialize lewat stdio, argumen --socket/--kap-file, EOF → exit 0", async () => {
      t = await siap();
      const anak = spawn(
        process.execPath,
        [...bin, "--socket", t.socketPath, "--kap-file", t.kap.path],
        { cwd: PAKET, env: { PATH: process.env.PATH }, stdio: ["pipe", "pipe", "pipe"] },
      );
      let keluar = "";
      let galat = "";
      anak.stdout.on("data", (c) => (keluar += c));
      anak.stderr.on("data", (c) => (galat += c));
      const tamat = new Promise<number | null>((r) => anak.on("close", r));
      anak.stdin.write(rpc(1, "initialize", {}));
      await tungguHingga(() => keluar.includes('"seneschal-jembatan"'), 15_000);
      anak.stdin.end();
      expect(await tamat).toBe(0);
      expect(galat).toBe("");
      expect(JSON.parse(keluar.trim()).id).toBe(1);
    }, 30_000);

    it("tanpa argumen/env → kode PAKAI tanpa menyentuh jaringan", async () => {
      const anak = spawn(process.execPath, bin, {
        cwd: PAKET,
        env: { PATH: process.env.PATH },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let galat = "";
      anak.stderr.on("data", (c) => (galat += c));
      const kode = await new Promise<number | null>((r) => anak.on("close", r));
      expect(kode).toBe(KELUAR.PAKAI);
      expect(JSON.parse(galat)).toEqual({ shim: "PAKAI" });
    }, 30_000);

    it("ambilArgumen: argumen mengalahkan env; tak lengkap → null", () => {
      const env = { SENESCHAL_JEMBATAN_SOCKET: "/e/s", SENESCHAL_JEMBATAN_KAP: "/e/k" };
      expect(ambilArgumen([], env)).toEqual({ socketPath: "/e/s", berkasKap: "/e/k" });
      expect(ambilArgumen(["--socket", "/a/s", "--kap-file", "/a/k"], env)).toEqual({
        socketPath: "/a/s",
        berkasKap: "/a/k",
      });
      expect(ambilArgumen(["--socket", "/a/s"], {})).toBeNull();
      expect(ambilArgumen([], {})).toBeNull();
      expect(ambilArgumen(["--socket"], { SENESCHAL_JEMBATAN_KAP: "/e/k" })).toBeNull();
    });
  });

  describe("shim: galat jabat tangan tanpa membocorkan kapabilitas", () => {
    it("kapabilitas salah → DITOLAK (5) hanya dengan kode tetap; token tak tercetak", async () => {
      t = await siap();
      const salah = join(t.akar, "salah");
      writeFileSync(salah, `${TOKEN_LAIN}\n`);
      const { out, err, hasil } = jalankan(t, { berkasKap: salah });
      expect(await hasil).toBe(KELUAR.DITOLAK);
      expect(err.baris()).toEqual([{ shim: "DITOLAK", kode: "KAP_TIDAK_SAH" }]);
      expect(err.w.teks + out.w.teks).not.toContain(TOKEN_LAIN);
      expect(err.w.teks + out.w.teks).not.toContain(t.token);
      expect(out.w.teks).toBe("");
    });

    it("peer salah → DITOLAK (5) PEER_DITOLAK, tanpa retry", async () => {
      t = await siap({ peer: new PeerPalsu({ uid: UID + 5, pid: 1, cgroup: CGROUP_P1 }) });
      const { err, hasil } = jalankan(t);
      expect(await hasil).toBe(KELUAR.DITOLAK);
      expect(err.baris()).toEqual([{ shim: "DITOLAK", kode: "PEER_DITOLAK" }]);
    });

    it.each([
      ['{"ok":false}'],
      ['{"ok":"true"}'],
      ['{"ok":1}'],
      ["{}"],
      ["[]"],
      ["null"],
      ["bukan json"],
    ])(
      "balasan jabat tangan %s (bukan ok:true) → PROTOKOL (6), tak ada yang diteruskan",
      async (balasan) => {
        const d = dirSementara();
        const sockPath = join(d, "palsu.sock");
        const kap = join(d, "kap");
        writeFileSync(kap, TOKEN_LAIN);
        const diterima: string[] = [];
        const srv = createServer((s) => {
          s.on("error", () => {});
          let pertama = true;
          s.on("data", (c) => {
            if (pertama) s.write(`${balasan}\n{"sisa":1}\n`);
            else diterima.push(String(c));
            pertama = false;
          });
        });
        await new Promise<void>((r) => srv.listen(sockPath, r));
        const stdin = new PassThrough();
        const out = penampung();
        const err = penampung();
        const hasil = jalankanShim({
          socketPath: sockPath,
          berkasKap: kap,
          stdin,
          stdout: out.s,
          stderr: err.s,
        });
        stdin.write('{"rahasia":1}\n');
        expect(await hasil).toBe(KELUAR.PROTOKOL);
        expect(out.w.teks).toBe("");
        expect(diterima).toEqual([]);
        srv.close();
      },
    );

    it("berkas kapabilitas berupa FIFO yang berisi token sah ditolak (bukan berkas biasa) → KAP (3)", async () => {
      t = await siap();
      const d = dirSementara();
      const fifo = join(d, "fifo");
      execFileSync("mkfifo", [fifo]);
      const fd = openSync(fifo, constants.O_RDWR); // pembaca+penulis sekaligus: tak memblok
      writeSync(fd, `${TOKEN_LAIN}\n`);
      try {
        const { out, err, hasil } = jalankan(t, { berkasKap: fifo });
        expect(await hasil).toBe(KELUAR.KAP);
        expect(err.baris()).toEqual([{ shim: "KAP" }]);
        expect(out.w.teks).toBe("");
      } finally {
        closeSync(fd);
      }
    });

    it.each([
      ["berkas tak ada", (d: string) => join(d, "tidak-ada")],
      ["bukan 64 hex", (d: string) => tulis(d, "rahasia-bukan-hex")],
      ["kosong", (d: string) => tulis(d, "")],
      ["terlalu besar", (d: string) => tulis(d, "a".repeat(5000))],
      [
        "direktori",
        (d: string) => {
          mkdirSync(join(d, "x"));
          return join(d, "x");
        },
      ],
      [
        "symlink",
        (d: string) => {
          writeFileSync(join(d, "asli"), TOKEN_LAIN);
          symlinkSync(join(d, "asli"), join(d, "tautan"));
          return join(d, "tautan");
        },
      ],
    ])("berkas kapabilitas %s → KAP (3), isi tak dicetak", async (_n, siapkan) => {
      t = await siap();
      const d = dirSementara();
      const { out, err, hasil } = jalankan(t, { berkasKap: siapkan(d) });
      expect(await hasil).toBe(KELUAR.KAP);
      expect(err.baris()).toEqual([{ shim: "KAP" }]);
      expect(err.w.teks + out.w.teks).not.toMatch(/rahasia|abab|aaaa/);
      expect(t.panggilan).toEqual([]);
    });
  });

  describe("shim: retry dengan backoff", () => {
    it("socket belum ada lalu muncul → tersambung", async () => {
      t = await siap();
      await t.server.henti(); // socket hilang
      const { stdin, out, hasil } = jalankan(t, { totalRetryMs: 5000 });
      stdin.write(rpc(1, "ping"));
      await new Promise((r) => setTimeout(r, 300));
      await t.server.mulai();
      expect((await out.tunggu(1))[0].id).toBe(1);
      stdin.end();
      expect(await hasil).toBe(KELUAR.OK);
    });

    it("ECONNRESET/putus sebelum jawaban dicoba ulang sampai berhasil", async () => {
      const d = dirSementara();
      const sockPath = join(d, "palsu.sock");
      const kap = join(d, "kap");
      writeFileSync(kap, TOKEN_LAIN);
      let koneksi = 0;
      const srv = createServer((s) => {
        s.on("error", () => {});
        if (++koneksi < 3) return s.destroy();
        s.once("data", () => {
          s.write('{"ok":true}\n');
          s.on("data", (c) => s.write(c));
        });
      });
      await new Promise<void>((r) => srv.listen(sockPath, r));
      const stdin = new PassThrough();
      const out = penampung();
      const hasil = jalankanShim({
        socketPath: sockPath,
        berkasKap: kap,
        stdin,
        stdout: out.s,
        jedaAwalMs: 10,
      });
      stdin.write('{"halo":1}\n');
      expect((await out.tunggu(1))[0]).toEqual({ halo: 1 });
      expect(koneksi).toBe(3);
      stdin.end();
      expect(await hasil).toBe(KELUAR.OK);
      srv.close();
    });

    it("galat jabat tangan berbentuk aneh dari server tak dicetak (hanya kode huruf besar)", async () => {
      const d = dirSementara();
      const sockPath = join(d, "palsu.sock");
      const kap = join(d, "kap");
      writeFileSync(kap, TOKEN_LAIN);
      const srv = createServer((s) => {
        s.on("error", () => {});
        s.once("data", () => s.write('{"galat":"isi rahasia\\nstack http://127.0.0.1:7420"}\n'));
      });
      await new Promise<void>((r) => srv.listen(sockPath, r));
      const err = penampung();
      const hasil = jalankanShim({
        socketPath: sockPath,
        berkasKap: kap,
        stdin: new PassThrough(),
        stdout: penampung().s,
        stderr: err.s,
      });
      expect(await hasil).toBe(KELUAR.PROTOKOL);
      expect(err.baris()).toEqual([{ shim: "PROTOKOL" }]);
      expect(err.w.teks).not.toMatch(/rahasia|7420|stack/);
      srv.close();
    });

    it("server diam: satu percobaan dibatasi sisa waktu total, bukan jabatMs penuh", async () => {
      const d = dirSementara();
      const sockPath = join(d, "diam.sock");
      const kap = join(d, "kap");
      writeFileSync(kap, TOKEN_LAIN);
      const soket: import("node:net").Socket[] = [];
      const srv = createServer((s) => {
        s.on("error", () => {});
        soket.push(s); // menerima tapi tak pernah menjawab
      });
      await new Promise<void>((r) => srv.listen(sockPath, r));
      const mulai = Date.now();
      const hasil = jalankanShim({
        socketPath: sockPath,
        berkasKap: kap,
        stdin: new PassThrough(),
        stdout: penampung().s,
        totalRetryMs: 400,
        jedaAwalMs: 20,
        jabatMs: 10_000,
      });
      expect(await hasil).toBe(KELUAR.KONEK);
      expect(Date.now() - mulai).toBeLessThan(2000);
      for (const s of soket) s.destroy();
      srv.close();
    });

    it("menyerah setelah total waktu → KONEK (4) GAGAL_KONEK, tanpa menunggu lama", async () => {
      t = await siap();
      await t.server.henti();
      const mulai = Date.now();
      const { err, hasil } = jalankan(t, { totalRetryMs: 300, jedaAwalMs: 20 });
      expect(await hasil).toBe(KELUAR.KONEK);
      expect(Date.now() - mulai).toBeLessThan(2500);
      expect(err.baris()).toEqual([{ shim: "GAGAL_KONEK" }]);
    });
  });

  describe("shim: ketahanan", () => {
    it("server tak membaca: stdin dijeda (backpressure stdin→socket), lalu semua byte tiba setelah drain", async () => {
      const d = dirSementara();
      const sockPath = join(d, "lambat.sock");
      const kap = join(d, "kap");
      writeFileSync(kap, TOKEN_LAIN);
      let diterima = 0;
      let soket: import("node:net").Socket | undefined;
      const srv = createServer((s) => {
        s.on("error", () => {});
        s.once("data", () => {
          s.write('{"ok":true}\n');
          s.pause(); // server berhenti membaca: buffer kernel penuh → s.write shim mengembalikan false
          soket = s;
          s.on("data", (c: Buffer) => {
            diterima += c.length;
          });
        });
      });
      await new Promise<void>((r) => srv.listen(sockPath, r));
      const stdin = new PassThrough({ highWaterMark: 64 * 1024 });
      const hasil = jalankanShim({
        socketPath: sockPath,
        berkasKap: kap,
        stdin,
        stdout: penampung().s,
      });
      await tungguHingga(() => soket !== undefined, 5000);
      const baris = `${"x".repeat(32 * 1024 - 1)}\n`;
      const N = 512; // 16 MiB, jauh di atas buffer socket kernel
      for (let i = 0; i < N; i++) stdin.write(baris);
      await new Promise((r) => setTimeout(r, 300));
      // Shim berhenti mengonsumsi stdin: sisa tertahan di stdin, bukan di buffer tulis socket tak terbatas.
      expect(stdin.isPaused()).toBe(true);
      expect(stdin.readableLength + stdin.writableLength).toBeGreaterThan(8 * 1024 * 1024);
      expect(diterima).toBe(0);
      soket?.resume();
      await tungguHingga(() => diterima >= N * baris.length, 15_000);
      expect(diterima).toBe(N * baris.length);
      stdin.end();
      soket?.end();
      expect(await hasil).toBe(KELUAR.OK);
      srv.close();
    }, 30_000);

    it("server memutus (kapabilitas dicabut) → galat diteruskan lalu keluar PUTUS (7)", async () => {
      t = await siap();
      const { stdin, out, err, hasil } = jalankan(t);
      stdin.write(rpc(1, "ping"));
      await out.tunggu(1);
      t.registri.cabut(t.kap.id);
      stdin.write(rpc(2, "ping"));
      expect(await hasil).toBe(KELUAR.PUTUS);
      expect(out.baris()[1].error.message).toBe("KAP_TIDAK_SAH");
      expect(err.baris()).toEqual([{ shim: "SOKET_TUTUP" }]);
    });

    it("baris stdin raksasa → PROTOKOL (6), tak sampai ke server", async () => {
      t = await siap();
      const { stdin, err, hasil } = jalankan(t, { maksMasukByte: 1000 });
      stdin.write(`${"a".repeat(5000)}\n`);
      expect(await hasil).toBe(KELUAR.PROTOKOL);
      expect(err.baris()).toEqual([{ shim: "BARIS_STDIN_TERLALU_BESAR" }]);
      expect(t.panggilan).toEqual([]);
    });

    it("baris stdin tanpa newline yang terus bertambah juga dibatasi", async () => {
      t = await siap();
      const { stdin, hasil } = jalankan(t, { maksMasukByte: 1000 });
      for (let i = 0; i < 20; i++) stdin.write("b".repeat(100));
      expect(await hasil).toBe(KELUAR.PROTOKOL);
    });

    it("baris server raksasa → PROTOKOL (6)", async () => {
      t = await siap();
      const { stdin, err, hasil } = jalankan(t, { maksKeluarByte: 200 });
      stdin.write(rpc(1, "tools/list"));
      expect(await hasil).toBe(KELUAR.PROTOKOL);
      expect(err.baris()).toEqual([{ shim: "BARIS_SERVER_TERLALU_BESAR" }]);
    });

    it("keepalive menjaga sesi idle tetap hidup melewati idle server", async () => {
      t = await siap({ batas: { idleMs: 300 } });
      const { stdin, out, hasil } = jalankan(t, { keepaliveMs: 100 });
      stdin.write(rpc(1, "ping"));
      await out.tunggu(1);
      await new Promise((r) => setTimeout(r, 900)); // 3× idle server
      stdin.write(rpc(2, "ping"));
      expect((await out.tunggu(2))[1].id).toBe(2);
      expect(out.baris()).toHaveLength(2); // keepalive tak menghasilkan balasan
      stdin.end();
      expect(await hasil).toBe(KELUAR.OK);
    });

    it("klien stdout lambat: shim berhenti membaca socket (tanpa buffer tak terbatas), lalu menuntaskan semuanya", async () => {
      t = await siap({
        laju: { pesanBurst: 10_000, pesanPerMenit: 600_000 },
        batas: { maksTulisByte: 4 * 1024 * 1024 },
      });
      const { stdin, out, hasil } = jalankan(t, {}, { tahan: true, hwm: 1024 });
      const N = 1500;
      let kirim = "";
      for (let i = 1; i <= N; i++) kirim += rpc(i, "tools/list");
      stdin.write(kirim);
      await new Promise((r) => setTimeout(r, 700));
      // ±2 MB jawaban dikirim server, tetapi stdout yang tak membaca hanya menampung ±satu potongan baca.
      expect(out.s.writableLength).toBeLessThan(200 * 1024);
      expect(out.baris().length).toBeLessThan(N);
      out.w.tahan = false;
      out.lepas();
      const semua = await out.tunggu(N);
      expect(semua.map((x) => x.id)).toEqual(Array.from({ length: N }, (_, i) => i + 1));
      stdin.end();
      expect(await hasil).toBe(KELUAR.OK);
    }, 30_000);
  });

  describe("J7: sisa sesudah jabat tangan", () => {
    /** Server palsu: membalas `ok` + `sisa` mentah dalam SATU potongan, lalu `lanjut` di potongan berikut. */
    async function serverPalsu(sisa: string, lanjut: string) {
      const d = dirSementara();
      const sockPath = join(d, "palsu.sock");
      const kap = join(d, "kap");
      writeFileSync(kap, TOKEN_LAIN);
      const soket: import("node:net").Socket[] = [];
      let terkirimLanjut = false;
      const srv = createServer((s) => {
        soket.push(s);
        s.on("error", () => {});
        s.once("data", () => {
          s.write(`{"ok":true}\n${sisa}`);
          setTimeout(() => {
            terkirimLanjut = s.write(lanjut) || true;
          }, 50);
        });
      });
      await new Promise<void>((r) => srv.listen(sockPath, r));
      return { sockPath, kap, srv, soket, terkirim: () => terkirimLanjut };
    }

    it("baris utuh DAN potongan baris tak lengkap di potongan jabat tangan tidak hilang", async () => {
      const p = await serverPalsu('{"a":1}\n{"b":', '2}\n{"c":3}\n');
      const stdin = new PassThrough();
      const out = penampung();
      const hasil = jalankanShim({
        socketPath: p.sockPath,
        berkasKap: p.kap,
        stdin,
        stdout: out.s,
      });
      expect(await out.tunggu(3)).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }]);
      stdin.end();
      for (const s of p.soket) s.end();
      expect(await hasil).toBe(KELUAR.OK);
      p.srv.close();
    });

    it("stdout penuh saat meneruskan sisa → soket tetap dijeda sampai drain (resume awal tak membatalkan)", async () => {
      const besar = `{"x":"${"y".repeat(4000)}"}\n`;
      const p = await serverPalsu(besar, '{"z":1}\n');
      const stdin = new PassThrough();
      const out = penampung({ tahan: true, hwm: 16 });
      const hasil = jalankanShim({
        socketPath: p.sockPath,
        berkasKap: p.kap,
        stdin,
        stdout: out.s,
      });
      await tungguHingga(() => out.w.teks.length > 0);
      await tungguHingga(() => p.terkirim());
      await new Promise((r) => setTimeout(r, 100));
      // Masih ditahan: baris kedua belum boleh sampai ke stdout (soket dijeda).
      expect(out.w.teks).toBe(besar);
      // #78 S1: baris kedua belum ditulis ke stdout (soket benar-benar dijeda), hanya baris pertama yang
      // tertahan di buffer stdout. Mutan `s.resume()` tanpa syarat membuat buffer memuat baris kedua juga.
      expect(out.s.writableLength).toBe(Buffer.byteLength(besar));
      out.lepas();
      expect((await out.tunggu(2))[1]).toEqual({ z: 1 });
      stdin.end();
      for (const s of p.soket) s.end();
      expect(await hasil).toBe(KELUAR.OK);
      p.srv.close();
    });
  });
});

describe("shim mandiri terpasang (S7, M5b)", () => {
  const kode = readFileSync(BERKAS_SHIM_DEPLOY, "utf8");
  it("hanya memuat modul node: (pola cek matriks-host 1c)", () => {
    const muat = [...kode.matchAll(/(from|import|require)[ (]*["']([^"']+)/g)].map((m) => m[2]);
    expect(muat.length).toBeGreaterThan(0);
    for (const m of muat) expect(m).toMatch(/^node:/);
  });
  it("konstanta bawaan sama dengan src: multiset literal angka kode (tanpa komentar) identik", () => {
    // Susulan #102: mutan konstanta di .cjs (batas baris, keepalive, backoff, ukuran kap) dulu lolos suite
    // perilaku. Semua literal angka kode TS shim+baris+bin dibandingkan dengan .cjs; satu-satunya selisih
    // yang sah: NL = Buffer.from([10]) (TS memakai string "\\n").
    const bersih = (t: string) =>
      t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'])\/\/.*$/gm, "$1");
    const angka = (t: string) => {
      const m = new Map<string, number>();
      for (const x of bersih(t).match(/\b\d[\d_]*\b/g) ?? []) {
        const k = x.replaceAll("_", "");
        m.set(k, (m.get(k) ?? 0) + 1);
      }
      return m;
    };
    const ts = ["src/jembatan/shim.ts", "src/jembatan/baris.ts", "src/bin/seneschal-mcp-shim.ts"]
      .map((f) => readFileSync(join(PAKET, f), "utf8"))
      .join("\n");
    const a = angka(ts);
    const b = angka(kode);
    a.set("10", (a.get("10") ?? 0) + 1);
    expect(Object.fromEntries([...b].sort())).toEqual(Object.fromEntries([...a].sort()));
    // Nilai yang dijanjikan (dokumentasi + penjaga terhadap mutan yang sama di kedua berkas).
    for (const pola of [
      "o.maksMasukByte ?? 64 * 1024",
      "o.maksKeluarByte ?? 1024 * 1024",
      "new PemotongBaris(4096)",
      "st.size > 256",
      "n > 256",
      "o.keepaliveMs ?? 45_000",
      "Math.min(jeda * 2, 1000)",
      "o.totalRetryMs ?? 4000",
      "o.jedaAwalMs ?? 50",
      "o.jabatMs ?? 4000",
    ]) {
      expect(kode, pola).toContain(pola);
      expect(ts, pola).toContain(pola);
    }
  });

  it("kode keluar dan API sama dengan src", () => {
    const d = IMPL[1] as ApiShim;
    expect({ ...d.KELUAR }).toEqual({ ...SRC.KELUAR });
    expect(Object.isFrozen(d.KELUAR)).toBe(true);
  });
  it("berkas tanpa ekstensi (seperti terpasang) dijalankan sebagai CommonJS: PAKAI tanpa argumen", async () => {
    const akar = dirSementara(); // dihapus afterEach (bersihkanSemua)
    const bin = join(akar, "seneschal-mcp-shim");
    writeFileSync(bin, kode, { mode: 0o755 });
    const anak = spawn(process.execPath, [bin], {
      cwd: akar,
      env: { PATH: process.env.PATH },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let galat = "";
    anak.stderr.on("data", (c) => (galat += c));
    const k = await new Promise<number | null>((r) => anak.on("close", r));
    expect(k).toBe(SRC.KELUAR.PAKAI);
    expect(JSON.parse(galat)).toEqual({ shim: "PAKAI" });
  });
  it("mode git 100755 (dipasang install -m 0755, tetapi berkas repo juga harus bisa dieksekusi)", () => {
    const m = execFileSync("git", ["ls-files", "-s", "deploy/lib/seneschal-mcp-shim.cjs"], {
      cwd: join(PAKET, "../.."),
      encoding: "utf8",
    });
    expect(m.split(" ")[0]).toBe("100755");
  });

  it("shebang /usr/bin/node; diimpor sebagai modul tidak menjalankan utama", () => {
    expect(kode.startsWith("#!/usr/bin/node\n")).toBe(true);
    expect(kode).toContain("if (require.main === module) void utama();");
  });
});
