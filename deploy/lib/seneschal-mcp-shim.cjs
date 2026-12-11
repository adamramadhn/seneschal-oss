#!/usr/bin/node
"use strict";
// Shim MCP jembatan Seneschal (S7, M5b). Dipasang root sebagai /usr/local/lib/seneschal/bin/seneschal-mcp-shim
// (0755, seluruh jalur milik root tanpa tulis g/o); dijalankan Claude Code di dalam sesi sebagai server MCP
// stdio: meneruskan JSON-RPC per baris ke socket jembatan daemon (/run/seneschal/jembatan/<slot>/sock).
// Tak tepercaya: penegakan (kapabilitas, peer, laju) ada di server jembatan.
//
// MANDIRI: berkas tunggal CommonJS, hanya `require("node:…")` (S7: tak memuat modul dari jalur milik
// `seneschal`; matriks-host memeriksanya). CommonJS karena berkas terpasang tanpa ekstensi dan tanpa
// package.json: Node memperlakukannya CommonJS tanpa deteksi sintaks. Isinya terjemahan JS dari
// packages/orchestrator/src/jembatan/{shim,baris}.ts + src/bin/seneschal-mcp-shim.ts; test/shim.test.ts
// menjalankan seluruh suite shim terhadap KEDUA implementasi, jadi perilaku keduanya wajib sama.
const { closeSync, constants, fstatSync, openSync, readSync } = require("node:fs");
const { connect } = require("node:net");

/** Pemotong baris berbatas (salinan src/jembatan/baris.ts). */
class PemotongBaris {
  constructor(maks) {
    this.maks = maks;
    this.acc = Buffer.alloc(0);
    this.panjang = 0;
    this.rusak = false;
  }

  get kapasitas() {
    return this.acc.length;
  }

  tambah(c, mulai, akhir) {
    const perlu = this.panjang + (akhir - mulai);
    if (perlu > this.maks) return false;
    if (perlu > this.acc.length) {
      const baru = Buffer.allocUnsafe(
        Math.min(Math.max(perlu, this.acc.length * 2, 64), this.maks + 1),
      );
      this.acc.copy(baru, 0, 0, this.panjang);
      this.acc = baru;
    }
    c.copy(this.acc, this.panjang, mulai, akhir);
    this.panjang = perlu;
    return true;
  }

  masuk(c) {
    const baris = [];
    if (this.rusak) return { baris, raksasa: true };
    const lewatBatas = () => {
      this.rusak = true;
      return { baris, raksasa: true };
    };
    for (let mulai = 0; mulai < c.length; ) {
      const i = c.indexOf(10, mulai);
      const akhir = i < 0 ? c.length : i;
      if (this.panjang === 0 && i >= 0) {
        if (akhir - mulai > this.maks) return lewatBatas();
        baris.push(c.subarray(mulai, akhir));
      } else {
        if (!this.tambah(c, mulai, akhir)) return lewatBatas();
        if (i < 0) break;
        baris.push(Buffer.from(this.acc.subarray(0, this.panjang)));
        this.panjang = 0;
      }
      mulai = i + 1;
    }
    return { baris, raksasa: false };
  }
}

/** Kode keluar tetap shim. Stderr hanya memuat satu baris JSON `{"shim":KODE}`, tanpa isi kapabilitas. */
const KELUAR = Object.freeze({
  OK: 0,
  PAKAI: 2,
  KAP: 3,
  KONEK: 4,
  DITOLAK: 5,
  PROTOKOL: 6,
  PUTUS: 7,
});

class GalatShim extends Error {
  constructor(kode, ulang = false) {
    super(kode);
    this.kode = kode;
    this.ulang = ulang;
  }
}

const RE_KAP = /^[0-9a-f]{64}$/;
const ULANG = new Set(["EAGAIN", "ECONNRESET", "ECONNREFUSED", "ENOENT", "EPIPE", "ETIMEDOUT"]);
// Byte newline sebagai array (bukan string literal): pola cek impor matriks-host (S7) membaca `from(` + kutip.
const NL = Buffer.from([10]);
const KEEPALIVE = `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/keepalive" })}\n`;
const tidur = (ms) => new Promise((r) => setTimeout(r, ms));

/** Argumen `--socket`/`--kap-file`, lalu env `SENESCHAL_JEMBATAN_SOCKET`/`SENESCHAL_JEMBATAN_KAP`. */
function ambilArgumen(argv, env) {
  const nilai = (nama) => {
    const i = argv.indexOf(nama);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const socketPath = nilai("--socket") ?? env.SENESCHAL_JEMBATAN_SOCKET;
  const berkasKap = nilai("--kap-file") ?? env.SENESCHAL_JEMBATAN_KAP;
  return socketPath && berkasKap ? { socketPath, berkasKap } : null;
}

/** Baca kapabilitas: berkas biasa, tanpa symlink, ≤ 256 byte, 64 hex. Isinya tak pernah dicetak. */
function bacaKap(path) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 256) throw new Error();
    const buf = Buffer.alloc(257);
    const n = readSync(fd, buf, 0, 257, null);
    if (n > 256) throw new Error();
    const t = buf.subarray(0, n).toString("utf8").trim();
    if (!RE_KAP.test(t)) throw new Error();
    return t;
  } catch {
    throw new GalatShim("KAP");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Satu percobaan: sambung, jabat tangan, tunggu `{"ok":true}`. Sisa baris dikembalikan. */
function cobaSekali(o, token, batasMs) {
  return new Promise((selesai, gagal) => {
    const s = connect(o.socketPath);
    const potong = new PemotongBaris(4096);
    const tamat = (e, r) => {
      clearTimeout(t);
      s.removeAllListeners();
      s.on("error", () => {});
      if (e) {
        s.destroy();
        gagal(e);
      } else if (r) {
        s.pause();
        selesai(r);
      }
    };
    const t = setTimeout(() => tamat(new GalatShim("KONEK", true)), batasMs);
    s.on("error", (e) => tamat(new GalatShim("KONEK", ULANG.has(e.code ?? ""))));
    s.on("close", () => tamat(new GalatShim("KONEK", true)));
    s.on("connect", () => s.write(`${JSON.stringify({ kap: token })}\n`));
    s.on("data", (c) => {
      const { baris, raksasa } = potong.masuk(c);
      const [awal] = baris;
      if (raksasa || awal === undefined)
        return raksasa ? tamat(new GalatShim("PROTOKOL")) : undefined;
      let m = null;
      try {
        m = JSON.parse(awal.toString("utf8"));
      } catch {}
      // J7: semua byte sesudah baris `ok` diserahkan mentah ke pemotong keluaran.
      if (m?.ok === true) return tamat(null, { s, sisa: c.subarray(c.indexOf(10) + 1) });
      const kode =
        typeof m?.galat === "string" && /^[A-Z_]{1,40}$/.test(m.galat) ? m.galat : "PROTOKOL";
      if (kode !== "PROTOKOL") o.stderr?.write(`${JSON.stringify({ shim: "DITOLAK", kode })}\n`);
      tamat(new GalatShim(kode === "PROTOKOL" ? "PROTOKOL" : "DITOLAK"));
    });
  });
}

async function sambung(o, token) {
  const batas = Date.now() + (o.totalRetryMs ?? 4000);
  let jeda = o.jedaAwalMs ?? 50;
  for (;;) {
    try {
      const sisa = Math.max(1, batas - Date.now());
      return await cobaSekali(o, token, Math.min(o.jabatMs ?? 4000, sisa));
    } catch (e) {
      if (!(e instanceof GalatShim) || !e.ulang || Date.now() + jeda >= batas)
        throw e instanceof GalatShim ? e : new GalatShim("KONEK");
      await tidur(jeda);
      jeda = Math.min(jeda * 2, 1000);
    }
  }
}

/** Jembatan dua arah stdio ↔ socket. Mengembalikan kode keluar. Tak pernah buffer tanpa batas. */
async function jalankanShim(o) {
  const lapor = (kode) => o.stderr?.write(`${JSON.stringify({ shim: kode })}\n`);
  let sesi;
  try {
    sesi = await sambung(o, bacaKap(o.berkasKap));
  } catch (e) {
    const kode = e instanceof GalatShim ? e.kode : "KONEK";
    if (kode !== "DITOLAK") lapor(kode === "KONEK" ? "GAGAL_KONEK" : kode);
    return KELUAR[kode];
  }
  const { s, sisa } = sesi;
  const dariStdin = new PemotongBaris(o.maksMasukByte ?? 64 * 1024);
  const dariServer = new PemotongBaris(o.maksKeluarByte ?? 1024 * 1024);

  return new Promise((selesai) => {
    let stdinTamat = false;
    let usai = false;
    const ka = setInterval(() => {
      if (!s.writableNeedDrain && !usai) s.write(KEEPALIVE);
    }, o.keepaliveMs ?? 45_000);
    ka.unref();
    const akhiri = async (kode, ket) => {
      if (usai) return;
      usai = true;
      clearInterval(ka);
      if (ket) lapor(ket);
      s.destroy();
      o.stdin.pause();
      if (o.stdout.writableNeedDrain)
        await new Promise((r) => {
          o.stdout.once("drain", () => r());
          o.stdout.once("close", () => r());
          setTimeout(r, 2000).unref();
        });
      selesai(kode);
    };
    let tertahan = false;
    const keStdout = (baris) => {
      let penuh = false;
      for (const b of baris) if (!o.stdout.write(Buffer.concat([b, NL]))) penuh = true;
      if (penuh && !usai && !tertahan) {
        tertahan = true;
        s.pause();
        o.stdout.once("drain", () => {
          tertahan = false;
          if (!usai) s.resume();
        });
      }
    };
    const dariSoket = (c) => {
      const { baris, raksasa } = dariServer.masuk(c);
      keStdout(baris);
      if (raksasa) void akhiri(KELUAR.PROTOKOL, "BARIS_SERVER_TERLALU_BESAR");
    };
    dariSoket(sisa);
    s.on("data", dariSoket);
    s.on("error", () => {});
    s.on(
      "close",
      () =>
        void akhiri(stdinTamat ? KELUAR.OK : KELUAR.PUTUS, stdinTamat ? undefined : "SOKET_TUTUP"),
    );
    o.stdout.on("error", () => void akhiri(KELUAR.PUTUS, "STDOUT_TUTUP"));
    o.stdin.on("data", (c) => {
      const { baris, raksasa } = dariStdin.masuk(c);
      let penuh = false;
      for (const b of baris) if (!s.write(Buffer.concat([b, NL]))) penuh = true;
      if (raksasa) return void akhiri(KELUAR.PROTOKOL, "BARIS_STDIN_TERLALU_BESAR");
      if (penuh && !usai) {
        o.stdin.pause();
        s.once("drain", () => o.stdin.resume());
      }
    });
    const eof = () => {
      if (stdinTamat) return;
      stdinTamat = true;
      s.end();
      setTimeout(() => void akhiri(KELUAR.OK), 2000).unref();
    };
    o.stdin.on("end", eof);
    o.stdin.on("close", eof);
    o.stdin.on("error", eof);
    if (!tertahan && !usai) s.resume();
  });
}

async function utama() {
  const a = ambilArgumen(process.argv.slice(2), process.env);
  if (!a) {
    process.stderr.write(`${JSON.stringify({ shim: "PAKAI" })}\n`);
    process.exitCode = KELUAR.PAKAI;
    return;
  }
  process.exitCode = await jalankanShim({
    ...a,
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
  });
  process.stdin.destroy();
}

module.exports = { KELUAR, PemotongBaris, ambilArgumen, jalankanShim };
if (require.main === module) void utama();
