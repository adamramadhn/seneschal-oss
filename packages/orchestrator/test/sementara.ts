// Direktori sementara tes yang dibersihkan di akhir berkas tes (review #105 S4): `afterAll(hapusDirSementara)`.
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dibuat: string[] = [];

export function dirSementara(awalan: string): string {
  const d = mkdtempSync(join(tmpdir(), awalan));
  dibuat.push(d);
  return d;
}

export function hapusDirSementara(): void {
  for (const d of dibuat.splice(0)) {
    try {
      chmodSync(d, 0o700);
    } catch {}
    rmSync(d, { recursive: true, force: true });
  }
}
