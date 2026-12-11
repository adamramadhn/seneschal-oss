import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, constants, lstatSync, openSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import { GalatJembatan } from "./galat.js";
import { TokenBucket } from "./laju.js";
import { type InfoPeer, jalurCgroup } from "./peer.js";

export const RE_TOKEN = /^[0-9a-f]{64}$/;
const RE_SLOT = /^[a-z][a-z0-9]{0,15}$/;
const RE_SESI = /^[A-Za-z0-9-]{1,64}$/;
const RE_TASK = /^T-[1-9][0-9]*$/;
const RE_PROJECT = /^PRJ-[1-9][0-9]*$/;

export interface BatasLaju {
  /** Panggilan beruntun maksimum. */
  burst: number;
  /** Isi ulang per menit. */
  perMenit: number;
  /** Total `create_pending` per sesi (R2). */
  maksPending: number;
  /** Bucket murah untuk SETIAP pesan pasca jabat tangan (ping, list, baris rusak, dll.). */
  pesanBurst: number;
  pesanPerMenit: number;
}
export const LAJU_BAWAAN: BatasLaju = {
  burst: 10,
  perMenit: 30,
  maksPending: 10,
  pesanBurst: 60,
  pesanPerMenit: 600,
};
/** Slice unit sesi (`Slice=seneschal.slice`, §4.5); jalur cgroup wajib `<awalan>/<unit>`. */
export const AWALAN_CGROUP_BAWAAN = "/seneschal.slice";

/** Rekam dalam memori daemon. Token mentah tak disimpan, hanya sidik SHA-256. */
export interface Kapabilitas {
  /** = nama unit kotak sesi (`seneschal-kotak-<slot>@<sesi>.service`); pengenal log, bukan rahasia. */
  readonly id: string;
  readonly uid: number;
  readonly unit: string;
  readonly task: string;
  readonly project: string;
  readonly kedaluwarsa: number;
  readonly laju: TokenBucket;
  readonly lajuPesan: TokenBucket;
  readonly berkas: string;
  readonly digest: Buffer;
  sisaPending: number;
}

export interface OpsiTerbit {
  /** Spool masuk sesi (direktori sungguhan, bukan symlink). */
  dirSpool: string;
  slot: string;
  /** `%i` unit: id sesi. */
  sesi: string;
  /** uid slot (`seneschal-agent-<slot>`). */
  uid: number;
  task: string;
  /** Project task itu; diberikan daemon, tak pernah dari sesi. */
  project: string;
  ttlMs: number;
  laju?: Partial<BatasLaju>;
}

const bilBulat = (n: number, min: number, maks: number) =>
  Number.isInteger(n) && n >= min && n <= maks;

function tulisBaru(dir: string, path: string, isi: string): void {
  const tidakValid = () =>
    new GalatJembatan("KAP_TIDAK_VALID", "berkas kapabilitas tak bisa dibuat");
  let fd: number;
  try {
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) throw tidakValid();
    fd = openSync(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
  } catch {
    throw tidakValid();
  }
  try {
    writeSync(fd, isi);
  } catch {
    try {
      unlinkSync(path);
    } catch {}
    throw tidakValid();
  } finally {
    closeSync(fd);
  }
}

export class RegistriKapabilitas {
  private readonly daftar = new Map<string, Kapabilitas>();

  constructor(
    readonly sekarang: () => number = Date.now,
    /** Awalan jalur cgroup unit sesi, tanpa `/` akhir; bisa kosong (unit tepat di akar). */
    readonly awalanCgroup: string = AWALAN_CGROUP_BAWAAN,
  ) {
    if (
      !/^(\/[A-Za-z0-9_.:@\\-]+)*$/.test(awalanCgroup) ||
      awalanCgroup.split("/").some((c) => c === "." || c === "..")
    )
      throw new GalatJembatan("KAP_TIDAK_VALID", "awalan cgroup tidak valid");
  }

  /** Buat token acak 256 bit, tulis ke spool (0600, `O_EXCL|O_NOFOLLOW`), daftarkan. */
  terbitkan(o: OpsiTerbit): { id: string; path: string } {
    const l = { ...LAJU_BAWAAN, ...o.laju };
    const sah =
      RE_SLOT.test(o.slot) &&
      RE_SESI.test(o.sesi) &&
      RE_TASK.test(o.task) &&
      RE_PROJECT.test(o.project) &&
      bilBulat(o.uid, 1, 2 ** 32 - 2) &&
      bilBulat(o.ttlMs, 1, 86_400_000) &&
      bilBulat(l.burst, 1, 1000) &&
      bilBulat(l.perMenit, 1, 6000) &&
      bilBulat(l.maksPending, 0, 1000) &&
      bilBulat(l.pesanBurst, 1, 10_000) &&
      bilBulat(l.pesanPerMenit, 1, 600_000);
    // M5b-5: `claude` dan shim berjalan di unit KOTAK (MS1b-5: unit luar `seneschal-sesi-<slot>@` hanya
    // menjalankan pra/pasca sebagai root lalu men-start kotak), jadi cgroup peer = unit kotak.
    const unit = `seneschal-kotak-${o.slot}@${o.sesi}.service`;
    if (!sah || this.daftar.has(unit))
      throw new GalatJembatan("KAP_TIDAK_VALID", "argumen tidak valid");
    const token = randomBytes(32).toString("hex");
    const path = join(o.dirSpool, `jembatan.${o.sesi}.kap`);
    tulisBaru(o.dirSpool, path, token);
    this.daftar.set(unit, {
      id: unit,
      uid: o.uid,
      unit,
      task: o.task,
      project: o.project,
      kedaluwarsa: this.sekarang() + o.ttlMs,
      laju: new TokenBucket(l.burst, l.perMenit, this.sekarang),
      lajuPesan: new TokenBucket(l.pesanBurst, l.pesanPerMenit, this.sekarang),
      berkas: path,
      digest: createHash("sha256").update(token).digest(),
      sisaPending: l.maksPending,
    });
    return { id: unit, path };
  }

  /** Cari lewat `timingSafeEqual` pada sidik, tanpa keluar dini; kedaluwarsa = dicabut. */
  cari(token: string): Kapabilitas | undefined {
    if (!RE_TOKEN.test(token)) return undefined;
    const d = createHash("sha256").update(token).digest();
    let hasil: Kapabilitas | undefined;
    for (const k of this.daftar.values()) if (timingSafeEqual(d, k.digest)) hasil = k;
    return hasil && this.sah(hasil) ? hasil : undefined;
  }

  /**
   * Kapabilitas terdaftar yang dimiliki peer ini (uid + jalur cgroup persis). Sengaja tak memeriksa
   * kedaluwarsa: yang kedaluwarsa tetap lolos sampai jabat tangan, lalu `cari()` mencabutnya.
   */
  untukPeer(p: InfoPeer): Kapabilitas | undefined {
    for (const k of this.daftar.values()) if (this.cocok(k, p)) return k;
    return undefined;
  }

  cocok(k: Kapabilitas, p: InfoPeer): boolean {
    return peerCocok(k, p, this.awalanCgroup);
  }

  /** Masih terdaftar dan belum kedaluwarsa; yang kedaluwarsa dicabut sekalian. */
  sah(k: Kapabilitas): boolean {
    if (this.daftar.get(k.id) !== k) return false;
    if (this.sekarang() < k.kedaluwarsa) return true;
    this.cabut(k.id);
    return false;
  }

  /**
   * #93 S2: telusuri SELURUH daftar (bukan hanya yang punya koneksi) dan cabut yang kedaluwarsa (memori +
   * berkas) lewat `sah(k)`. Kembalian = id yang dicabut. Dipanggil `ServerJembatan.sapuKedaluwarsa`.
   */
  sapu(): string[] {
    const dicabut: string[] = [];
    for (const k of [...this.daftar.values()]) if (!this.sah(k)) dicabut.push(k.id);
    return dicabut;
  }

  /**
   * S2 #112: ada kapabilitas SAH untuk unit kotak slot ini (pemeriksa peer slot tanpa kapabilitas menolak
   * tanpa fork helper).
   */
  punyaSlot(slot: string): boolean {
    for (const k of [...this.daftar.values()])
      if (kapMilikSlot(k, slot) && this.sah(k)) return true;
    return false;
  }

  /** Kapabilitas ber-id ini masih terdaftar dan belum kedaluwarsa (yang kedaluwarsa dicabut sekalian). */
  berlakuId(id: string): boolean {
    const k = this.daftar.get(id);
    return k !== undefined && this.sah(k);
  }

  /** Cabut saat sesi selesai: hapus dari memori dan berkasnya. */
  cabut(id: string): void {
    const k = this.daftar.get(id);
    if (!k) return;
    this.daftar.delete(id);
    try {
      unlinkSync(k.berkas);
    } catch {}
  }
}

/** S1 #112: kapabilitas milik slot `slot` (unit `seneschal-kotak-<slot>@…`). */
export const kapMilikSlot = (k: Pick<Kapabilitas, "unit">, slot: string): boolean =>
  k.unit.startsWith(`seneschal-kotak-${slot}@`);

/** Slot dari id kapabilitas (`seneschal-kotak-<slot>@<sesi>.service`); `undefined` bila bukan bentuk itu. */
export const slotDariKap = (id: unknown): string | undefined =>
  typeof id === "string" ? /^seneschal-kotak-([a-z][a-z0-9]{0,15})@/.exec(id)?.[1] : undefined;

/** R2: uid peer = uid slot DAN jalur cgroup pid peer = `<awalan>/<unit pemilik kapabilitas>` persis. */
export const peerCocok = (
  k: Kapabilitas,
  p: InfoPeer,
  awalan: string = AWALAN_CGROUP_BAWAAN,
): boolean => p.uid === k.uid && jalurCgroup(p.cgroup) === `${awalan}/${k.unit}`;
