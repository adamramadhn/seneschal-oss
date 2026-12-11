import { types } from "node:util";
import { GalatRunner } from "../galat.js";
import { type Peluncur, PeluncurLokal } from "../peluncur.js";

/**
 * Daftar IZIN peluncur sandbox slot `rev` (M3b-4) dan `plan` (M4). Modul DALAM: sengaja tidak diekspor
 * dari `src/index.ts`; hanya peluncur systemd (M5a2) yang memanggil `daftarkanPeluncurSandbox`.
 */

/** Slot sandbox yang punya daftar izin peluncur (§4.2): reviewer dan perencana. */
export type SlotSandbox = "rev" | "plan";

/** Peluncur sandbox: `sandbox` (slot) dan `jalankan` wajib properti DATA milik objek itu sendiri. */
export interface PeluncurSandbox<S extends SlotSandbox = SlotSandbox> extends Peluncur {
  readonly sandbox: S;
}
/** Nama lama (M3b-4). */
export type PeluncurSandboxRev = PeluncurSandbox<"rev">;

type Jalankan = Peluncur["jalankan"];

/** Slot + fungsi `jalankan` yang diperiksa saat pendaftaran, terikat ke objeknya; dipakai apa adanya. */
const TERDAFTAR = new WeakMap<object, { slot: SlotSandbox; jalankan: Jalankan }>();

const tidakValid = (pesan: string) => new GalatRunner("ARGUMEN_TIDAK_VALID", pesan);

/**
 * Daftarkan peluncur sandbox. Ditolak: bukan objek, Proxy, instance `PeluncurLokal` (uid daemon), atau
 * `sandbox`/`jalankan` yang bukan properti data milik sendiri (getter/warisan prototipe). Objek dibekukan,
 * dan fungsi yang dicek disimpan terikat, jadi mutasi atau getter sesudahnya tak mengubah yang dipakai.
 */
export function daftarkanPeluncurSandbox<T extends PeluncurSandbox>(p: T): T {
  if (typeof p !== "object" || p === null || types.isProxy(p))
    throw tidakValid("peluncur sandbox harus objek biasa (bukan Proxy)");
  if (p instanceof PeluncurLokal) throw tidakValid("PeluncurLokal bukan sandbox");
  const sandbox = Object.getOwnPropertyDescriptor(p, "sandbox");
  const jalankan = Object.getOwnPropertyDescriptor(p, "jalankan");
  if (!sandbox || !("value" in sandbox) || (sandbox.value !== "rev" && sandbox.value !== "plan"))
    throw tidakValid("penanda sandbox harus properti data `rev` atau `plan`");
  if (!jalankan || !("value" in jalankan) || typeof jalankan.value !== "function")
    throw tidakValid("jalankan harus properti data berupa fungsi");
  Object.freeze(p);
  TERDAFTAR.set(p, {
    slot: sandbox.value as SlotSandbox,
    jalankan: (jalankan.value as Jalankan).bind(p),
  });
  return p;
}

/** Slot tempat `p` terdaftar sebagai sandbox; `undefined` = bukan sandbox terdaftar. */
export function slotSandbox(p: unknown): SlotSandbox | undefined {
  return typeof p === "object" && p !== null ? TERDAFTAR.get(p)?.slot : undefined;
}

/**
 * Fungsi `jalankan` tersimpan untuk peluncur terdaftar DI SLOT `slot`; `undefined` = bukan sandbox
 * terdaftar, atau sandbox slot lain (peluncur reviewer tak bisa dipakai perencana, dan sebaliknya).
 */
export function jalankanSandbox(p: unknown, slot: SlotSandbox): Jalankan | undefined {
  const t = typeof p === "object" && p !== null ? TERDAFTAR.get(p) : undefined;
  return t?.slot === slot ? t.jalankan : undefined;
}
