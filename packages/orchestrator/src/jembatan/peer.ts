import { type ChildProcess, spawn } from "node:child_process";
import type { Socket } from "node:net";
import { isAbsolute } from "node:path";
import { GalatJembatan } from "./galat.js";

/** Identitas peer dari kernel: uid (`SO_PEERCRED`), pid, dan isi `/proc/<pid>/cgroup`. */
export interface InfoPeer {
  uid: number;
  pid: number;
  cgroup: string;
}

/**
 * Node tidak mengekspos `SO_PEERCRED`/`SO_PEERPIDFD`, jadi pengambilan identitas peer dibelakangi
 * antarmuka. `null` = tak bisa dibuktikan → ditolak. Produksi: `PemeriksaPeerHelper` (helper eksternal +
 * pidfd milik root, `deploy/lib/seneschal-peer.c` dipasang tahap m3 M5b; tanpa itu semua koneksi ditolak).
 */
export interface PemeriksaPeer {
  periksa(soket: Socket): Promise<InfoPeer | null>;
}

/** Bawaan server: default-deny sampai pemeriksa produksi dipasang. */
export class PemeriksaTolakSemua implements PemeriksaPeer {
  async periksa(): Promise<null> {
    return null;
  }
}

/**
 * Jalur cgroup dari isi `/proc/<pid>/cgroup`: hanya cgroup v2 murni (tepat satu baris `0::/path`);
 * baris v1/hibrida ditolak. Mengembalikan jalur utuh (mis. `/seneschal.slice/<unit>`); pencocokan
 * dengan unit pemilik dilakukan pada jalur persis, bukan komponen terakhir.
 */
export function jalurCgroup(isi: string): string | null {
  const baris = isi.split("\n").filter((b) => b !== "");
  const b = baris[0];
  if (baris.length !== 1 || b === undefined || !b.startsWith("0::/")) return null;
  return b.slice(3);
}

/** Validasi bentuk keluaran pemeriksa (tak tepercaya): uid/pid bilangan bulat ≥ 0, cgroup string pendek. */
export function bentukPeer(x: unknown): InfoPeer | null {
  try {
    if (typeof x !== "object" || x === null) return null;
    // Getter/Proxy yang melempar → null (gagal-tertutup), bukan galat di jalur penerimaan koneksi.
    const { uid, pid, cgroup } = x as Record<string, unknown>;
    const bulat = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;
    if (!bulat(uid) || !bulat(pid) || typeof cgroup !== "string" || cgroup.length > 4096)
      return null;
    return { uid, pid, cgroup };
  } catch {
    return null;
  }
}

/** Helper pemeriksa peer milik root (`deploy/lib/seneschal-peer.c`; README "Pemeriksa peer produksi", tahap m3). */
export const HELPER_PEER_BAWAAN = "/usr/local/lib/seneschal/seneschal-peer";

export interface OpsiPemeriksaHelper {
  /** Jalur helper (bawaan `HELPER_PEER_BAWAAN`). Tak ada/gagal → `null` (ditolak). */
  helper?: string;
  /** Batas waktu satu pemeriksaan (bawaan 1000 ms). */
  batasMs?: number;
  /** `periksa` bersamaan maksimum (bawaan 8); kelebihan langsung `null` tanpa fork. */
  maksBersamaan?: number;
}

/** Batas keluaran helper (satu baris JSON + isi cgroup ≤ 4 KiB). */
const MAKS_KELUARAN_HELPER = 8 * 1024;

/**
 * Pemeriksa peer produksi (J1): spawn helper per koneksi dengan socket koneksi di `stdio[3]`, tanpa argumen
 * dan env kosong. Helper (`SO_PEERCRED` + `SO_PEERPIDFD` + `/proc/<pid>/cgroup` dengan pemeriksaan pid-reuse)
 * menulis satu baris `{"uid","pid","cgroup"}`. Apa pun selain keluar 0 dengan keluaran ≤ 8 KiB yang ter-parse
 * dalam `batasMs` → `null` (gagal-tertutup); bentuknya divalidasi pemanggil (`bentukPeer`).
 */
export class PemeriksaPeerHelper implements PemeriksaPeer {
  private aktif = 0;
  private readonly helper: string;
  private readonly batasMs: number;
  private readonly maks: number;

  constructor(o: OpsiPemeriksaHelper = {}) {
    this.helper = o.helper ?? HELPER_PEER_BAWAAN;
    this.batasMs = o.batasMs ?? 1000;
    this.maks = o.maksBersamaan ?? 8;
    if (
      !isAbsolute(this.helper) ||
      !Number.isInteger(this.batasMs) ||
      this.batasMs < 1 ||
      this.batasMs > 10_000 ||
      !Number.isInteger(this.maks) ||
      this.maks < 1 ||
      this.maks > 256
    )
      throw new GalatJembatan("KAP_TIDAK_VALID", "konfigurasi pemeriksa peer tidak valid");
  }

  async periksa(soket: Socket): Promise<InfoPeer | null> {
    if (this.aktif >= this.maks) return null;
    this.aktif++;
    try {
      return await this.jalankan(soket);
    } finally {
      this.aktif--;
    }
  }

  private jalankan(soket: Socket): Promise<InfoPeer | null> {
    // W1 #112: fd mentah (bilangan bulat) diwariskan, BUKAN objek `net.Socket`: Node menghentikan baca
    // (`readStop`/`pause`, `readableFlowing = false`) pada stream yang dioper ke `stdio`, sehingga pendengar
    // `data` server tak pernah menerima baris jabat tangan. Dengan fd, stream server tak disentuh sama sekali.
    const fd = (soket as unknown as { _handle?: { fd?: unknown } })._handle?.fd;
    if (typeof fd !== "number" || !Number.isInteger(fd) || fd < 0) return Promise.resolve(null);
    return new Promise((akhir) => {
      // S3 #112: satu penyelesaian; timer SENDIRI (bukan menunggu `close`: cucu proses bisa menahan stdout
      // terbuka) menyelesaikan `null` dan melepas jatah `aktif` tepat waktu.
      let beres = false;
      let timer: NodeJS.Timeout | undefined;
      let anak: ChildProcess | undefined;
      const selesai = (h: InfoPeer | null) => {
        if (beres) return;
        beres = true;
        clearTimeout(timer);
        if (h === null) {
          try {
            anak?.kill("SIGKILL");
          } catch {}
        }
        akhir(h);
      };
      timer = setTimeout(() => selesai(null), this.batasMs);
      try {
        anak = spawn(this.helper, [], {
          stdio: ["ignore", "pipe", "ignore", fd],
          env: {},
          timeout: this.batasMs,
          killSignal: "SIGKILL",
        });
      } catch {
        return selesai(null);
      }
      const potongan: Buffer[] = [];
      let ukuran = 0;
      let gagal = false;
      anak.stdout?.on("data", (b: Buffer) => {
        ukuran += b.length;
        if (ukuran > MAKS_KELUARAN_HELPER) {
          gagal = true;
          selesai(null);
        } else potongan.push(b);
      });
      anak.on("error", () => selesai(null));
      anak.on("exit", (kode, sinyal) => {
        if (gagal || kode !== 0 || sinyal !== null) selesai(null);
      });
      anak.on("close", (kode, sinyal) => {
        if (gagal || kode !== 0 || sinyal !== null) return selesai(null);
        try {
          selesai(bentukPeer(JSON.parse(Buffer.concat(potongan).toString("utf8"))));
        } catch {
          selesai(null);
        }
      });
    });
  }
}
