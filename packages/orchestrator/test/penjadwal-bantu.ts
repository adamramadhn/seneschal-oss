import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";

const dibuat: string[] = [];

/** Direktori sementara kanonik (0700); dibersihkan setelah tiap tes (tmpfs /tmp terhitung memori cgroup). */
export function dirSementara(): string {
  const d = mkdtempSync(join(realpathSync(tmpdir()), "seneschal-jadwal-"));
  dibuat.push(d);
  return d;
}

export function pasangBersih(): void {
  afterEach(() => {
    for (const d of dibuat.splice(0)) rmSync(d, { recursive: true, force: true });
  });
}

export const bukanRoot = process.getuid?.() !== 0;
