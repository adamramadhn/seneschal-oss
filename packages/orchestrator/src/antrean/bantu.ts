/** Bantuan internal proses antrean (tidak diekspor dari `index.ts`). */
import * as v from "./validasi.js";

/** Promise dari pemanggilan yang mungkin melempar SINKRON (C6): galat apa pun jadi penolakan. */
export const coba = <T>(f: () => Promise<T>): Promise<T> => Promise.resolve().then(f);

/**
 * Field PR yang dibaca proses antrean (properti data milik sendiri); bentuk rusak → `null`.
 * `mergedBy` opsional: kunci tak ada atau bernilai `null` → `null` (W1 memperlakukannya sebagai tak cocok).
 */
export function bidangPR(m: unknown) {
  return v.amankan(() => {
    const o = v.objek(m);
    const mc = v.baca(o, "mergeCommit");
    const oid = mc === null ? null : v.baca(v.objek(mc), "oid");
    const mb = Object.hasOwn(o, "mergedBy") ? v.baca(o, "mergedBy") : null;
    const mergedBy = mb === null ? null : v.baca(v.objek(mb), "login");
    return { state: v.baca(o, "state"), base: v.baca(o, "baseRefName"), oid, mergedBy };
  }, null);
}
