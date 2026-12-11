import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { bundleBasis, konfigGit, segarkanMirror, siapkanMirror } from "../../src/index.js";

const ENV = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};

/** git biasa untuk menyiapkan fixture (BUKAN jalur daemon). */
export function g(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, env: ENV, encoding: "utf8" }).trim();
}

/** Direktori sementara; dihapus setelah tiap tes (/tmp = tmpfs, ikut batas memori cgroup). */
const sementara: string[] = [];
afterEach(() => {
  for (const d of sementara.splice(0)) rmSync(d, { recursive: true, force: true });
});
export function dirBaru(): string {
  const d = mkdtempSync(join(tmpdir(), "seneschal-git-"));
  sementara.push(d);
  return d;
}

export function commit(kerja: string, berkas: string, isi: string | Buffer, pesan = "c"): string {
  writeFileSync(join(kerja, berkas), isi);
  g(kerja, "add", "-A");
  g(kerja, "commit", "-qm", pesan);
  return g(kerja, "rev-parse", "HEAD");
}

/** Repo asal lokal → mirror → bundle basis → clone kerja di branch `seneschal/T-7`. */
export async function lingkungan(task = "T-7") {
  const akar = dirBaru();
  const asal = join(akar, "asal");
  mkdirSync(asal);
  g(asal, "init", "-q", "-b", "main");
  commit(asal, "README.md", "halo\n", "awal");
  const k = konfigGit({ batasWaktuMs: 30_000 });
  const mirror = join(akar, "mirror.git");
  const masuk = join(akar, "masuk");
  const keluar = join(akar, "keluar");
  const karantina = join(akar, "karantina");
  for (const d of [masuk, keluar, karantina]) mkdirSync(d, { mode: 0o700 });
  await siapkanMirror(k, mirror);
  await segarkanMirror(k, mirror, asal);
  const basis = await bundleBasis(k, mirror, join(masuk, "basis.bundle"));
  const kerja = join(akar, "kerja");
  g(akar, "clone", "-q", join(masuk, "basis.bundle"), kerja);
  g(kerja, "checkout", "-qb", `seneschal/${task}`);
  /** Bundle keluaran sesi (default: hanya ref task, basis sebagai prasyarat). */
  const bundelKeluar = (nama = "hasil.bundle", ...ref: string[]) =>
    g(
      kerja,
      "bundle",
      "create",
      "-q",
      join(keluar, nama),
      ...(ref.length ? ref : [`${basis}..seneschal/${task}`]),
    );
  return { akar, asal, k, mirror, masuk, keluar, karantina, basis, kerja, task, bundelKeluar };
}
