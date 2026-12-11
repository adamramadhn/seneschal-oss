import { lstatSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { RE_UUID } from "../argumen.js";
import { RegistriKapabilitas, slotDariKap } from "../jembatan/kapabilitas.js";
import { type PemeriksaPeer, PemeriksaPeerHelper } from "../jembatan/peer.js";
import { ServerJembatan } from "../jembatan/server.js";
import type { Catat, KlienLedger } from "../jembatan/tool.js";
import type { HasilProses, Peluncur, SpesifikasiProses } from "../peluncur.js";
import { SLOT, type Slot } from "../penjadwal/slot.js";

/** Direktori socket jembatan per slot (J4, tmpfiles): `<dir>/<slot>/sock`. */
export const JALUR_JEMBATAN_BAWAAN = "/run/seneschal/jembatan";
/**
 * Slot yang menerima kapabilitas: hanya pekerja (`ALAT.pekerja` memuat `mcp__cairn`; kapabilitas dicakup ke
 * task `T-n`). Reviewer tanpa `mcp__cairn`; perencana (`P-n`, baca-saja) belum: sesinya mendapat `mcp.json`
 * kosong dari helper (tanpa kapabilitas = tanpa server, gagal-tertutup).
 */
export const SLOT_BERKAPABILITAS: readonly Slot[] = ["p1", "p2"];
/** Kapabilitas hidup = batas waktu giliran + tenggang ini (start unit, pra, stop). */
const TENGGANG_TTL_MS = 10 * 60_000;

export interface OpsiJembatanSlot {
  spool: string;
  project: string;
  /** uid `seneschal-agent-<slot>` (dari passwd saat perakitan). */
  uidSlot: Readonly<Record<Slot, number>>;
  /** Task pekerja yang memegang `sesi` di `slot` (siklus); `undefined` = bukan sesi pekerja yang dikenal. */
  taskSesi: (slot: Slot, sesi: string) => string | undefined;
  ledger: KlienLedger;
  dir?: string;
  /** Bawaan: `PemeriksaPeerHelper` (helper milik root; tak terpasang → semua koneksi ditolak). */
  peer?: PemeriksaPeer;
  catat?: Catat;
}

/** UUID sesi dari argv runner (`--session-id` atau `--resume`, tepat satu). */
function sesiDariArgv(argv: readonly string[]): string | undefined {
  const nilai = (f: string) => {
    const i = argv.indexOf(f);
    return i >= 0 && argv.indexOf(f, i + 1) < 0 ? argv[i + 1] : undefined;
  };
  const baru = nilai("--session-id");
  const lanjut = nilai("--resume");
  const s = baru ?? lanjut;
  return (baru === undefined) !== (lanjut === undefined) && s !== undefined && RE_UUID.test(s)
    ? s
    : undefined;
}

/**
 * Jembatan MCP per slot (M5b-5 PR-2): satu `ServerJembatan` per slot di `<dir>/<slot>/sock` (0660; direktori
 * setgid grup slot, J4) dengan SATU `RegistriKapabilitas` bersama. Kapabilitas diterbitkan DI DALAM giliran
 * (`bungkus`: di peluncur, sesudah `mulaiSesi`, review #86 S2) ke `<spool>/sesi/<id>/masuk/jembatan.<id>.kap`
 * (helper pra menyalinnya ke `siap/` dan menulis `mcp.json` shim), dan dicabut (memori + berkas + koneksi
 * diputus, J2) sesudah giliran apa pun hasilnya.
 */
export class JembatanSlot {
  readonly registri = new RegistriKapabilitas();
  private readonly server = new Map<Slot, ServerJembatan>();

  constructor(private readonly o: OpsiJembatanSlot) {
    const dir = o.dir ?? JALUR_JEMBATAN_BAWAAN;
    for (const slot of SLOT) {
      // S2 #112: pemeriksa PER SLOT (jatah `maksBersamaan` tak dibagi antar slot), digerbang registri: slot
      // tanpa kapabilitas sah (rev/plan selalu; p1/p2 di antara sesi) → tolak TANPA fork helper.
      const dalam = o.peer ?? new PemeriksaPeerHelper();
      const peer: PemeriksaPeer = {
        periksa: (s) => (this.registri.punyaSlot(slot) ? dalam.periksa(s) : Promise.resolve(null)),
      };
      this.server.set(
        slot,
        new ServerJembatan({
          socketPath: join(dir, slot, "sock"),
          modeSocket: 0o660,
          slot,
          registri: this.registri,
          ledger: o.ledger,
          peer,
          // S1 #112: label log = slot KAPABILITAS bila ada (selainnya slot server).
          ...(o.catat && {
            catat: (k) => o.catat?.({ ...k, slot: slotDariKap(k.kap) ?? slot }),
          }),
        }),
      );
    }
  }

  /**
   * S6 #112: berkas `masuk/jembatan.<id>.kap` sisa proses daemon sebelumnya (crash: tak sempat dicabut).
   * Registri proses ini baru → semua berkas seperti itu basi. Dihapus saat start (sebelum server menyala);
   * hanya berkas biasa bernama persis, di `masuk/` direktori biasa (bukan symlink). Kembalian = jumlah.
   */
  bersihkanKapBasi(): number {
    const sesi = join(this.o.spool, "sesi");
    let n = 0;
    let id: string[];
    try {
      id = readdirSync(sesi);
    } catch {
      return 0;
    }
    for (const x of id) {
      if (!RE_UUID.test(x)) continue;
      const masuk = join(sesi, x, "masuk");
      try {
        if (!lstatSync(masuk).isDirectory()) continue;
        for (const f of readdirSync(masuk)) {
          if (!/^jembatan\.[0-9a-f-]{36}\.kap$/.test(f)) continue;
          if (!lstatSync(join(masuk, f)).isFile()) continue;
          unlinkSync(join(masuk, f));
          n++;
        }
      } catch {}
    }
    return n;
  }

  /** Nyalakan keempat server; gagal satu → yang sudah menyala dihentikan, galat diteruskan. Kembalian = henti. */
  async mulai(): Promise<() => Promise<void>> {
    const basi = this.bersihkanKapBasi();
    if (basi > 0) this.o.catat?.({ kejadian: "kap_basi_dihapus", jumlah: basi });
    const nyala: ServerJembatan[] = [];
    try {
      for (const s of this.server.values()) {
        await s.mulai();
        nyala.push(s);
      }
    } catch (e) {
      await Promise.allSettled(nyala.map((s) => s.henti()));
      throw e;
    }
    return async () => {
      await Promise.allSettled(nyala.map((s) => s.henti()));
    };
  }

  /**
   * Cabut kapabilitas sesi (idempoten); dipanggil juga dari `setelahSesi` siklus. S1 #112: di SEMUA server
   * (registri bersama; koneksi yang masih terbuka di socket mana pun diputus).
   */
  cabut(slot: Slot, sesi: string): void {
    const id = `seneschal-kotak-${slot}@${sesi}.service`;
    for (const s of this.server.values()) s.cabutKapabilitas(id);
  }

  /**
   * Peluncur slot berkapabilitas: terbitkan kapabilitas sesi tepat sebelum peluncur dalam, cabut sesudahnya.
   * Sesi/task tak dikenal atau penerbitan gagal → `spawn_gagal` (unit tak dinyalakan). Slot lain (rev/plan:
   * objek sandbox terdaftar, identitasnya wajib utuh) dikembalikan apa adanya.
   */
  bungkus(slot: Slot, dalam: Peluncur): Peluncur {
    if (!SLOT_BERKAPABILITAS.includes(slot)) return dalam;
    const jalankan = dalam.jalankan.bind(dalam);
    return {
      jalankan: async (s: SpesifikasiProses): Promise<HasilProses> => {
        const sesi = sesiDariArgv(s.argumen);
        const task = sesi && this.o.taskSesi(slot, sesi);
        if (!sesi || !task) return { jenis: "spawn_gagal", alasan: "KAP_TIDAK_VALID" };
        let id: string;
        try {
          id = this.registri.terbitkan({
            dirSpool: join(this.o.spool, "sesi", sesi, "masuk"),
            slot,
            sesi,
            uid: this.o.uidSlot[slot],
            task,
            project: this.o.project,
            ttlMs: Math.min(s.batasWaktuMs + TENGGANG_TTL_MS, 86_400_000),
          }).id;
        } catch {
          return { jenis: "spawn_gagal", alasan: "KAP_TIDAK_VALID" };
        }
        try {
          return await jalankan(s);
        } finally {
          for (const sv of this.server.values()) sv.cabutKapabilitas(id);
        }
      },
    };
  }
}
