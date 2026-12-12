import { chmodSync, lstatSync, unlinkSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { dirname, isAbsolute } from "node:path";
import { PemotongBaris } from "../jembatan/baris.js";
import { TokenBucket } from "../jembatan/laju.js";
import {
  bentukPeer,
  jalurCgroup,
  type PemeriksaPeer,
  PemeriksaTolakSemua,
} from "../jembatan/peer.js";
import { BATAS_SYSTEMCTL_JOB_MS } from "../penjadwal/systemd.js";
import {
  type ArahanPwa,
  type ArgArahan,
  GalatOpPwa,
  type HasilArahanPwa,
  type KodePwa,
  type KuotaPwa,
  OP_KENDALI,
  type OpPwa,
  type PermintaanPwa,
  type StatusPwa,
  serialisasiJawaban,
  type TargetHenti,
  type TugasPwa,
  ukuranArahan,
  uraiPermintaan,
  type VersiPwa,
} from "./kontrak.js";

/** Sumber jawaban di daemon (adaptor penjadwal: PR berikutnya). Semua keluarannya divalidasi ulang. */
export interface PenyediaPwa {
  status(): Promise<StatusPwa>;
  tugas(): Promise<{ tugas: TugasPwa[] }>;
  jeda(): Promise<StatusPwa>;
  lanjut(): Promise<StatusPwa>;
  resetHarian(): Promise<StatusPwa>;
  /**
   * Henti paksa (P5: cgroup, bukan `kill(-pid)`). `semua` dipanggil server HANYA setelah `jeda()` berhasil.
   * Slot kosong bukan galat. Stop unit lewat `BATAS_SYSTEMCTL_JOB_MS` (540 dtk, > `TimeoutStopSec=180` unit
   * sesi); `semua` menghentikan unit secara PARALEL, sehingga tetap di bawah `plafonKendaliMs`.
   */
  hentiPaksa(target: TargetHenti): Promise<StatusPwa>;
  /**
   * v3: permintaan perencanaan dari pemilik. repo/project dari KONFIG daemon (bukan klien). Idempoten per
   * `kunci`: kunci sama + teks sama → `P-n` yang sama; kunci sama + teks lain → lempar
   * `GalatOpPwa("KUNCI_BENTROK")`. Boleh saat terjeda (perencana jalan sesudah `lanjut`).
   */
  arahan(a: ArgArahan): Promise<HasilArahanPwa>;
  /** v3: ≤ 50 permintaan terbaru, tanpa teks. */
  arahanDaftar(): Promise<{ arahan: ArahanPwa[] }>;
  /** v4 `kuota` (baca): ringkasan kuota mingguan, ambang, plafon, anggaran probe. */
  kuota(): Promise<KuotaPwa>;
  /**
   * v4 `atur_ambang` (tulis; diperlakukan sebagai op kendali: laju + antrean serial). `ambang` bulat 1..100 dari
   * parser; di atas plafon root → lempar `GalatOpPwa("AMBANG_DI_ATAS_PLAFON")` (tak ada yang diubah). `peer` =
   * identitas peer terverifikasi (uid) untuk audit. Kembalian = keadaan kuota SESUDAH perubahan.
   */
  aturAmbang(ambang: number, peer: { uid: number }): Promise<KuotaPwa>;
}

export interface BatasPwa {
  /** Satu user PWA; koneksi bersamaan sedikit cukup. */
  maksKoneksi: number;
  maksPesanByte: number;
  maksJawabByte: number;
  /** Batas mutlak sejak koneksi diterima sampai peer terbukti. */
  periksaMs: number;
  idleMs: number;
  tutupMs: number;
  maksTulisByte: number;
  /** Batas waktu JAWABAN ke klien (termasuk antre kendali); operasi penyedia tidak dibatalkan. */
  penyediaMs: number;
  /**
   * Plafon antrean kendali: operasi kendali berikutnya menunggu operasi ASLI sebelumnya selesai, paling lama
   * ini (`BATAS_SYSTEMCTL_JOB_MS` + 60 = 600 dtk; 540 dtk > `TimeoutStartSec=300`, `TimeoutStopSec=180` unit sesi), agar penyedia yang macet
   * selamanya tidak mengunci kendali, tetapi stop unit yang sah tak pernah terpotong plafon.
   */
  plafonKendaliMs: number;
  /** Maks operasi kendali di antrean (termasuk yang berjalan); lebih → `KENDALI_ANTRE_PENUH`, tak dijalankan. */
  maksAntreKendali: number;
  /** Global (satu user PWA), semua permintaan; diambil sebelum parse. Sambung ulang tidak mereset. */
  lajuBurst: number;
  lajuPerMenit: number;
  /** Global, op kendali saja (jeda/lanjut/reset/henti paksa). */
  kendaliBurst: number;
  kendaliPerMenit: number;
  /**
   * Global, op tulis `arahan` (v3) saja: bucket TERPISAH dari kendali (review #130 S2), jadi banjir arahan
   * tak pernah membuat jeda/lanjut/henti paksa kena `LAJU_TERLAMPAUI`. Pecahan boleh (20/jam = 1/3 per menit).
   */
  arahanBurst: number;
  arahanPerMenit: number;
}
export const BATAS_PWA_BAWAAN: BatasPwa = {
  maksKoneksi: 8,
  maksPesanByte: 4096,
  maksJawabByte: 256 * 1024,
  periksaMs: 3000,
  idleMs: 300_000,
  tutupMs: 1000,
  maksTulisByte: 1024 * 1024,
  penyediaMs: 10_000,
  plafonKendaliMs: BATAS_SYSTEMCTL_JOB_MS + 60_000,
  maksAntreKendali: 5,
  lajuBurst: 30,
  lajuPerMenit: 120,
  kendaliBurst: 5,
  kendaliPerMenit: 10,
  arahanBurst: 3,
  arahanPerMenit: 20 / 60,
};

export interface OpsiPwa {
  socketPath: string;
  /** Produksi: 0660 di direktori setgid grup PWA (catatan deploy M5b/M6). */
  modeSocket?: number;
  /** uid user service PWA khusus (R6). Tanpa = tolak semua. Wajib > 0 dan ≠ uid daemon. */
  uidPwa?: number;
  /** Opsional: jalur cgroup v2 persis unit PWA (mis. `/system.slice/hermes-client.service`). */
  cgroupPwa?: string;
  /** Bawaan: tolak semua (default-deny) sampai pemeriksa produksi (J1) dipasang. */
  peer?: PemeriksaPeer;
  penyedia: PenyediaPwa;
  batas?: Partial<BatasPwa>;
  catat?: (kejadian: Record<string, unknown>) => void;
  /** Jam (ms) untuk laju; disuntik di tes. */
  jam?: () => number;
}

export class GalatKonfigPwa extends Error {
  constructor(pesan: string) {
    super(pesan);
    this.name = "GalatKonfigPwa";
  }
}

const baris = (x: unknown) => `${JSON.stringify(x)}\n`;
/**
 * Amplop galat memakai versi permintaan bila sudah terbaca dan didukung; selain itu (laju sebelum parse,
 * JSON rusak, `VERSI_TIDAK_DIDUKUNG`) `v: 1`, versi yang dipahami semua PWA (lama dan baru).
 */
const galat = (id: string | null, kode: KodePwa, v: VersiPwa = 1) =>
  baris({ v, id, ok: false, galat: kode });
/** Op yang melewati laju kendali dan antrean serial: kendali v1-v3 + `atur_ambang` (v4). */
const KENDALI = new Set<string>([...OP_KENDALI, "atur_ambang"]);
class BatasWaktu extends Error {}
class Dibatalkan extends Error {}

/**
 * Server API PWA (MP, §6.3): unix socket kedua, JSON per baris, hanya uid user PWA khusus yang
 * diterima (`SO_PEERCRED`/`SO_PEERPIDFD` lewat `PemeriksaPeer`, default-deny). Pola dan batas sama
 * dengan jembatan MB: pemotong baris berbatas, maks koneksi, batas waktu pemeriksaan peer dan idle,
 * backpressure tulis, laju token bucket. Jawaban penyedia divalidasi kontrak sebelum dikirim.
 */
export class ServerPwa {
  private readonly srv: Server;
  private readonly soket = new Set<Socket>();
  private readonly batas: BatasPwa;
  private readonly peer: PemeriksaPeer;
  private readonly catat: (k: Record<string, unknown>) => void;
  private readonly jam: () => number;
  private readonly lajuUmum: TokenBucket;
  private readonly lajuKendali: TokenBucket;
  private readonly lajuArahan: TokenBucket;
  /** Mata rantai antrean kendali; tak pernah ditolak. */
  private antreKendali: Promise<void> = Promise.resolve();
  private jumlahKendali = 0;
  private berhenti = false;

  constructor(private readonly o: OpsiPwa) {
    if (o.uidPwa !== undefined) {
      const diri = process.getuid?.();
      if (!Number.isSafeInteger(o.uidPwa) || o.uidPwa <= 0 || o.uidPwa === diri)
        throw new GalatKonfigPwa("uidPwa wajib bilangan bulat > 0 dan bukan uid daemon");
    }
    if (o.cgroupPwa !== undefined && !/^\/[A-Za-z0-9@._/-]{1,512}$/.test(o.cgroupPwa))
      throw new GalatKonfigPwa("cgroupPwa tidak valid");
    this.batas = { ...BATAS_PWA_BAWAAN, ...o.batas };
    this.peer = o.peer ?? new PemeriksaTolakSemua();
    // Pencatat yang melempar tak boleh memutus antrean kendali atau menjatuhkan daemon (unhandled rejection).
    const catat = o.catat ?? (() => {});
    this.catat = (k) => {
      try {
        catat(k);
      } catch {}
    };
    this.jam = o.jam ?? Date.now;
    this.lajuUmum = new TokenBucket(this.batas.lajuBurst, this.batas.lajuPerMenit, this.jam);
    this.lajuKendali = new TokenBucket(
      this.batas.kendaliBurst,
      this.batas.kendaliPerMenit,
      this.jam,
    );
    this.lajuArahan = new TokenBucket(this.batas.arahanBurst, this.batas.arahanPerMenit, this.jam);
    this.srv = createServer((s) => void this.terima(s));
    this.srv.maxConnections = this.batas.maksKoneksi;
  }

  /**
   * Direktori induk socket diperiksa dulu (gagal-tertutup): absolut, direktori asli (bukan symlink), milik uid
   * daemon, tanpa izin tulis grup/lain (produksi 2750 setgid, A2). Socket sempat ber-mode umask sebelum
   * `chmod`, tetapi hanya grup direktori yang bisa mencapainya.
   */
  async mulai(): Promise<void> {
    const dir = dirname(this.o.socketPath);
    let st: ReturnType<typeof lstatSync> | undefined;
    try {
      st = lstatSync(dir);
    } catch {}
    if (
      !isAbsolute(this.o.socketPath) ||
      !st?.isDirectory() ||
      st.uid !== process.getuid?.() ||
      (Number(st.mode) & 0o022) !== 0
    )
      throw new GalatKonfigPwa("direktori socket PWA tidak aman (pemilik/mode/symlink)");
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
  }

  /**
   * Menutup socket dan koneksi. Operasi kendali yang masih antre tidak akan dimulai (`kendali_dibatalkan`);
   * operasi penyedia yang sedang berjalan TIDAK ditunggu/dibatalkan (A5).
   */
  async henti(): Promise<void> {
    this.berhenti = true;
    for (const s of this.soket) s.destroy();
    await new Promise<void>((ok) => this.srv.close(() => ok()));
  }

  statistik() {
    return { koneksi: this.soket.size };
  }

  private tolak(s: Socket, kode: KodePwa, peer?: { uid: number; pid: number }): void {
    this.catat({ kejadian: "tolak", kode, ...(peer ? { uid: peer.uid, pid: peer.pid } : {}) });
    s.end(galat(null, kode), () => s.destroy());
    const t = setTimeout(() => s.destroy(), this.batas.tutupMs);
    t.unref();
    s.once("close", () => clearTimeout(t));
  }

  private async kirim(s: Socket, isi: string): Promise<boolean> {
    if (s.destroyed || s.writableEnded) return false;
    s.write(isi);
    if (s.writableLength > this.batas.maksTulisByte) {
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

  /** Peer = uid PWA persis (dan cgroup unit PWA bila dikonfigurasi). Tanpa uid terkonfigurasi → tolak. */
  private peerSah(info: ReturnType<typeof bentukPeer>): boolean {
    if (!info || this.o.uidPwa === undefined || info.uid !== this.o.uidPwa) return false;
    return this.o.cgroupPwa === undefined || jalurCgroup(info.cgroup) === this.o.cgroupPwa;
  }

  private async terima(s: Socket): Promise<void> {
    this.soket.add(s);
    const tPeriksa = setTimeout(() => s.destroy(), this.batas.periksaMs);
    s.on("error", () => s.destroy());
    s.on("close", () => {
      clearTimeout(tPeriksa);
      this.soket.delete(s);
    });
    s.pause();
    const mentah = await Promise.resolve()
      .then(() => this.peer.periksa(s))
      .catch(() => null);
    if (s.destroyed) return;
    clearTimeout(tPeriksa);
    const info = bentukPeer(mentah);
    if (!this.peerSah(info)) return this.tolak(s, "PEER_DITOLAK", info ?? undefined);
    s.setTimeout(this.batas.idleMs, () => s.destroy());
    const potong = new PemotongBaris(this.batas.maksPesanByte);
    let antre = Promise.resolve();
    s.on("data", (c: Buffer) => {
      const { baris: daftar, raksasa } = potong.masuk(c);
      s.pause();
      antre = antre
        .then(async () => {
          for (const b of daftar) {
            if (s.destroyed || s.writableEnded) return;
            if (!(await this.kirim(s, await this.jawab(b, { uid: info?.uid ?? -1 })))) return;
          }
          if (raksasa) return this.tolak(s, "PESAN_TERLALU_BESAR");
          if (!s.destroyed) s.resume();
        })
        .catch(() => {
          s.destroy();
        });
    });
    s.resume();
  }

  private async jawab(b: Buffer, peer: { uid: number }): Promise<string> {
    // Laju sebelum parse (seperti jembatan): banjir sampah tetap dibatasi; jawaban galat tanpa id.
    if (!this.lajuUmum.ambil()) return galat(null, "LAJU_TERLAMPAUI");
    const u = uraiPermintaan(b.toString("utf8"));
    if (!u.ok) return galat(u.id, u.kode, u.v);
    const { id, op, v } = u.minta;
    if (op === "arahan") return this.jawabArahan(u.minta);
    if (!KENDALI.has(op)) {
      try {
        const hasil = await this.batasWaktu(Promise.resolve().then(() => this.panggil(u.minta)));
        return this.kemas(u.minta, hasil).teks;
      } catch (e) {
        this.catat({ kejadian: "penyedia_gagal", op });
        return galat(id, e instanceof BatasWaktu ? "BATAS_WAKTU" : "GAGAL_INTERNAL", v);
      }
    }
    if (!this.lajuKendali.ambil()) {
      this.catat({ kejadian: "kendali_hasil", op, hasil: "laju" });
      return galat(id, "LAJU_TERLAMPAUI", v);
    }
    return this.jawabKendali(u.minta, peer);
  }

  /**
   * v3 `arahan` (tulis): laju ARAHAN sendiri (terpisah dari kendali, S2) dan TIDAK masuk antrean serial
   * kendali: penyedia hanya menulis satu baris SQLite (sinkron, idempoten per kunci), jadi tak perlu menunggu
   * henti paksa yang bisa bermenit-menit. Audit tanpa teks: byte UTF-8 + ukuran + kunci (id idempoten buatan
   * klien, bukan rahasia); TANPA hash teks (C2: teks pendek bisa ditebak dari sha256). Hasil tak pasti (`BATAS_WAKTU`/`GAGAL_INTERNAL`/
   * `JAWABAN_TIDAK_VALID`): PWA membaca `arahan_daftar` dan mengulang HANYA manual dengan kunci yang sama.
   */
  private async jawabArahan(m: PermintaanPwa): Promise<string> {
    const a = m.arahan as ArgArahan;
    const audit = {
      op: m.op,
      kunci: a.kunci,
      byte: Buffer.byteLength(a.teks, "utf8"),
      ukuran: ukuranArahan(a.teks),
    };
    if (!this.lajuArahan.ambil()) {
      this.catat({ kejadian: "arahan_hasil", ...audit, hasil: "laju" });
      return galat(m.id, "LAJU_TERLAMPAUI", m.v);
    }
    this.catat({ kejadian: "arahan_coba", ...audit });
    let hasil: unknown;
    try {
      hasil = await this.batasWaktu(Promise.resolve().then(() => this.panggil(m)));
    } catch (e) {
      const kode: KodePwa =
        e instanceof BatasWaktu
          ? "BATAS_WAKTU"
          : e instanceof GalatOpPwa
            ? e.kode
            : "GAGAL_INTERNAL";
      this.catat({ kejadian: "arahan_hasil", ...audit, hasil: kode.toLowerCase() });
      return galat(m.id, kode, m.v);
    }
    const k = this.kemas(m, hasil);
    const p = k.hasil === "ok" ? (hasil as HasilArahanPwa).permintaan : undefined;
    this.catat({ kejadian: "arahan_hasil", ...audit, hasil: k.hasil, ...(p && { permintaan: p }) });
    return k.teks;
  }

  /**
   * Kendali diserialkan lintas koneksi pada operasi penyedia ASLI: berikutnya baru dimulai setelah yang
   * sebelumnya benar-benar selesai (atau `plafonKendaliMs`). Batas waktu hanya memutus jawaban ke klien.
   * Audit: percobaan dicatat sebelum penyedia dipanggil, lalu hasilnya.
   */
  private async jawabKendali(m: PermintaanPwa, peer: { uid: number }): Promise<string> {
    // `ambang` (angka, bukan rahasia) ikut jejak audit server bersama op; audit DB lengkap ada di penyedia.
    const audit = {
      op: m.op,
      ...(m.slot ? { slot: m.slot } : {}),
      ...(m.ambang !== undefined ? { ambang: m.ambang } : {}),
    };
    if (this.jumlahKendali >= this.batas.maksAntreKendali) {
      // Penyedia macet → antrean tak tumbuh tanpa batas dan op basi tak dijalankan bermenit-menit kemudian.
      this.catat({ kejadian: "kendali_antre_penuh", ...audit });
      return galat(m.id, "KENDALI_ANTRE_PENUH", m.v);
    }
    this.jumlahKendali++;
    this.catat({ kejadian: "kendali_coba", ...audit });
    const sebelum = this.antreKendali;
    const asli = sebelum.then(() => {
      if (this.berhenti) {
        this.catat({ kejadian: "kendali_dibatalkan", ...audit });
        throw new Dibatalkan();
      }
      return this.panggil(m, peer);
    });
    // Plafon dihitung sejak operasi ini MULAI (setelah `sebelum`), bukan sejak masuk antrean.
    const lepas = (e?: unknown) => {
      this.jumlahKendali--;
      if (e instanceof BatasWaktu) this.catat({ kejadian: "kendali_plafon", ...audit });
    };
    this.antreKendali = sebelum
      .then(() => this.batasWaktu(asli, this.batas.plafonKendaliMs))
      .then(() => lepas(), lepas);
    let hasil: unknown;
    try {
      hasil = await this.batasWaktu(asli);
    } catch (e) {
      const habis = e instanceof BatasWaktu;
      const label = habis ? "batas_waktu" : e instanceof Dibatalkan ? "dibatalkan" : "gagal";
      const kodeOp = e instanceof GalatOpPwa ? e.kode : undefined;
      this.catat({
        kejadian: "kendali_hasil",
        ...audit,
        hasil: kodeOp ? kodeOp.toLowerCase() : label,
      });
      if (kodeOp) return galat(m.id, kodeOp, m.v);
      if (habis)
        asli.then(
          () => this.catat({ kejadian: "kendali_terlambat", ...audit, hasil: "selesai" }),
          () => this.catat({ kejadian: "kendali_terlambat", ...audit, hasil: "gagal" }),
        );
      return galat(m.id, habis ? "BATAS_WAKTU" : "GAGAL_INTERNAL", m.v);
    }
    const k = this.kemas(m, hasil);
    this.catat({ kejadian: "kendali_hasil", ...audit, hasil: k.hasil });
    return k.teks;
  }

  /** Hanya string hasil `serialisasiJawaban` yang dikirim (teks yang divalidasi = teks yang terkirim). */
  private kemas(m: PermintaanPwa, x: unknown): { teks: string; hasil: string } {
    const hasil = serialisasiJawaban(m.op, x, m.v);
    if (hasil === null) {
      this.catat({ kejadian: "jawaban_tidak_valid", op: m.op, v: m.v });
      return { teks: galat(m.id, "JAWABAN_TIDAK_VALID", m.v), hasil: "tidak_valid" };
    }
    const teks = `{"v":${m.v},"id":${JSON.stringify(m.id)},"ok":true,"hasil":${hasil}}\n`;
    if (Buffer.byteLength(teks) > this.batas.maksJawabByte) {
      this.catat({ kejadian: "jawaban_terlalu_besar", op: m.op });
      return { teks: galat(m.id, "JAWABAN_TIDAK_VALID", m.v), hasil: "terlalu_besar" };
    }
    return { teks, hasil: "ok" };
  }

  private panggil(m: PermintaanPwa, peer: { uid: number } = { uid: -1 }): Promise<unknown> {
    const p = this.o.penyedia;
    const op: OpPwa = m.op;
    switch (op) {
      case "status":
        return p.status();
      case "tugas":
        return p.tugas();
      case "jeda":
        return p.jeda();
      case "lanjut":
        return p.lanjut();
      case "reset_harian":
        return p.resetHarian();
      case "henti_paksa":
        // `semua` tanpa jeda tak berarti apa-apa (penjadwal langsung memulai sesi baru): jeda dulu, lalu henti.
        if (m.slot === "semua") return p.jeda().then(() => p.hentiPaksa("semua"));
        return m.slot ? p.hentiPaksa(m.slot) : Promise.reject(new Error("slot wajib"));
      case "arahan":
        return m.arahan ? p.arahan(m.arahan) : Promise.reject(new Error("arahan wajib"));
      case "arahan_daftar":
        return p.arahanDaftar();
      case "kuota":
        return p.kuota();
      case "atur_ambang":
        return m.ambang !== undefined
          ? p.aturAmbang(m.ambang, peer)
          : Promise.reject(new Error("ambang wajib"));
    }
  }

  private batasWaktu<T>(p: Promise<T>, ms = this.batas.penyediaMs): Promise<T> {
    return new Promise<T>((ok, gagal) => {
      const t = setTimeout(() => gagal(new BatasWaktu()), ms);
      p.then(
        (v) => {
          clearTimeout(t);
          ok(v);
        },
        (e) => {
          clearTimeout(t);
          gagal(e);
        },
      );
    });
  }
}
