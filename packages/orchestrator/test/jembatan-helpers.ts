import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type BatasJembatan,
  type BatasLaju,
  type InfoPeer,
  type KlienLedger,
  type PemeriksaPeer,
  RegistriKapabilitas,
  ServerJembatan,
} from "../src/index.js";

export const UID = 2001;

const dirDibuat: string[] = [];
const penutup: (() => Promise<void>)[] = [];

/** Direktori sementara yang dijamin dihapus oleh `bersihkanSemua()` (dipanggil di afterEach). */
export function dirSementara(): string {
  const d = mkdtempSync(join(tmpdir(), "seneschal-jb-"));
  dirDibuat.push(d);
  return d;
}

/** Tutup semua server `siap()` (juga yang ditimpa tes) dan hapus semua direktori sementara. */
export async function bersihkanSemua(): Promise<void> {
  for (const p of penutup.splice(0)) await p();
  for (const d of dirDibuat.splice(0)) rmSync(d, { recursive: true, force: true });
}
export const CGROUP_P1 = "0::/seneschal.slice/seneschal-kotak-p1@s1.service\n";

/** Pemeriksa palsu: mengembalikan `info` yang diatur tes (stand-in SO_PEERCRED + cgroup). */
export class PeerPalsu implements PemeriksaPeer {
  /** Jawaban sekali pakai per koneksi (urutan terima), sebelum kembali ke `info`. */
  antri: (InfoPeer | null)[] = [];
  /** Jumlah panggilan `periksa` (untuk menyelaraskan tes dengan urutan terima server). */
  dipanggil = 0;
  constructor(public info: InfoPeer | null = { uid: UID, pid: 4242, cgroup: CGROUP_P1 }) {}
  async periksa() {
    this.dipanggil++;
    return this.antri.length ? (this.antri.shift() ?? null) : this.info;
  }
}

/** Tunggu sampai `kondisi` benar (tanpa bergantung pada waktu tetap). */
export async function tungguHingga(kondisi: () => boolean, maksMs = 3000) {
  for (const akhir = Date.now() + maksMs; Date.now() < akhir && !kondisi(); )
    await new Promise((r) => setTimeout(r, 10));
  return kondisi();
}

export interface Panggilan {
  metode: string;
  args: unknown[];
}

/** Klien ledger palsu: mencatat panggilan; tak menyentuh Cairn mana pun. */
export function ledgerPalsu(gagal = false, besar = false) {
  const panggilan: Panggilan[] = [];
  const cat =
    (metode: string, nilai: (...a: never[]) => unknown) =>
    async (...args: unknown[]) => {
      panggilan.push({ metode, args });
      if (gagal) throw new Error("http://127.0.0.1:7420/ledger rahasia stack");
      return nilai(...(args as never[]));
    };
  const ledger: KlienLedger = {
    ambilTask: cat("ambilTask", () =>
      besar ? { id: "T-7", catatan: '"\\'.repeat(1_000_000) } : { id: "T-7", status: "build" },
    ) as KlienLedger["ambilTask"],
    daftarApproval: cat("daftarApproval", () =>
      besar
        ? Array.from({ length: 5000 }, (_, i) => ({
            id: `APR-${i}`,
            task: "T-7",
            kartu: "x".repeat(1000),
          }))
        : [
            { id: "APR-1", task: "T-7" },
            { id: "APR-2", task: "T-8" },
            { id: "APR-3", task: null },
          ],
    ) as KlienLedger["daftarApproval"],
    ambilDigest: cat("ambilDigest", () =>
      besar ? { project: "PRJ-1", teks: "y".repeat(5_000_000) } : { project: "PRJ-1" },
    ) as KlienLedger["ambilDigest"],
    buatPending: cat("buatPending", () => ({ id: "PND-1" })) as KlienLedger["buatPending"],
  };
  return { ledger, panggilan };
}

/** Klien JSON-per-baris untuk menguji server. */
export class Klien {
  private buf = "";
  private antri: (unknown | null)[] = [];
  private tunggu: ((v: unknown | null) => void)[] = [];
  tertutup = false;
  /** Panjang baris terbesar yang diterima (byte), untuk menguji batas balasan. */
  maksBaris = 0;
  private constructor(readonly s: Socket) {
    s.setEncoding("utf8");
    s.on("data", (d: string) => {
      this.buf += d;
      for (let i = this.buf.indexOf("\n"); i >= 0; i = this.buf.indexOf("\n")) {
        this.maksBaris = Math.max(this.maksBaris, Buffer.byteLength(this.buf.slice(0, i)));
        this.dorong(JSON.parse(this.buf.slice(0, i)));
        this.buf = this.buf.slice(i + 1);
      }
    });
    s.on("error", () => {});
    s.on("close", () => {
      this.tertutup = true;
      this.dorong(null);
    });
  }
  private dorong(v: unknown | null) {
    const t = this.tunggu.shift();
    if (t) t(v);
    else this.antri.push(v);
  }
  static hubung(path: string): Promise<Klien> {
    return new Promise((ok, gagal) => {
      const s = connect(path);
      s.once("error", gagal);
      s.once("connect", () => ok(new Klien(s)));
    });
  }
  kirim(x: unknown) {
    this.s.write(typeof x === "string" ? x : `${JSON.stringify(x)}\n`);
  }
  /** Baris berikut sebagai objek; `null` bila koneksi ditutup server. */
  // biome-ignore lint/suspicious/noExplicitAny: bentuk balasan dicek tes
  baca(): Promise<any> {
    if (this.antri.length) return Promise.resolve(this.antri.shift());
    return Promise.race([
      new Promise((ok) => this.tunggu.push(ok)),
      new Promise((_, gagal) => setTimeout(() => gagal(new Error("tak ada balasan")), 3000)),
    ]);
  }
  async rpc(method: string, params?: unknown, id: number | string = 1) {
    this.kirim({ jsonrpc: "2.0", id, method, params });
    return this.baca();
  }
  /** Panggil tool; kembalikan {isError, data} dari teks JSON. */
  async tool(name: string, args?: unknown) {
    const r = await this.rpc("tools/call", { name, arguments: args });
    const hasil = r.result as { isError: boolean; content: { text: string }[] };
    return { isError: hasil.isError, data: JSON.parse(hasil.content[0]?.text ?? "null") };
  }
  tutup() {
    this.s.destroy();
  }
}

export interface OpsiUji {
  peer?: PemeriksaPeer | "bawaan";
  awalanCgroup?: string;
  batas?: Partial<BatasJembatan>;
  laju?: Partial<BatasLaju>;
  ttlMs?: number;
  ledgerGagal?: boolean;
  ledgerBesar?: boolean;
}

/** Server + registri + satu kapabilitas (slot p1, sesi s1, T-7, PRJ-1) di direktori sementara. */
export async function siap(o: OpsiUji = {}) {
  const akar = dirSementara();
  const dirSpool = join(akar, "masuk");
  mkdirSync(dirSpool, { mode: 0o700 });
  const jam = { t: 1_000_000 };
  const registri = new RegistriKapabilitas(() => jam.t, o.awalanCgroup);
  const kap = registri.terbitkan({
    dirSpool,
    slot: "p1",
    sesi: "s1",
    uid: UID,
    task: "T-7",
    project: "PRJ-1",
    ttlMs: o.ttlMs ?? 60_000,
    laju: o.laju,
  });
  const token = readFileSync(kap.path, "utf8").trim();
  const peer = o.peer === "bawaan" ? undefined : (o.peer ?? new PeerPalsu());
  const { ledger, panggilan } = ledgerPalsu(o.ledgerGagal, o.ledgerBesar);
  const socketPath = join(akar, "j.sock");
  const log: Record<string, unknown>[] = [];
  const server = new ServerJembatan({
    socketPath,
    registri,
    ledger,
    peer,
    batas: o.batas,
    catat: (k) => log.push(k),
  });
  await server.mulai();
  const klien: Klien[] = [];
  /** Hubung + jabat tangan; kembalikan klien dan balasan jabat tangan. */
  const hubung = async (tokenPakai: string | undefined = token) => {
    const k = await Klien.hubung(socketPath);
    klien.push(k);
    k.kirim({ kap: tokenPakai });
    return { k, jawab: await k.baca() };
  };
  const bersih = async () => {
    for (const k of klien) k.tutup();
    await server.henti();
  };
  penutup.push(bersih);
  return {
    akar,
    dirSpool,
    jam,
    registri,
    server,
    kap,
    token,
    peer,
    ledger,
    panggilan,
    log,
    socketPath,
    hubung,
    bersih,
  };
}
