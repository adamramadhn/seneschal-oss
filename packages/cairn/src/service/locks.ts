import { randomUUID } from "node:crypto";
import { konflik } from "../domain/errors.js";
import { type Konteks, wajibIzin } from "../domain/peran.js";
import { parse, skemaKunciAcquire, skemaKunciToken } from "../domain/skema.js";
import type { Ledger } from "./ledger.js";

export interface KunciRepo {
  repo: string;
  token: string;
  holder: string;
  acquired: string;
  expires: string;
}

export type KunciPublik = Omit<KunciRepo, "token"> & { kedaluwarsa: boolean };

/**
 * Kunci per nilai repo (bagian 13.3). Hanya peran system (proses antrean) yang boleh memegang.
 * Lease bisa diperpanjang lewat heartbeat memakai token yang dikembalikan saat acquire.
 * Kunci yang lewat lease boleh direbut; perebutan dicatat sebagai event.
 */
export class Locks {
  constructor(private readonly l: Ledger) {}

  acquire(ctx: Konteks, input: unknown): KunciRepo {
    wajibIzin(ctx, "kunciRepo");
    const v = parse(skemaKunciAcquire, input);
    return this.l.core.tx(() => {
      const ada = this.row(v.repo);
      const sekarang = this.l.core.now();
      if (ada && new Date(ada.expires) > sekarang) {
        throw konflik(`repo ${v.repo} sedang dikunci oleh ${ada.holder}`, {
          holder: ada.holder,
          expires: ada.expires,
        });
      }
      if (ada) {
        this.l.core.event(ctx, "kunci.direbut", v.repo, {
          holder_lama: ada.holder,
          expires_lama: ada.expires,
        });
      }
      const kunci: KunciRepo = {
        repo: v.repo,
        token: randomUUID(),
        holder: v.holder,
        acquired: sekarang.toISOString(),
        expires: new Date(sekarang.getTime() + v.ttl_detik * 1000).toISOString(),
      };
      this.l.core.db
        .prepare(
          `INSERT INTO repo_lock (repo, token, holder, acquired, expires) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(repo) DO UPDATE SET token = excluded.token, holder = excluded.holder,
             acquired = excluded.acquired, expires = excluded.expires`,
        )
        .run(kunci.repo, kunci.token, kunci.holder, kunci.acquired, kunci.expires);
      this.l.core.event(ctx, "kunci.diambil", v.repo, { holder: v.holder, expires: kunci.expires });
      return kunci;
    });
  }

  heartbeat(ctx: Konteks, input: unknown): KunciRepo {
    wajibIzin(ctx, "kunciRepo");
    const v = parse(skemaKunciToken, input);
    return this.l.core.tx(() => {
      const k = this.wajibSah(v.repo, v.token);
      const expires = new Date(this.l.core.now().getTime() + v.ttl_detik * 1000).toISOString();
      this.l.core.db
        .prepare("UPDATE repo_lock SET expires = ? WHERE repo = ?")
        .run(expires, v.repo);
      return { ...k, expires };
    });
  }

  release(ctx: Konteks, input: unknown): { repo: string; dilepas: boolean } {
    wajibIzin(ctx, "kunciRepo");
    const v = parse(skemaKunciToken, input);
    return this.l.core.tx(() => {
      const k = this.row(v.repo);
      if (!k) return { repo: v.repo, dilepas: false };
      if (k.token !== v.token) throw konflik(`token kunci repo ${v.repo} tidak cocok`);
      this.lepas(ctx, v.repo, "release");
      return { repo: v.repo, dilepas: true };
    });
  }

  /** Memastikan token memegang kunci repo yang belum kedaluwarsa. Internal. */
  wajibSah(repo: string, token: string | undefined): KunciRepo {
    const k = this.row(repo);
    if (!k || !token || k.token !== token) {
      throw konflik(`tidak memegang kunci repo ${repo}`, { holder: k?.holder ?? null });
    }
    if (new Date(k.expires) <= this.l.core.now()) {
      throw konflik(`lease kunci repo ${repo} sudah lewat; ambil ulang kunci`, {
        expires: k.expires,
      });
    }
    return k;
  }

  /** Melepas kunci tanpa cek token (dipakai setelah wajibSah). Internal. */
  lepas(ctx: Konteks, repo: string, sebab: string): void {
    this.l.core.db.prepare("DELETE FROM repo_lock WHERE repo = ?").run(repo);
    this.l.core.event(ctx, "kunci.dilepas", repo, { sebab });
  }

  row(repo: string): KunciRepo | undefined {
    return this.l.core.db.prepare("SELECT * FROM repo_lock WHERE repo = ?").get(repo) as
      | KunciRepo
      | undefined;
  }

  list(): KunciPublik[] {
    const sekarang = this.l.core.now();
    return (
      this.l.core.db.prepare("SELECT * FROM repo_lock ORDER BY repo").all() as KunciRepo[]
    ).map(({ token: _, ...k }) => ({ ...k, kedaluwarsa: new Date(k.expires) <= sekarang }));
  }
}

export interface OpsiDenganKunci {
  ttlDetik?: number;
  /** Jeda antar percobaan acquire. */
  intervalMs?: number;
  /** Batas total menunggu kunci. */
  batasMs?: number;
}

/**
 * Menjalankan fn sambil memegang kunci repo: menunggu sampai kunci didapat, memperpanjang lease
 * secara berkala, dan selalu melepas kunci di akhir. Dipakai proses antrean saat push.
 */
export async function denganKunciRepo<T>(
  l: Ledger,
  ctx: Konteks,
  repo: string,
  holder: string,
  fn: (kunci: KunciRepo) => Promise<T>,
  opsi: OpsiDenganKunci = {},
): Promise<T> {
  const ttl = opsi.ttlDetik ?? 60;
  const interval = opsi.intervalMs ?? 50;
  const batas = Date.now() + (opsi.batasMs ?? 60_000);
  let kunci: KunciRepo | undefined;
  while (!kunci) {
    try {
      kunci = l.locks.acquire(ctx, { repo, holder, ttl_detik: ttl });
    } catch (e) {
      if ((e as { kode?: string }).kode !== "KONFLIK" || Date.now() > batas) throw e;
      await new Promise((r) => setTimeout(r, interval));
    }
  }
  const token = kunci.token;
  const detak = setInterval(
    () => {
      try {
        l.locks.heartbeat(ctx, { repo, token, ttl_detik: ttl });
      } catch {
        // Lease hilang; pelepasan di akhir akan gagal dengan KONFLIK dan dilaporkan.
      }
    },
    Math.max(1000, (ttl * 1000) / 3),
  );
  try {
    return await fn(kunci);
  } finally {
    clearInterval(detak);
    l.locks.release(ctx, { repo, token });
  }
}
