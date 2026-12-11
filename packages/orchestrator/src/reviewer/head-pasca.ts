import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";

/**
 * W2 review #111 (Z18): berkas HEAD clone rev/plan yang dicatat helper PASCA (root) sesudah giliran
 * (`akar/<slot>/<id>/klon.head`, root:seneschal 0440). Daemon tak menjalankan git pada clone milik slot.
 */
export interface HeadPasca {
  berkas: string;
  /** Pemilik wajib berkas (produksi 0 = root; tes: uid proses). */
  uidPemilik: number;
}

/**
 * SHA dari berkas HEAD pasca: O_NOFOLLOW|O_NONBLOCK, berkas biasa satu tautan milik `uidPemilik`, tanpa izin
 * tulis grup/lain, ≤ 64 byte, isi tepat `<40 hex>\n`. Selainnya (tak ada, basi dihapus helper, bentuk salah)
 * → `null` (pemanggil: `KLON_BERUBAH`). Tak pernah menjalankan git.
 */
export function bacaHeadPasca(h: HeadPasca): string | null {
  let fd: number;
  try {
    fd = openSync(h.berkas, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    if (
      !st.isFile() ||
      st.nlink !== 1 ||
      st.uid !== h.uidPemilik ||
      (st.mode & 0o022) !== 0 ||
      st.size > 64
    )
      return null;
    const buf = Buffer.alloc(65);
    const n = readSync(fd, buf, 0, 65, 0);
    const isi = buf.subarray(0, n).toString("latin1");
    return /^[0-9a-f]{40}\n$/.test(isi) ? isi.slice(0, 40) : null;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}
