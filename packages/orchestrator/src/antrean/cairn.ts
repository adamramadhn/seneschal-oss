import { CABANG_BASE } from "../git/cabang.js";
import * as v from "./validasi.js";

/** Subset `QueueItem` Cairn. `pr`/`head_sha` baru ada setelah MC2; kini selalu `undefined`. */
export interface ItemAntrean {
  task: string;
  repo: string;
  status: "waiting" | "ready" | "ci" | "merged" | "halted";
  urutan: number;
  /** Waktu perubahan status terakhir (ISO); untuk item `ci` = saat masuk `ci`. */
  diperbarui: string;
  pr?: number;
  head_sha?: string;
}

export type KunciAntrean = { repo: string; token: string };

export interface TransisiAntrean {
  status: "ci" | "merged" | "halted";
  token: string;
  alasan?: string;
  /** MC2: hanya dikirim bila `mc2` aktif. */
  head_sha?: string;
  merge_sha?: string;
}

/** Permukaan Cairn untuk proses antrean, dengan token peran `system`. */
export interface KlienAntrean {
  daftar(): Promise<ItemAntrean[]>;
  /** `null` = kunci dipegang pihak lain (409); galat lain melempar. */
  ambilKunci(repo: string, holder: string, ttlDetik: number): Promise<KunciAntrean | null>;
  /** Heartbeat: juga bukti kunci masih dipegang (galat = tidak memegang). */
  perpanjangKunci(k: KunciAntrean, ttlDetik: number): Promise<void>;
  lepasKunci(k: KunciAntrean): Promise<void>;
  transisi(task: string, t: TransisiAntrean, idempotencyKey?: string): Promise<void>;
  /** Enqueue SEKALI per task (R5): `Idempotency-Key` = task + head saat enqueue. */
  enqueue(task: string, head: string, dependsOn?: readonly string[], pr?: number): Promise<void>;
}

export class GalatCairn extends Error {
  constructor(
    readonly status: number,
    readonly kode: string,
    /** `error.detail.aturan` Cairn (mis. 409 `anak_beda`), hanya `[a-z_]{1,40}`; selain itu tak diisi. */
    readonly aturan?: string,
  ) {
    super(`cairn ${status} ${kode}`);
  }
}

export interface KonfigKlienCairn {
  /** URL dasar Cairn dan token peran `system`. */
  url: string;
  token: string;
  /** Cairn sudah memuat MC2 (`pr`/`head_sha`/`merge_sha` di antrean). Bawaan `false`: field TIDAK dikirim
   * (zod Cairn kini membuang field tak dikenal tanpa galat, jadi mengirimnya = dukungan palsu). */
  mc2?: boolean;
  fetch?: typeof fetch;
  batasWaktuMs?: number;
}

/** `task` masuk ke path URL: hanya `T-n` (tanpa `..`, `/`, dsb.). */
function taskSah(t: string): string {
  if (!v.RE_TASK_GERBANG.test(t)) throw new GalatCairn(0, "ARGUMEN_TIDAK_VALID");
  return t;
}

function tolakBentuk(): never {
  throw new GalatCairn(200, "BENTUK_TIDAK_VALID");
}
const STATUS = new Set(["waiting", "ready", "ci", "merged", "halted"]);

function bacaItem(x: unknown): ItemAntrean {
  const o = v.objek(x);
  const status = v.str(o, "status");
  if (!STATUS.has(status)) throw new v.TakValid();
  const opsional = (k: string) => (Object.hasOwn(o, k) ? v.baca(o, k) : undefined);
  const pr = opsional("pr");
  const head = opsional("head_sha");
  return {
    task: taskSah(v.str(o, "task")),
    repo: v.str(o, "repo"),
    status: status as ItemAntrean["status"],
    urutan: v.bulat(o, "urutan", 0),
    diperbarui: v.str(o, "diperbarui"),
    ...(pr != null && { pr: v.bulat({ pr }, "pr", 1) }),
    ...(head != null && { head_sha: v.shaNilai(head) }),
  };
}

/** Klien HTTP `KlienAntrean` untuk API REST Cairn (`/ledger/queue`, `/ledger/locks`). */
export class KlienCairnHttp implements KlienAntrean {
  private readonly asal: string;
  private readonly awalan: string;

  /** `url` boleh berawalan path (mis. di balik proxy `/cairn`); query/fragmen/kredensial ditolak. */
  constructor(private readonly c: KonfigKlienCairn) {
    const u = URL.canParse(c.url) ? new URL(c.url) : null;
    // `//` di path akan dibaca sebagai URL relatif-protokol (host lain) saat digabung: tolak.
    const ok =
      u &&
      /^https?:$/.test(u.protocol) &&
      !u.search &&
      !u.hash &&
      !u.username &&
      !u.password &&
      !u.pathname.includes("//");
    if (!u || !ok) throw new GalatCairn(0, "ARGUMEN_TIDAK_VALID");
    this.asal = u.origin;
    this.awalan = u.pathname.replace(/\/+$/, "");
  }

  private async kirim(metode: "GET" | "POST", jalur: string, body?: unknown, idem?: string) {
    const { fetch: f = fetch, batasWaktuMs = 30_000 } = this.c;
    const url = new URL(this.awalan + jalur, this.asal);
    // Token `system` hanya boleh ke asal yang dikonfigurasi (review #33).
    if (url.origin !== this.asal) throw new GalatCairn(0, "ARGUMEN_TIDAK_VALID");
    const r = await f(url, {
      method: metode,
      headers: {
        authorization: `Bearer ${this.c.token}`,
        "x-cairn-actor": "seneschal-antrean",
        ...(body !== undefined && { "content-type": "application/json" }),
        ...(idem && { "idempotency-key": idem }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(batasWaktuMs),
    });
    const teks = await r.text();
    let isi: unknown;
    try {
      isi = teks ? JSON.parse(teks) : null;
    } catch {
      throw new GalatCairn(r.status, "BUKAN_JSON");
    }
    if (!r.ok) {
      const e = (isi as { error?: { kode?: unknown; detail?: { aturan?: unknown } } })?.error;
      const kode = e?.kode;
      const aturan = e?.detail?.aturan;
      throw new GalatCairn(
        r.status,
        typeof kode === "string" ? kode : "HTTP",
        typeof aturan === "string" && /^[a-z_]{1,40}$/.test(aturan) ? aturan : undefined,
      );
    }
    return isi;
  }

  /**
   * Permintaan mentah ke Cairn dengan token yang sama (untuk `klienApproval`, M3c). Jalur relatif
   * terhadap URL dasar; asal lain ditolak sebelum token dikirim.
   */
  kirimApi(metode: "GET" | "POST", jalur: string, body?: unknown, idem?: string): Promise<unknown> {
    return this.kirim(metode, jalur, body, idem);
  }

  async daftar(): Promise<ItemAntrean[]> {
    const isi = await this.kirim("GET", "/ledger/queue");
    return v.amankan(() => v.daftar(isi, 0, 10_000).map(bacaItem), null) ?? tolakBentuk();
  }

  async ambilKunci(repo: string, holder: string, ttl: number): Promise<KunciAntrean | null> {
    try {
      const k = await this.kirim("POST", "/ledger/locks/acquire", { repo, holder, ttl_detik: ttl });
      const token = (k as { token?: unknown })?.token;
      if (typeof token !== "string" || token === "") tolakBentuk();
      return { repo, token };
    } catch (e) {
      if (e instanceof GalatCairn && e.status === 409) return null;
      throw e;
    }
  }

  async perpanjangKunci(k: KunciAntrean, ttl: number): Promise<void> {
    await this.kirim("POST", "/ledger/locks/heartbeat", { ...k, ttl_detik: ttl });
  }

  async lepasKunci(k: KunciAntrean): Promise<void> {
    await this.kirim("POST", "/ledger/locks/release", k);
  }

  async transisi(task: string, t: TransisiAntrean, idem?: string): Promise<void> {
    const { head_sha, merge_sha, ...dasar } = t;
    const body = this.c.mc2 ? t : dasar;
    await this.kirim("POST", `/ledger/queue/${taskSah(task)}/transition`, body, idem);
  }

  async enqueue(task: string, head: string, dependsOn: readonly string[] = [], pr?: number) {
    if (!v.RE_TASK_GERBANG.test(task) || !v.RE_SHA_GERBANG.test(head))
      throw new GalatCairn(0, "ARGUMEN_TIDAK_VALID");
    const body = {
      task,
      branch: `seneschal/${task}`,
      base: CABANG_BASE,
      depends_on: [...dependsOn],
      ...(this.c.mc2 && { head_sha: head, ...(pr !== undefined && { pr }) }),
    };
    await this.kirim("POST", "/ledger/queue", body, `enqueue:${task}:${head}`);
  }
}
