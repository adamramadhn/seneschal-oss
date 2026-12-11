import { chmodSync, lstatSync, unlinkSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { PemotongBaris } from "./baris.js";
import { GalatJembatan, type KodeJembatan } from "./galat.js";
import { type Kapabilitas, kapMilikSlot, type RegistriKapabilitas } from "./kapabilitas.js";
import { bentukPeer, type InfoPeer, type PemeriksaPeer, PemeriksaTolakSemua } from "./peer.js";
import { type Catat, daftarTool, type KlienLedger, panggilTool } from "./tool.js";

export interface BatasJembatan {
  /**
   * Batas fd total (Node menutup kelebihannya). Koneksi pra-`periksa` hanya memakai satu fd dan
   * yang ditolak langsung dihancurkan (`finish`), jadi batas ini harus jauh di atas laju serangan
   * yang masih bisa ditahan; ia bukan penahan per-peer (itu `maksKoneksiPerKap`).
   */
  maksKoneksi: number;
  /** Dihitung sejak peer terbukti pemilik kapabilitas, SEBELUM jabat tangan. */
  maksKoneksiPerKap: number;
  /** Ukuran maksimum satu pesan (satu baris), dalam byte. */
  maksPesanByte: number;
  /** Idle sesudah jabat tangan. */
  idleMs: number;
  /** Batas MUTLAK sejak koneksi diterima sampai jabat tangan selesai (termasuk `periksa`). */
  jabatMs: number;
  /** Sesudah `end()`: `destroy()` bila klien half-open tak menutup. */
  tutupMs: number;
  /** Buffer tulis maksimum; lewat ini koneksi dihancurkan. Di bawahnya, baca dijeda sampai `drain`. */
  maksTulisByte: number;
  /** Interval sapuan kapabilitas kedaluwarsa (pemutusan aktif, review #78); koneksinya diputus. */
  sapuMs: number;
}
export const BATAS_JEMBATAN_BAWAAN: BatasJembatan = {
  maksKoneksi: 256,
  maksKoneksiPerKap: 4,
  maksPesanByte: 64 * 1024,
  idleMs: 120_000,
  jabatMs: 3000,
  tutupMs: 1000,
  maksTulisByte: 1024 * 1024,
  sapuMs: 5000,
};

export interface OpsiJembatan {
  socketPath: string;
  /**
   * S1 #112: server milik satu slot (J4: socket per slot) → hanya kapabilitas unit kotak slot ini yang
   * diterima (kapabilitas p1 di socket p2 = `PEER_DITOLAK`). Tanpa = semua slot (tes/kompatibel).
   */
  slot?: string;
  /** Produksi: grup `seneschal-agent` (dipasang MS1a). */
  modeSocket?: number;
  registri: RegistriKapabilitas;
  ledger: KlienLedger;
  /** Bawaan: tolak semua (default-deny) sampai pemeriksa produksi dipasang. */
  peer?: PemeriksaPeer;
  batas?: Partial<BatasJembatan>;
  catat?: Catat;
}

const VERSI_MCP = ["2024-11-05", "2025-03-26", "2025-06-18"];
const baris = (x: unknown) => `${JSON.stringify(x)}\n`;
const rpcGalat = (id: unknown, code: number, message: string) =>
  baris({ jsonrpc: "2.0", id, error: { code, message } });
const isiTeks = (data: unknown, isError: boolean) => ({
  content: [{ type: "text", text: JSON.stringify(data) }],
  isError,
});

/** Baris lebih besar dari ini tak di-parse untuk balasan galat laju (larik bersarang 8 KiB ≈ 340 µs; 2 KiB ≈ 85 µs). */
const MAKS_PARSE_ID = 2 * 1024;

/**
 * `id` untuk balasan galat laju. Baris besar tak di-parse (laju ada agar biaya parse tak jadi
 * celah): `id: null`. Tanpa `id` = notifikasi → tak dibalas.
 */
function idBalasan(b: Buffer): { balas: boolean; id: string | number | null } {
  if (b.length > MAKS_PARSE_ID) return { balas: true, id: null };
  try {
    const m = JSON.parse(b.toString("utf8")) as Record<string, unknown> | null;
    if (typeof m !== "object" || m === null || Array.isArray(m)) return { balas: true, id: null };
    if (!Object.hasOwn(m, "id")) return { balas: typeof m.method !== "string", id: null };
    const id = m.id;
    const sah = typeof id === "number" || (typeof id === "string" && id.length <= 128);
    return { balas: true, id: sah ? (id as string | number) : null };
  } catch {
    return { balas: true, id: null };
  }
}

/**
 * Server jembatan: unix socket, JSON per baris. Baris pertama = jabat tangan `{"kap":"<token>"}`
 * (dijawab `{"ok":true}` atau `{"galat":KODE}` lalu tutup); sesudahnya JSON-RPC 2.0 MCP
 * (`initialize`, `ping`, `tools/list`, `tools/call`). Seluruh penegakan ada di sini.
 */
export class ServerJembatan {
  private readonly srv: Server;
  private readonly soket = new Set<Socket>();
  private readonly perKap = new Map<string, number>();
  /**
   * J2: soket → OBJEK kapabilitas pemilik (sesudah peer terbukti), untuk pemutusan aktif saat dicabut.
   * Objek, bukan id (catatan #93): kapabilitas baru ber-id sama (unit sama, sesi diterbitkan ulang) tak
   * membuat koneksi milik kapabilitas lama dianggap sah.
   */
  private readonly soketKap = new Map<Socket, Kapabilitas>();
  private sapu: NodeJS.Timeout | undefined;
  private readonly batas: BatasJembatan;
  private readonly peer: PemeriksaPeer;
  private readonly catat: Catat;
  private puncakTulis = 0;

  constructor(private readonly o: OpsiJembatan) {
    this.batas = { ...BATAS_JEMBATAN_BAWAAN, ...o.batas };
    const ms = this.batas.sapuMs;
    // Catatan #93: interval sapuan 100 ms–60 dtk (0/NaN = setInterval sibuk; terlalu lama = pemutusan basi).
    if (!Number.isSafeInteger(ms) || ms < 100 || ms > 60_000)
      throw new GalatJembatan("KAP_TIDAK_VALID", "sapuMs di luar 100..60000");
    this.peer = o.peer ?? new PemeriksaTolakSemua();
    this.catat = o.catat ?? (() => {});
    this.srv = createServer((s) => void this.terima(s));
    this.srv.maxConnections = this.batas.maksKoneksi;
  }

  async mulai(): Promise<void> {
    try {
      if (lstatSync(this.o.socketPath).isSocket()) unlinkSync(this.o.socketPath);
    } catch {}
    await new Promise<void>((ok, gagal) => {
      this.srv.once("error", gagal);
      this.srv.listen(this.o.socketPath, () => {
        this.srv.off("error", gagal);
        ok();
      });
    });
    chmodSync(this.o.socketPath, this.o.modeSocket ?? 0o660);
    this.sapu = setInterval(() => {
      // Galat sapuan (mis. unlink berkas) tak boleh menjadi uncaught exception di proses daemon.
      try {
        this.sapuKedaluwarsa();
      } catch {}
    }, this.batas.sapuMs);
    this.sapu.unref();
  }

  async henti(): Promise<void> {
    clearInterval(this.sapu);
    for (const s of this.soket) s.destroy();
    await new Promise<void>((ok) => this.srv.close(() => ok()));
  }

  /**
   * J2: cabut kapabilitas (`RegistriKapabilitas.cabut`: memori + berkas) DAN putus aktif semua koneksi
   * yang terbuka untuk kapabilitas itu, termasuk yang masih jabat tangan. Dipanggil alur sesi saat sesi
   * selesai/dihentikan. Kembalian = jumlah koneksi yang diputus. Idempoten.
   */
  cabutKapabilitas(id: string): number {
    this.o.registri.cabut(id);
    return this.putus((k) => k.id === id, id);
  }

  /** Putus semua koneksi yang kapabilitasnya memenuhi `pilih`; catat bila ada. */
  private putus(pilih: (k: Kapabilitas) => boolean, id: string): number {
    let n = 0;
    for (const [s, k] of this.soketKap) {
      if (!pilih(k)) continue;
      s.destroy();
      this.soketKap.delete(s);
      n++;
    }
    if (n > 0) this.catat({ kejadian: "kap_dicabut", kap: id, putus: n });
    return n;
  }

  /**
   * Review #78: kapabilitas yang KEDALUWARSA juga memutus aktif koneksinya (dulu baru gugur pada pesan
   * berikutnya atau idle). Dipanggil berkala (`sapuMs`); kembalian = jumlah koneksi yang diputus.
   */
  sapuKedaluwarsa(): number {
    // #93 S2: seluruh registri disapu (berkas kapabilitas kedaluwarsa tanpa koneksi ikut dihapus), lalu
    // koneksi yang kapabilitasnya (objek persis) tak lagi sah diputus. Kapabilitas baru ber-id sama tak
    // ikut dicabut.
    this.o.registri.sapu();
    let n = 0;
    for (const k of new Set(this.soketKap.values()))
      if (!this.o.registri.sah(k)) n += this.putus((x) => x === k, k.id);
    return n;
  }

  /** Statistik untuk tes/pemantauan: koneksi terbuka, kapabilitas berkoneksi, puncak buffer tulis. */
  statistik() {
    return {
      koneksi: this.soket.size,
      kapDipantau: this.perKap.size,
      puncakTulisByte: this.puncakTulis,
    };
  }

  private tolak(s: Socket, kode: KodeJembatan, rpc = false): void {
    this.catat({ kejadian: "tolak", kode });
    // Hancurkan segera setelah balasan tertulis (`finish`): soket yang ditolak tak boleh menahan
    // slot sampai klien menutup sisinya. Timer di bawah adalah cadangan bila `finish` tak datang.
    s.end(rpc ? rpcGalat(null, -32600, kode) : baris({ galat: kode }), () => s.destroy());
    const t = setTimeout(() => s.destroy(), this.batas.tutupMs);
    t.unref();
    s.once("close", () => clearTimeout(t));
  }

  /** Tulis dengan backpressure: hancurkan bila buffer > batas, jeda sampai `drain` bila penuh. */
  private async kirim(s: Socket, isi: string): Promise<boolean> {
    if (s.destroyed || s.writableEnded) return false;
    s.write(isi);
    this.puncakTulis = Math.max(this.puncakTulis, s.writableLength);
    if (s.writableLength > this.batas.maksTulisByte) {
      this.catat({ kejadian: "tulis_terlalu_besar" });
      s.destroy();
      return false;
    }
    if (s.writableNeedDrain) {
      await new Promise<void>((ok) => {
        const f = () => {
          s.off("drain", f);
          s.off("close", f);
          ok();
        };
        s.on("drain", f);
        s.on("close", f);
      });
    }
    return !s.destroyed;
  }

  private kurangi(id: string | undefined): void {
    if (id === undefined) return;
    const n = (this.perKap.get(id) ?? 1) - 1;
    if (n > 0) this.perKap.set(id, n);
    else this.perKap.delete(id);
  }

  private async terima(s: Socket): Promise<void> {
    this.soket.add(s);
    let kap: Kapabilitas | undefined;
    let dihitung: string | undefined;
    // Batas mutlak jabat tangan (bukan idle): memperlambat pengiriman tak memperpanjangnya.
    const tJabat = setTimeout(() => s.destroy(), this.batas.jabatMs);
    s.on("error", () => s.destroy());
    s.on("close", () => {
      clearTimeout(tJabat);
      this.soket.delete(s);
      this.soketKap.delete(s);
      this.kurangi(dihitung);
    });
    // `periksa` dibungkus: lemparan sinkron, non-Promise, atau tak kunjung selesai (diputus tJabat).
    const mentah = await Promise.resolve()
      .then(() => this.peer.periksa(s))
      .catch(() => null);
    if (s.destroyed) return;
    const info = bentukPeer(mentah);
    const milik = info ? this.o.registri.untukPeer(info) : undefined;
    if (!info || !milik || (this.o.slot !== undefined && !kapMilikSlot(milik, this.o.slot)))
      return this.tolak(s, "PEER_DITOLAK");
    if ((this.perKap.get(milik.id) ?? 0) >= this.batas.maksKoneksiPerKap)
      return this.tolak(s, "LAJU_TERLAMPAUI");
    dihitung = milik.id;
    this.perKap.set(milik.id, (this.perKap.get(milik.id) ?? 0) + 1);
    this.soketKap.set(s, milik);

    const potong = new PemotongBaris(this.batas.maksPesanByte);
    let antre = Promise.resolve();
    s.on("data", (c: Buffer) => {
      const { baris: lines, raksasa } = potong.masuk(c);
      s.pause();
      antre = antre
        .then(async () => {
          for (const b of lines) {
            if (s.destroyed || s.writableEnded) return;
            if (!kap) {
              const k = this.jabatTangan(b, info);
              if (k instanceof GalatJembatan) return this.tolak(s, k.kode);
              kap = k;
              clearTimeout(tJabat);
              s.setTimeout(this.batas.idleMs, () => s.destroy());
              if (!(await this.kirim(s, baris({ ok: true })))) return;
            } else if (!this.o.registri.sah(kap)) {
              return this.tolak(s, "KAP_TIDAK_SAH", true);
            } else if (!kap.lajuPesan.ambil()) {
              // Pantulkan `id` asli; notifikasi (tanpa id) tak dibalas.
              const r = idBalasan(b);
              if (r.balas && !(await this.kirim(s, rpcGalat(r.id, -32000, "LAJU_TERLAMPAUI"))))
                return;
            } else {
              const j = await this.jawab(kap, b);
              if (j && !(await this.kirim(s, j))) return;
            }
          }
          if (raksasa) return this.tolak(s, "PESAN_TERLALU_BESAR", kap !== undefined);
          if (!s.destroyed) s.resume();
        })
        .catch(() => {
          s.destroy();
        });
    });
    // W1 #112 (pertahanan): pemeriksa peer yang mengoper soket ke proses anak bisa meninggalkannya dijeda
    // eksplisit (`readableFlowing = false`); pendengar `data` saja tak menyalakannya lagi.
    s.resume();
  }

  private jabatTangan(b: Buffer, info: InfoPeer): Kapabilitas | GalatJembatan {
    let m: unknown;
    try {
      m = JSON.parse(b.toString("utf8"));
    } catch {
      return new GalatJembatan("KAP_TIDAK_SAH");
    }
    const token = (m as { kap?: unknown } | null)?.kap;
    const k = typeof token === "string" ? this.o.registri.cari(token) : undefined;
    if (!k) return new GalatJembatan("KAP_TIDAK_SAH");
    if (this.o.slot !== undefined && !kapMilikSlot(k, this.o.slot))
      return new GalatJembatan("PEER_DITOLAK");
    return this.o.registri.cocok(k, info) ? k : new GalatJembatan("PEER_DITOLAK");
  }

  private async jawab(k: Kapabilitas, b: Buffer): Promise<string | null> {
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(b.toString("utf8"));
    } catch {
      return rpcGalat(null, -32700, "PROTOKOL_TIDAK_VALID");
    }
    const id = m?.id;
    if (
      !m ||
      typeof m !== "object" ||
      Array.isArray(m) ||
      m.jsonrpc !== "2.0" ||
      typeof m.method !== "string"
    )
      return rpcGalat(null, -32600, "PROTOKOL_TIDAK_VALID");
    if (!Object.hasOwn(m, "id")) return null; // notifikasi
    // `id` dipantulkan: tipe dan panjang dibatasi agar tak jadi penguat tulis.
    if ((typeof id !== "string" || id.length > 128) && typeof id !== "number")
      return rpcGalat(null, -32600, "PROTOKOL_TIDAK_VALID");
    const hasil = (r: unknown) => baris({ jsonrpc: "2.0", id, result: r });
    const p = (m.params ?? {}) as Record<string, unknown>;
    switch (m.method) {
      case "initialize":
        return hasil({
          protocolVersion: VERSI_MCP.includes(p.protocolVersion as string)
            ? p.protocolVersion
            : VERSI_MCP[VERSI_MCP.length - 1],
          capabilities: { tools: {} },
          serverInfo: { name: "seneschal-jembatan", version: "0.1.0" },
        });
      case "ping":
        return hasil({});
      case "tools/list":
        return hasil({ tools: daftarTool() });
      case "tools/call": {
        if (typeof p !== "object" || typeof p.name !== "string")
          return rpcGalat(id, -32602, "INPUT_TIDAK_VALID");
        try {
          const data = await panggilTool(k, p.name, p.arguments, this.o.ledger, this.catat);
          // S5 #112: jejak audit panggilan sukses (id kapabilitas, tool, task), tanpa argumen/isi.
          this.catat({ kejadian: "tool_ok", kap: k.id, tool: p.name.slice(0, 40), task: k.task });
          return hasil(isiTeks(data, false));
        } catch (e) {
          const kode = e instanceof GalatJembatan ? e.kode : "CAIRN_GAGAL";
          this.catat({ kejadian: "tool_gagal", kap: k.id, tool: p.name.slice(0, 40), kode });
          return hasil(isiTeks({ kode }, true));
        }
      }
      default:
        return rpcGalat(id, -32601, "METODE_TIDAK_DIKENAL");
    }
  }
}
