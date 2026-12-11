import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { bersihkanLog, GalatGit, KlienGh, konfigGit } from "../../src/index.js";
import { commit, dirBaru, g } from "../git/helpers.js";

const GH_PALSU = join(dirname(fileURLToPath(import.meta.url)), "gh-palsu.mjs");
const SHA = "a".repeat(40);

/** Mirror dengan `refs/karantina/T-7` di atas `main`, plus remote bare lokal (pengganti GitHub). */
async function siapkan(opsi: { batasLogByte?: number } = {}) {
  const akar = dirBaru();
  const fake = join(akar, "fake");
  mkdirSync(fake);
  chmodSync(GH_PALSU, 0o755);
  const remote = join(akar, "remote.git");
  g(akar, "init", "-q", "-b", "main", "--bare", remote);
  const kerja = join(akar, "kerja");
  mkdirSync(kerja);
  g(kerja, "init", "-q", "-b", "main");
  const basis = commit(kerja, "a.txt", "1\n");
  const mirror = join(akar, "mirror.git");
  g(akar, "clone", "-q", "--bare", kerja, mirror);
  g(kerja, "remote", "add", "o", remote);
  g(kerja, "push", "-q", "o", "main");
  const karantina = (isi: string, dasar = basis) => {
    const c = g(kerja, "commit-tree", g(kerja, "write-tree"), "-p", dasar, "-m", isi);
    g(kerja, "push", "-q", mirror, `+${c}:refs/karantina/T-7`);
    return c;
  };
  const klien = new KlienGh({
    repo: "pemilik/repo",
    git: konfigGit(),
    mirror,
    urlRemote: remote,
    gh: GH_PALSU,
    envTambahan: { FAKE_DIR: fake },
    ...opsi,
  });
  const catatan = () =>
    readFileSync(join(fake, "catatan.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { argv: string[]; stdin: string; env: Record<string, string> });
  return { akar, fake, remote, kerja, basis, mirror, karantina, klien, catatan };
}

describe("push seneschal/T-n", () => {
  it("fast-forward diterima; non-fast-forward ditolak (PUSH_DITOLAK) dan branch remote utuh", async () => {
    const s = await siapkan();
    const c1 = s.karantina("satu");
    await s.klien.push("T-7");
    expect(g(s.remote, "rev-parse", "refs/heads/seneschal/T-7")).toBe(c1);
    const c2 = s.karantina("dua", c1);
    await s.klien.push("T-7");
    expect(g(s.remote, "rev-parse", "refs/heads/seneschal/T-7")).toBe(c2);
    s.karantina("cabang lain", s.basis); // bukan keturunan c2
    await expect(s.klien.push("T-7")).rejects.toMatchObject({ kode: "PUSH_DITOLAK" });
    expect(g(s.remote, "rev-parse", "refs/heads/seneschal/T-7")).toBe(c2);
  });

  it("task tak valid ditolak sebelum menjalankan apa pun", async () => {
    const s = await siapkan();
    await expect(s.klien.push("T-7:refs/heads/main")).rejects.toBeInstanceOf(GalatGit);
  });
});

describe("buka PR (gh palsu)", () => {
  it("membuat PR: base main, head seneschal/T-n, badan lewat stdin; tak pernah merge/admin", async () => {
    const s = await siapkan();
    const pr = await s.klien.bukaPR("T-7", "T-7: ubah sesuatu", "badan PR\n");
    expect(pr).toEqual({ nomor: 42, url: "https://github.com/pemilik/repo/pull/42" });
    const c = s.catatan();
    const buat = c.find((x) => x.argv[1] === "create");
    expect(buat?.argv).toEqual(
      expect.arrayContaining(["-R", "pemilik/repo", "--base", "main", "--head", "seneschal/T-7"]),
    );
    expect(buat?.argv).toContain("--title=T-7: ubah sesuatu");
    expect(buat?.stdin).toBe("badan PR\n");
    expect(c.flatMap((x) => x.argv)).not.toContain("--admin");
    expect(c.some((x) => x.argv[1] === "merge")).toBe(false);
  });

  it("satu task = satu PR: PR yang sudah ada dikembalikan, tidak dibuat ulang", async () => {
    const s = await siapkan();
    writeFileSync(
      join(s.fake, "pr-list.json"),
      JSON.stringify([
        {
          number: 7,
          url: "https://github.com/pemilik/repo/pull/7",
          isCrossRepository: false,
          baseRefName: "main",
        },
      ]),
    );
    expect(await s.klien.bukaPR("T-7", "judul", "isi")).toEqual({
      nomor: 7,
      url: "https://github.com/pemilik/repo/pull/7",
    });
    expect(s.catatan().some((x) => x.argv[1] === "create")).toBe(false);
  });

  it("#79 C2: PR fork (isCrossRepository) / base lain tak dipakai ulang → PR baru; dua PR milik → GH_GAGAL", async () => {
    const s = await siapkan();
    const pr = (number: number, isCrossRepository: boolean, baseRefName = "main") => ({
      number,
      url: `https://github.com/pemilik/repo/pull/${number}`,
      isCrossRepository,
      baseRefName,
    });
    writeFileSync(
      join(s.fake, "pr-list.json"),
      JSON.stringify([pr(5, true), pr(6, false, "lain")]),
    );
    expect(await s.klien.bukaPR("T-7", "judul", "isi")).toEqual({
      nomor: 42,
      url: "https://github.com/pemilik/repo/pull/42",
    });
    writeFileSync(join(s.fake, "pr-list.json"), JSON.stringify([pr(7, false), pr(8, false)]));
    await expect(s.klien.bukaPR("T-7", "judul", "isi")).rejects.toMatchObject({ kode: "GH_GAGAL" });
    writeFileSync(join(s.fake, "pr-list.json"), JSON.stringify([{ number: 7, url: "x" }]));
    await expect(s.klien.bukaPR("T-7", "judul", "isi")).rejects.toMatchObject({ kode: "GH_GAGAL" });
  });

  it("#92 catatan: daftar PR sepanjang --limit (mungkin terpotong) → GH_GAGAL, bukan PR baru", async () => {
    const s = await siapkan();
    const fork = (n: number) => ({
      number: n,
      url: `https://github.com/pemilik/repo/pull/${n}`,
      isCrossRepository: true,
      baseRefName: "main",
    });
    const daftar = Array.from({ length: 100 }, (_, i) => fork(i + 1));
    writeFileSync(join(s.fake, "pr-list.json"), JSON.stringify(daftar));
    await expect(s.klien.bukaPR("T-7", "judul", "isi")).rejects.toMatchObject({ kode: "GH_GAGAL" });
    expect(s.catatan().some((x) => x.argv[1] === "create")).toBe(false);
    const list = s.catatan().find((x) => x.argv[1] === "list");
    expect(list?.argv[(list?.argv.indexOf("--limit") ?? 0) + 1]).toBe("100");
    writeFileSync(join(s.fake, "pr-list.json"), JSON.stringify(daftar.slice(0, 99)));
    expect(await s.klien.bukaPR("T-7", "judul", "isi")).toMatchObject({ nomor: 42 });
  });

  it("#79 S1: judul PR dengan bidi/zero-width → ARGUMEN_TIDAK_VALID sebelum gh", async () => {
    const s = await siapkan();
    for (const j of ["a\u202eb", "a\u200bb", "a\u2028b"])
      await expect(s.klien.bukaPR("T-7", j, "i")).rejects.toMatchObject({
        kode: "ARGUMEN_TIDAK_VALID",
      });
    expect(existsSync(join(s.fake, "catatan.jsonl"))).toBe(false); // gh tak pernah dipanggil
  });

  it("keluaran gh tak dikenal → GH_GAGAL; judul bermasalah → ARGUMEN_TIDAK_VALID", async () => {
    const s = await siapkan();
    writeFileSync(join(s.fake, "pr-url.txt"), "bukan url");
    await expect(s.klien.bukaPR("T-7", "j", "i")).rejects.toMatchObject({ kode: "GH_GAGAL" });
    await expect(s.klien.bukaPR("T-7", "baris\nbaru", "i")).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
  });
});

/** Id workflow uji yang stabil per nama (nama sama = workflow sama). */
const idWf = (wf: string) =>
  1000 + ([...wf].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) % 100_000);

describe("log CI (gh palsu)", () => {
  const run = (kesimpulan: string, status = "completed") =>
    JSON.stringify([
      {
        databaseId: 99,
        status,
        conclusion: kesimpulan,
        headSha: SHA,
        headBranch: "seneschal/T-7",
        event: "pull_request",
        workflowName: "ci",
        workflowDatabaseId: 500,
      },
    ]);

  it("run gagal: log dipotong ke EKOR (batas), ditandai tak tepercaya", async () => {
    const s = await siapkan({ batasLogByte: 1000 });
    writeFileSync(join(s.fake, "run-list.json"), run("failure"));
    writeFileSync(
      join(s.fake, "run-log.txt"),
      `${"awal\n".repeat(20_000)}GALAT AKHIR: tes gagal\n`,
    );
    const log = await s.klien.logCI("T-7", SHA);
    expect(log).toMatchObject({
      runId: 99,
      kesimpulan: "failure",
      terpotong: true,
      takTepercaya: true,
    });
    expect(log?.teks.length).toBeLessThanOrEqual(1000);
    expect(log?.teks.endsWith("GALAT AKHIR: tes gagal\n")).toBe(true);
    const view = s.catatan().find((x) => x.argv[1] === "view");
    expect(view?.argv).toEqual(expect.arrayContaining(["99", "--log-failed"]));
  });

  it("log kecil tidak dipotong; run sukses/berjalan tidak mengambil log; belum ada run → null", async () => {
    const s = await siapkan();
    expect(await s.klien.logCI("T-7", SHA)).toBeNull();
    writeFileSync(join(s.fake, "run-list.json"), run("failure"));
    writeFileSync(join(s.fake, "run-log.txt"), "pendek\n");
    expect(await s.klien.logCI("T-7", SHA)).toMatchObject({ teks: "pendek\n", terpotong: false });
    for (const [k, st] of [
      ["success", "completed"],
      ["", "in_progress"],
    ] as const) {
      writeFileSync(join(s.fake, "run-list.json"), run(k, st));
      expect(await s.klien.logCI("T-7", SHA)).toMatchObject({
        teks: "",
        terpotong: false,
        takTepercaya: true,
      });
    }
    expect(s.catatan().filter((x) => x.argv[1] === "view")).toHaveLength(1);
  });

  it("#20: beberapa run untuk SHA: run GAGAL diutamakan atas run sukses/berjalan yang lebih baru", async () => {
    const s = await siapkan();
    // Tiap run workflow sendiri (wf<id>) agar pengelompokan per workflow tak menyatukannya.
    const r = (id: number, status: string, conclusion: string, wf = `wf${id}`) => ({
      databaseId: id,
      status,
      conclusion,
      headSha: SHA,
      headBranch: "seneschal/T-7",
      event: "pull_request",
      workflowName: wf,
      workflowDatabaseId: idWf(wf),
    });
    writeFileSync(
      join(s.fake, "run-list.json"),
      JSON.stringify([
        r(3, "completed", "success"),
        r(2, "in_progress", ""),
        r(1, "completed", "failure"),
      ]),
    );
    writeFileSync(join(s.fake, "run-log.txt"), "gagal di sini\n");
    expect(await s.klien.logCI("T-7", SHA)).toMatchObject({ runId: 1, kesimpulan: "failure" });
    writeFileSync(
      join(s.fake, "run-list.json"),
      JSON.stringify([r(3, "completed", "success"), r(2, "in_progress", "")]),
    );
    expect(await s.klien.logCI("T-7", SHA)).toMatchObject({ runId: 2, teks: "" });
    const daftar = s.catatan().find((x) => x.argv[1] === "list");
    expect(daftar?.argv).toEqual(expect.arrayContaining(["--limit", "21"]));
    expect(daftar?.argv).not.toContain("--workflow");
    // Lebih dari MAKS_RUN_LOG → GH_GAGAL (tak menebak); satu run SHA lain → GH_GAGAL.
    writeFileSync(
      join(s.fake, "run-list.json"),
      JSON.stringify(Array.from({ length: 21 }, (_, i) => r(i + 1, "completed", "success"))),
    );
    await expect(s.klien.logCI("T-7", SHA)).rejects.toMatchObject({ kode: "GH_GAGAL" });
    writeFileSync(
      join(s.fake, "run-list.json"),
      JSON.stringify([
        r(1, "completed", "failure"),
        { ...r(2, "completed", "success"), headSha: "b".repeat(40) },
      ]),
    );
    await expect(s.klien.logCI("T-7", SHA)).rejects.toMatchObject({ kode: "GH_GAGAL" });
  });

  it("#78 S2: failure/timed_out/startup_failure didahulukan atas skipped/cancelled/neutral; per workflow hanya run terbaru", async () => {
    const s = await siapkan();
    const r = (id: number, conclusion: string, wf: string, o: Record<string, unknown> = {}) => ({
      databaseId: id,
      status: "completed",
      conclusion,
      headSha: SHA,
      headBranch: "seneschal/T-7",
      event: "pull_request",
      workflowName: wf,
      workflowDatabaseId: idWf(wf),
      ...o,
    });
    const tulis = (x: unknown[]) => writeFileSync(join(s.fake, "run-list.json"), JSON.stringify(x));
    writeFileSync(join(s.fake, "run-log.txt"), "gagal\n");
    // PoC review: [success#9, skipped#4, cancelled#3] + failure#2 → failure (dengan log).
    tulis([
      r(9, "success", "a"),
      r(4, "skipped", "b"),
      r(3, "cancelled", "c"),
      r(2, "failure", "d"),
    ]);
    expect(await s.klien.logCI("T-7", SHA)).toMatchObject({ runId: 2, teks: "gagal\n" });
    for (const k of ["timed_out", "startup_failure"]) {
      tulis([r(9, "success", "a"), r(4, "skipped", "b"), r(2, k, "d")]);
      expect(await s.klien.logCI("T-7", SHA)).toMatchObject({ runId: 2, kesimpulan: k });
    }
    // Tanpa kegagalan sungguhan: non-sukses lain dipilih TANPA mengambil log.
    tulis([r(9, "success", "a"), r(4, "skipped", "b")]);
    const n = s.catatan().filter((x) => x.argv[1] === "view").length;
    expect(await s.klien.logCI("T-7", SHA)).toMatchObject({ runId: 4, teks: "" });
    expect(s.catatan().filter((x) => x.argv[1] === "view")).toHaveLength(n);
    // Satu workflow: re-run sukses terbaru menutupi kegagalan lama (bukan sebaliknya).
    tulis([r(9, "success", "ci"), r(2, "failure", "ci")]);
    expect(await s.klien.logCI("T-7", SHA)).toMatchObject({
      runId: 9,
      kesimpulan: "success",
      teks: "",
    });
    // Event lain (workflow_dispatch) diabaikan; cabang lain / field hilang → GH_GAGAL.
    tulis([r(9, "success", "ci"), r(2, "failure", "x", { event: "workflow_dispatch" })]);
    expect(await s.klien.logCI("T-7", SHA)).toMatchObject({ runId: 9 });
    tulis([r(2, "failure", "ci", { headBranch: "seneschal/T-8" })]);
    await expect(s.klien.logCI("T-7", SHA)).rejects.toMatchObject({ kode: "GH_GAGAL" });
    tulis([{ databaseId: 2, status: "completed", conclusion: "failure", headSha: SHA }]);
    await expect(s.klien.logCI("T-7", SHA)).rejects.toMatchObject({ kode: "GH_GAGAL" });
  });

  it("#93 S1: kunci (workflowDatabaseId, event): push sukses lebih baru tak menutupi pull_request gagal", async () => {
    const s = await siapkan();
    const r = (id: number, conclusion: string, event: string, o: Record<string, unknown> = {}) => ({
      databaseId: id,
      status: "completed",
      conclusion,
      headSha: SHA,
      headBranch: "seneschal/T-7",
      event,
      workflowName: "ci",
      workflowDatabaseId: 77,
      ...o,
    });
    const tulis = (x: unknown[]) => writeFileSync(join(s.fake, "run-list.json"), JSON.stringify(x));
    writeFileSync(join(s.fake, "run-log.txt"), "gagal pr\n");
    tulis([r(9, "success", "push"), r(5, "failure", "pull_request")]);
    expect(await s.klien.logCI("T-7", SHA)).toMatchObject({ runId: 5, teks: "gagal pr\n" });
    // Urutan gh tak dipercaya: databaseId menurun yang menentukan "terbaru" per kunci.
    tulis([r(5, "failure", "pull_request"), r(8, "success", "pull_request")]);
    expect(await s.klien.logCI("T-7", SHA)).toMatchObject({ runId: 8, kesimpulan: "success" });
    // Nama workflow sama, id beda (dua berkas workflow) → dua kelompok: kegagalan tetap terlihat.
    tulis([
      r(9, "success", "pull_request"),
      r(5, "failure", "pull_request", { workflowDatabaseId: 78 }),
    ]);
    expect(await s.klien.logCI("T-7", SHA)).toMatchObject({ runId: 5 });
    // databaseId ganda / workflowDatabaseId hilang atau bukan bilangan bulat positif → GH_GAGAL.
    tulis([r(5, "success", "pull_request"), r(5, "failure", "push")]);
    await expect(s.klien.logCI("T-7", SHA)).rejects.toMatchObject({ kode: "GH_GAGAL" });
    for (const w of [undefined, 0, -1, 1.5, "77"]) {
      tulis([r(5, "failure", "pull_request", { workflowDatabaseId: w })]);
      await expect(s.klien.logCI("T-7", SHA)).rejects.toMatchObject({ kode: "GH_GAGAL" });
    }
  });

  it("#20: workflowCI → --workflow; nama tak sah ditolak sebelum gh", async () => {
    const s = await siapkan();
    const k = (workflowCI: string) =>
      new KlienGh({
        repo: "pemilik/repo",
        git: konfigGit(),
        mirror: s.mirror,
        gh: GH_PALSU,
        envTambahan: { FAKE_DIR: s.fake },
        workflowCI,
      });
    expect(await k("ci.yml").logCI("T-7", SHA)).toBeNull();
    const daftar = s.catatan().find((x) => x.argv[1] === "list");
    expect(daftar?.argv).toEqual(expect.arrayContaining(["--workflow", "ci.yml"]));
    await expect(k("--repo=x").logCI("T-7", SHA)).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
  });

  it("gh gagal (exit non-nol) → GH_GAGAL", async () => {
    const s = await siapkan();
    const k = new KlienGh({
      repo: "pemilik/repo",
      git: konfigGit(),
      mirror: s.mirror,
      gh: GH_PALSU,
      envTambahan: { FAKE_DIR: s.fake },
    });
    writeFileSync(join(s.fake, "run-list.json"), "bukan json");
    await expect(k.logCI("T-7", SHA)).rejects.toMatchObject({ kode: "GH_GAGAL" });
  });
});

describe("perbaikan review", () => {
  const run = JSON.stringify([
    {
      databaseId: 99,
      status: "completed",
      conclusion: "failure",
      headSha: SHA,
      headBranch: "seneschal/T-7",
      event: "pull_request",
      workflowName: "ci",
      workflowDatabaseId: 500,
    },
  ]);

  it("hanya PR open yang dipakai ulang; PR tertutup tidak dikembalikan (--state open)", async () => {
    const s = await siapkan();
    await s.klien.bukaPR("T-7", "judul", "isi"); // pr list kosong (tak ada yang open) → create
    const daftar = s.catatan().find((x) => x.argv[1] === "list");
    expect(daftar?.argv).toEqual(expect.arrayContaining(["--state", "open"]));
    expect(daftar?.argv).not.toContain("all");
    expect(s.catatan().some((x) => x.argv[1] === "create")).toBe(true);
  });

  it("logCI terikat SHA (--commit); run dengan headSha lain ditolak", async () => {
    const s = await siapkan();
    writeFileSync(join(s.fake, "run-list.json"), run);
    writeFileSync(join(s.fake, "run-log.txt"), "x\n");
    await s.klien.logCI("T-7", SHA);
    const daftar = s.catatan().find((x) => x.argv[1] === "list");
    expect(daftar?.argv).toEqual(expect.arrayContaining(["--commit", SHA]));
    await expect(s.klien.logCI("T-7", "b".repeat(40))).rejects.toMatchObject({ kode: "GH_GAGAL" });
    await expect(s.klien.logCI("T-7", "bukan-sha")).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
  });

  it("log CI dibersihkan dari ANSI/OSC/karakter kontrol; \\n dan \\t dipertahankan; tetap tak tepercaya", async () => {
    const s = await siapkan();
    writeFileSync(join(s.fake, "run-list.json"), run);
    const kotor = "\u001b[31mmerah\u001b[0m\u001b]0;judul\u0007\tisi\u0000\u0008\rakhir\u009b\n";
    writeFileSync(join(s.fake, "run-log.txt"), kotor);
    const log = await s.klien.logCI("T-7", SHA);
    expect(log?.teks).toBe("merah\tisiakhir\n");
    expect(log?.takTepercaya).toBe(true);
    expect(bersihkanLog("\u001b[2K\u001b[1;32mok\u001b[m")).toBe("ok");
  });

  it("judul/badan dengan karakter kontrol atau terlalu panjang ditolak; \\n di badan boleh", async () => {
    const s = await siapkan();
    for (const j of ["a\0b", "a\u001b[0mb", "a\tb", "x".repeat(257), ""]) {
      await expect(s.klien.bukaPR("T-7", j, "i")).rejects.toMatchObject({
        kode: "ARGUMEN_TIDAK_VALID",
      });
    }
    for (const b of ["a\0b", "a\u001b[0mb", "x".repeat(60_001)]) {
      await expect(s.klien.bukaPR("T-7", "j", b)).rejects.toMatchObject({
        kode: "ARGUMEN_TIDAK_VALID",
      });
    }
    const e = await s.klien.bukaPR("T-7", "j", "baris1\n\tbaris2\n").catch((x) => x);
    expect(e).toEqual({ nomor: 42, url: "https://github.com/pemilik/repo/pull/42" });
  });

  it("proses gh tidak mewarisi process.env; envTambahan sampai", async () => {
    process.env.GITHUB_TOKEN = "rahasia-xyz";
    try {
      const s = await siapkan();
      await s.klien.bukaPR("T-7", "j", "i");
      const env = s.catatan()[0]?.env ?? {};
      expect(JSON.stringify(env)).not.toContain("rahasia-xyz");
      expect(env.GITHUB_TOKEN).toBeUndefined();
      expect(env.FAKE_DIR).toBe(s.fake);
      expect(env.GH_PROMPT_DISABLED).toBe("1");
    } finally {
      delete process.env.GITHUB_TOKEN;
    }
  });
});

describe("KlienGitHubAntrean: metadata PR, run/job Actions (M2a3), merge", () => {
  const runs = (n: number, dari = 1) => Array.from({ length: n }, (_, i) => ({ id: dari + i }));

  it("metadataPR: argv tetap dengan field gerbang + mergeCommit", async () => {
    const s = await siapkan();
    writeFileSync(join(s.fake, "pr-view.json"), '{"number":7,"state":"OPEN"}');
    expect(await s.klien.metadataPR(7)).toEqual({ number: 7, state: "OPEN" });
    expect(s.catatan().at(-1)?.argv).toEqual([
      "pr",
      "view",
      "7",
      "-R",
      "pemilik/repo",
      "--json",
      "number,url,state,isDraft,isCrossRepository,baseRefName,headRefName,headRefOid,headRepository,headRepositoryOwner,mergeCommit,mergedBy",
    ]);
    await expect(s.klien.metadataPR(0)).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
  });

  const R = "repos/pemilik/repo/actions/runs";
  const tulis = (dir: string, berkas: Record<string, unknown>) => {
    for (const [n, isi] of Object.entries(berkas))
      writeFileSync(join(dir, n), typeof isi === "string" ? isi : JSON.stringify(isi));
  };
  const daftarRun = (r: unknown[], total = r.length) => ({ total_count: total, workflow_runs: r });
  const daftarJob = (j: unknown[], total = j.length) => ({ total_count: total, jobs: j });

  it("runCI: run per head_sha lalu job attempt TERBARU tiap run, semua halaman", async () => {
    const s = await siapkan();
    tulis(s.fake, {
      "runs-1.json": daftarRun([
        { id: 10, run_attempt: 2 },
        { id: 11, run_attempt: 1 },
      ]),
      "jobs-10-2-1.json": daftarJob(runs(100), 150),
      "jobs-10-2-2.json": daftarJob(runs(50, 101), 150),
      "jobs-11-1-1.json": daftarJob([{ id: 900 }]),
    });
    const h = await s.klien.runCI(SHA);
    expect(h.map((x) => [x.run, x.job.length])).toEqual([
      [{ id: 10, run_attempt: 2 }, 150],
      [{ id: 11, run_attempt: 1 }, 1],
    ]);
    expect(s.catatan().map((c) => c.argv)).toEqual(
      [
        `${R}?head_sha=${SHA}&per_page=100&page=1`,
        `${R}/10/attempts/2/jobs?per_page=100&page=1`,
        `${R}/10/attempts/2/jobs?per_page=100&page=2`,
        `${R}/11/attempts/1/jobs?per_page=100&page=1`,
      ].map((j) => ["api", "--method", "GET", j]),
    );
    // Tak pernah memakai Checks API atau commit status (token fine-grained tanpa izin Checks, §10.3 S14).
    for (const c of s.catatan())
      expect(c.argv.join(" ")).not.toMatch(/check-runs|check-suites|status/);
  });

  it("runCI: nol run = daftar kosong (dinilai gerbang sebagai CI_TANPA_CHECK)", async () => {
    const s = await siapkan();
    expect(await s.klien.runCI(SHA)).toEqual([]);
  });

  it("runCI: run tanpa job = job kosong", async () => {
    const s = await siapkan();
    tulis(s.fake, { "runs-1.json": daftarRun([{ id: 3, run_attempt: 1 }]) });
    expect(await s.klien.runCI(SHA)).toEqual([{ run: { id: 3, run_attempt: 1 }, job: [] }]);
  });

  const satuRun = daftarRun([{ id: 10, run_attempt: 1 }]);
  const rusak: [string, Record<string, unknown>][] = [
    [
      "job: halaman kurang dari total",
      {
        "runs-1.json": satuRun,
        "jobs-10-1-1.json": daftarJob(runs(100), 150),
        "jobs-10-1-2.json": daftarJob(runs(10, 101), 150),
      },
    ],
    [
      "job: total berubah antar halaman",
      {
        "runs-1.json": satuRun,
        "jobs-10-1-1.json": daftarJob(runs(100), 150),
        "jobs-10-1-2.json": daftarJob(runs(100, 101), 200),
      },
    ],
    [
      "job: lebih dari total",
      { "runs-1.json": satuRun, "jobs-10-1-1.json": daftarJob(runs(60), 50) },
    ],
    [
      "job: melebihi batas halaman",
      { "runs-1.json": satuRun, "jobs-ulang.json": daftarJob(runs(100), 5000) },
    ],
    ["job: bukan JSON", { "runs-1.json": satuRun, "jobs-10-1-1.json": "<html>" }],
    [
      "job: jobs bukan array",
      { "runs-1.json": satuRun, "jobs-10-1-1.json": { total_count: 1, jobs: {} } },
    ],
    ["run: lebih dari satu halaman", { "runs-ulang.json": daftarRun(runs(100), 101) }],
    [
      "run: lebih dari MAKS_RUN_CI",
      { "runs-1.json": daftarRun(runs(51).map((r) => ({ ...r, run_attempt: 1 }))) },
    ],
    ["run: tanpa total_count", { "runs-1.json": { workflow_runs: [] } }],
    ["run: kunci check_runs lama", { "runs-1.json": { total_count: 0, check_runs: [] } }],
    ["run: id hilang", { "runs-1.json": daftarRun([{ run_attempt: 1 }]) }],
    ["run: run_attempt 0", { "runs-1.json": daftarRun([{ id: 10, run_attempt: 0 }]) }],
    ["run: run_attempt string", { "runs-1.json": daftarRun([{ id: 10, run_attempt: "1" }]) }],
    ["run: entri null", { "runs-1.json": daftarRun([null]) }],
  ];
  it.each(rusak)("runCI %s → GH_GAGAL (jangan evaluasi)", async (_, berkas) => {
    const s = await siapkan();
    tulis(s.fake, berkas);
    await expect(s.klien.runCI(SHA)).rejects.toMatchObject({ kode: "GH_GAGAL" });
    expect(s.catatan().length).toBeLessThanOrEqual(11);
  });

  it("runCI: SHA tak sah ditolak sebelum gh", async () => {
    const s = await siapkan();
    await expect(s.klien.runCI("A".repeat(40))).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
    expect(() => s.catatan()).toThrow();
  });

  it("merge: argv tetap --merge --match-head-commit, tanpa --admin/squash/rebase", async () => {
    const s = await siapkan();
    await s.klien.merge(7, SHA);
    const argv = s.catatan().at(-1)?.argv;
    expect(argv).toEqual([
      "pr",
      "merge",
      "7",
      "-R",
      "pemilik/repo",
      "--merge",
      "--match-head-commit",
      SHA,
    ]);
    for (const x of ["--admin", "--squash", "--rebase", "--auto"]) expect(argv).not.toContain(x);
  });

  it("merge ditolak gh (mis. head berubah) → GH_GAGAL; argumen rusak ditolak sebelum gh", async () => {
    const s = await siapkan();
    writeFileSync(join(s.fake, "merge-kode.txt"), "1");
    await expect(s.klien.merge(7, SHA)).rejects.toMatchObject({ kode: "GH_GAGAL" });
    const n = s.catatan().length;
    await expect(s.klien.merge(7, SHA.slice(0, 7))).rejects.toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
    await expect(s.klien.merge(-1, SHA)).rejects.toMatchObject({ kode: "ARGUMEN_TIDAK_VALID" });
    expect(s.catatan().length).toBe(n);
  });
});

describe("merge: klasifikasi penolakan (S3)", () => {
  it.each([
    ["GraphQL: Head branch was modified. Review and try the merge again.", "MERGE_DITOLAK"],
    [
      "Pull request #7 is not mergeable: the merge commit cannot be cleanly created.",
      "MERGE_DITOLAK",
    ],
    ["Repository rule violations found", "MERGE_DITOLAK"],
    ["", "GH_GAGAL"],
    ["error connecting to api.github.com", "GH_GAGAL"],
  ])("stderr %j → %s", async (stderr, kode) => {
    const s = await siapkan();
    writeFileSync(join(s.fake, "merge-kode.txt"), "1");
    writeFileSync(join(s.fake, "merge-stderr.txt"), stderr);
    await expect(s.klien.merge(7, SHA)).rejects.toMatchObject({ kode });
  });
});
