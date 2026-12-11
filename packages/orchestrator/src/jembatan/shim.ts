import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { connect, type Socket } from "node:net";
import type { Readable, Writable } from "node:stream";
import { PemotongBaris } from "./baris.js";

/** Kode keluar tetap shim. Stderr hanya memuat satu baris JSON `{"shim":KODE}`, tanpa isi kapabilitas. */
export const KELUAR = {
  OK: 0,
  PAKAI: 2,
  KAP: 3,
  KONEK: 4,
  DITOLAK: 5,
  PROTOKOL: 6,
  PUTUS: 7,
} as const;

export interface OpsiShim {
  socketPath: string;
  /** Berkas kapabilitas (64 hex) yang ditulis daemon ke spool masuk sesi. */
  berkasKap: string;
  stdin: Readable;
  stdout: Writable;
  stderr?: Writable;
  /** Baris maksimum stdin → server (bawaan 64 KiB = batas pesan server). */
  maksMasukByte?: number;
  /** Baris maksimum server → stdout (bawaan 1 MiB = batas tulis server). */
  maksKeluarByte?: number;
  /** Coba ulang jabat tangan: total waktu dan jeda awal (digandakan, maks 1 dtk). */
  totalRetryMs?: number;
  jedaAwalMs?: number;
  jabatMs?: number;
  /** Notifikasi kosong berkala agar server tak memutus sesi yang idle. */
  keepaliveMs?: number;
}

class GalatShim extends Error {
  constructor(
    readonly kode: keyof typeof KELUAR,
    readonly ulang = false,
  ) {
    super(kode);
  }
}

const RE_KAP = /^[0-9a-f]{64}$/;
const ULANG = new Set(["EAGAIN", "ECONNRESET", "ECONNREFUSED", "ENOENT", "EPIPE", "ETIMEDOUT"]);
const NL = Buffer.from("\n");
const KEEPALIVE = `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/keepalive" })}\n`;
const tidur = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Argumen `--socket`/`--kap-file`, lalu env `SENESCHAL_JEMBATAN_SOCKET`/`SENESCHAL_JEMBATAN_KAP`. */
export function ambilArgumen(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
) {
  const nilai = (nama: string) => {
    const i = argv.indexOf(nama);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const socketPath = nilai("--socket") ?? env.SENESCHAL_JEMBATAN_SOCKET;
  const berkasKap = nilai("--kap-file") ?? env.SENESCHAL_JEMBATAN_KAP;
  return socketPath && berkasKap ? { socketPath, berkasKap } : null;
}

/** Baca kapabilitas: berkas biasa, tanpa symlink, ≤ 256 byte, 64 hex. Isinya tak pernah dicetak. */
function bacaKap(path: string): string {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 256) throw new Error();
    // Tak bergantung pada `st.size` (0 untuk FIFO/procfs): baca sampai 257 byte; > 256 = ditolak.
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
function cobaSekali(
  o: OpsiShim,
  token: string,
  batasMs: number,
): Promise<{ s: Socket; sisa: Buffer }> {
  return new Promise((selesai, gagal) => {
    const s = connect(o.socketPath);
    const potong = new PemotongBaris(4096);
    const tamat = (e: GalatShim | null, r?: { s: Socket; sisa: Buffer }) => {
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
    s.on("error", (e: NodeJS.ErrnoException) =>
      tamat(new GalatShim("KONEK", ULANG.has(e.code ?? ""))),
    );
    s.on("close", () => tamat(new GalatShim("KONEK", true))); // putus sebelum jawaban
    s.on("connect", () => s.write(`${JSON.stringify({ kap: token })}\n`));
    s.on("data", (c: Buffer) => {
      const { baris, raksasa } = potong.masuk(c);
      const [awal] = baris;
      if (raksasa || awal === undefined)
        return raksasa ? tamat(new GalatShim("PROTOKOL")) : undefined;
      let m: { ok?: unknown; galat?: unknown } | null = null;
      try {
        m = JSON.parse(awal.toString("utf8"));
      } catch {}
      // J7: SEMUA byte sesudah baris `ok` di potongan ini (baris utuh DAN potongan baris yang belum
      // lengkap) diserahkan mentah ke pemotong keluaran shim; dulu potongan tak lengkap hilang.
      if (m?.ok === true) return tamat(null, { s, sisa: c.subarray(c.indexOf(10) + 1) });
      // Galat server berupa kode tetap; apa pun selain itu tak dicetak.
      const kode =
        typeof m?.galat === "string" && /^[A-Z_]{1,40}$/.test(m.galat) ? m.galat : "PROTOKOL";
      if (kode !== "PROTOKOL") o.stderr?.write(`${JSON.stringify({ shim: "DITOLAK", kode })}\n`);
      tamat(new GalatShim(kode === "PROTOKOL" ? "PROTOKOL" : "DITOLAK"));
    });
  });
}

async function sambung(o: OpsiShim, token: string) {
  const batas = Date.now() + (o.totalRetryMs ?? 4000);
  let jeda = o.jedaAwalMs ?? 50;
  for (;;) {
    try {
      // Satu percobaan tak boleh melewati sisa waktu total.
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
export async function jalankanShim(o: OpsiShim): Promise<number> {
  const lapor = (kode: string) => o.stderr?.write(`${JSON.stringify({ shim: kode })}\n`);
  let sesi: { s: Socket; sisa: Buffer };
  try {
    sesi = await sambung(o, bacaKap(o.berkasKap));
  } catch (e) {
    const kode = e instanceof GalatShim ? e.kode : "KONEK";
    // Galat jabat tangan dari server sudah dilaporkan beserta kodenya.
    if (kode !== "DITOLAK") lapor(kode === "KONEK" ? "GAGAL_KONEK" : kode);
    return KELUAR[kode];
  }
  const { s, sisa } = sesi;
  const dariStdin = new PemotongBaris(o.maksMasukByte ?? 64 * 1024);
  const dariServer = new PemotongBaris(o.maksKeluarByte ?? 1024 * 1024);

  return new Promise<number>((selesai) => {
    let stdinTamat = false;
    let usai = false;
    const ka = setInterval(() => {
      if (!s.writableNeedDrain && !usai) s.write(KEEPALIVE);
    }, o.keepaliveMs ?? 45_000);
    ka.unref();
    const akhiri = async (kode: number, ket?: string) => {
      if (usai) return;
      usai = true;
      clearInterval(ka);
      if (ket) lapor(ket);
      s.destroy();
      o.stdin.pause();
      // Beri stdout kesempatan menguras (klien lambat) sebelum proses berhenti.
      if (o.stdout.writableNeedDrain)
        await new Promise<void>((r) => {
          o.stdout.once("drain", () => r());
          o.stdout.once("close", () => r());
          setTimeout(r, 2000).unref();
        });
      selesai(kode);
    };
    // J7: satu penanda jeda backpressure; `s.resume()` hanya lewat `drain` stdout (tak dibatalkan
    // oleh resume awal sesudah sisa jabat tangan diteruskan).
    let tertahan = false;
    const keStdout = (baris: Buffer[]) => {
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
    const dariSoket = (c: Buffer) => {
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
    o.stdin.on("data", (c: Buffer) => {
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
      s.end(); // tutup sisi tulis; sisa jawaban server masih diteruskan sampai socket tutup
      setTimeout(() => void akhiri(KELUAR.OK), 2000).unref();
    };
    o.stdin.on("end", eof);
    o.stdin.on("close", eof);
    o.stdin.on("error", eof);
    if (!tertahan && !usai) s.resume();
  });
}
