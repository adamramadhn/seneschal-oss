import { randomUUID } from "node:crypto";

export interface OpsiKlien {
  /** Alamat server Cairn, mis. http://127.0.0.1:7420 */
  url: string;
  /** Token peran (untuk agent: token agent). */
  token: string;
  /** Nama pelaku untuk event (informasi saja). */
  pelaku?: string;
  fetch?: typeof fetch;
  /** Jumlah percobaan untuk galat jaringan / 502-504. */
  percobaan?: number;
  jedaMs?: number;
}

export class GalatCairn extends Error {
  constructor(
    readonly status: number,
    readonly kode: string,
    pesan: string,
    readonly detail: unknown,
  ) {
    super(pesan);
    this.name = "GalatCairn";
  }
}

const SEMENTARA = new Set([502, 503, 504]);

/**
 * Klien REST Cairn. POST yang membuat sesuatu selalu membawa Idempotency-Key; permintaan diulang
 * dengan kunci yang sama saat jaringan gagal, sehingga pengulangan tidak membuat duplikat.
 */
export class KlienCairn {
  private readonly f: typeof fetch;

  constructor(private readonly o: OpsiKlien) {
    this.f = o.fetch ?? fetch;
  }

  get<T>(path: string): Promise<T> {
    return this.kirim<T>("GET", path);
  }

  post<T>(path: string, body: unknown, idempotencyKey?: string): Promise<T> {
    return this.kirim<T>("POST", path, body, idempotencyKey);
  }

  /** POST pembuat dengan Idempotency-Key (dibuat otomatis bila tidak diberikan). */
  buat<T>(path: string, body: unknown, idempotencyKey?: string): Promise<T> {
    return this.kirim<T>("POST", path, body, idempotencyKey ?? randomUUID());
  }

  private async kirim<T>(method: string, path: string, body?: unknown, kunci?: string): Promise<T> {
    const percobaan = this.o.percobaan ?? 3;
    const bolehUlang = method === "GET" || kunci !== undefined;
    let galat: unknown;
    for (let i = 0; i < percobaan; i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, (this.o.jedaMs ?? 200) * i));
      let res: Response;
      try {
        res = await this.f(new URL(path, this.o.url), {
          method,
          headers: {
            authorization: `Bearer ${this.o.token}`,
            "x-cairn-actor": this.o.pelaku ?? "cairn-mcp",
            ...(body !== undefined ? { "content-type": "application/json" } : {}),
            ...(kunci ? { "idempotency-key": kunci } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch (e) {
        galat = e;
        if (bolehUlang) continue;
        throw e;
      }
      if (SEMENTARA.has(res.status) && bolehUlang && i < percobaan - 1) continue;
      const isi = (await res.json().catch(() => ({}))) as {
        error?: { kode: string; pesan: string; detail: unknown };
      };
      if (!res.ok) {
        const e = isi.error ?? { kode: "HTTP", pesan: `HTTP ${res.status}`, detail: null };
        throw new GalatCairn(res.status, e.kode, e.pesan, e.detail);
      }
      return isi as T;
    }
    throw galat;
  }
}
