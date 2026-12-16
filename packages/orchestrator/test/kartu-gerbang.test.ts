import { describe, expect, it } from "vitest";
import {
  ajukanKartuSensitif,
  type CatatanReview,
  type EntriDiff,
  type FaktaDiff,
  type FaktaGerbang,
  gerbangM3c,
  hashKriteria,
  jalankanGerbang,
  KlienCairnHttp,
  kartuKontrak,
  kartuSpec,
  klienApproval,
  VERSI_TEMPLAT_REVIEWER,
} from "../src/index.js";

// biome-ignore lint/suspicious/noExplicitAny: masukan rusak
type Apa = any;

// Cairn ASLI in-process; diimpor dinamis karena sumbernya di luar `rootDir` orchestrator.
const cairn = (p: string) =>
  import(/* @vite-ignore */ new URL(`../../cairn/src/${p}`, import.meta.url).href);
const { buatApp } = await cairn("http/app.ts");
const { Ledger } = await cairn("service/ledger.ts");

const REPO = "adamramadhn/seneschal-oss";
const X = "a".repeat(40);
const MAIN = "b".repeat(40);
const M = "c".repeat(40);
const TOKEN = {
  owner: "owner-token-0123456789abcdef0123456789",
  system: "system-token-0123456789abcdef012345678",
  agent: "agent-token-0123456789abcdef0123456789",
};
const entri = (path: string, o: Partial<EntriDiff> = {}): EntriDiff => ({
  path,
  status: "M",
  modeLama: "100644",
  modeBaru: "100644",
  tambah: 3,
  hapus: 1,
  barisTambah: ["const x = 1;"],
  byteBerubah: 20,
  aneh: [],
  ...o,
});
const job = (o: Apa = {}) => ({
  id: 3,
  name: "test",
  status: "completed",
  conclusion: "success",
  head_sha: X,
  run_id: 10,
  run_attempt: 1,
  ...o,
});
const runCI = (sha = X, task = "T-1", o: Apa = {}) => [
  {
    run: {
      id: 10,
      path: ".github/workflows/ci.yml",
      event: "pull_request",
      run_attempt: 1,
      status: "completed",
      head_sha: sha,
      repository: { full_name: REPO },
      head_repository: { full_name: REPO },
      head_branch: `seneschal/${task}`,
      pull_requests: [{ number: 7, base: { ref: "main" }, head: { ref: `seneschal/${task}` } }],
      ...o,
    },
    job: [job({ head_sha: sha })],
  },
];
const catatan = (task: string, sha: string, o: Partial<CatatanReview> = {}): CatatanReview => ({
  task,
  sha,
  putusan: "aman",
  ringkasan: "ok",
  temuan: [],
  bukti: {
    hashBrief: "h".repeat(64),
    hashSkema: "s",
    sesi: "sesi-rev",
    model: "m",
    modelSesi: null,
    effort: "e",
    berkasStream: "/x",
    // #84 S4: catatan mengikat kriteria spec efektif ["a"] (siapTask) + versi templat kini.
    hashKriteria: hashKriteria(["a"]),
    versiTemplat: VERSI_TEMPLAT_REVIEWER,
  },
  ...o,
});

/** Dunia uji: Cairn asli + diff/review palsu yang bisa diubah. */
function dunia() {
  const l = Ledger.buka(":memory:");
  const app = buatApp({ ledger: l, token: TOKEN });
  const AGENT = { peran: "agent", pelaku: "uji" };
  const p = l.projects.create(AGENT, { nama: "x", tujuan: "y", repo: REPO });
  const http = (peran: keyof typeof TOKEN) =>
    new KlienCairnHttp({
      url: "http://cairn.lokal",
      token: TOKEN[peran],
      fetch: ((u: URL, init: RequestInit) => app.request(u.toString(), init)) as Apa,
    });
  const k = (peran: keyof typeof TOKEN) =>
    klienApproval((m, j, b, i) => http(peran).kirimApi(m, j, b, i));
  const putus = (id: string, keputusan: "setuju" | "tolak" = "setuju") =>
    http("owner").kirimApi("POST", `/ledger/approvals/${id}/decide`, {
      keputusan,
      ...(keputusan === "tolak" && { catatan: "tidak" }),
    });
  const s = {
    // `docs/**/*.md` = satu-satunya non-sensitif (allowlist Y6); `src/**` sensitif.
    diff: { mergeBase: MAIN, head: X, entri: [entri("docs/a.md")] } as FaktaDiff,
    review: null as CatatanReview | null,
    diffDipanggil: 0,
    diffGagal: false,
  };
  // Diff di-memo per (basis, sha) — benar untuk git (isi tetap per SHA); tes mengubah diff palsu, jadi
  // tiap penilaian memakai gerbang baru.
  const buatG = () =>
    gerbangM3c({
      cairn: k("system"),
      diff: async (repo, basis, sha) => {
        s.diffDipanggil++;
        if (s.diffGagal) throw new Error("git");
        expect(repo).toBe(REPO);
        expect(basis).toBe(MAIN);
        return { ...s.diff, head: sha };
      },
      review: async () => s.review,
    });
  const g = buatG();
  /** Task dengan spec + kontrak system disetujui, cakupan `src/**`. */
  const siapTask = async (cakupan: Apa = { berkas: ["src/**", "docs/**", "package.json"] }) => {
    const t = l.tasks.create(AGENT, { project: p.id, judul: "t" });
    const spec = kartuSpec({ keputusan: "Spec?", konteks: "x", kriteria: ["a"] });
    const kon = kartuKontrak({ keputusan: "Kontrak?", konteks: "x", cakupan });
    if (!spec.ok || !kon.ok) throw new Error("kartu");
    for (const [jenis, kartu] of [
      ["spec", spec.kartu],
      ["kontrak", kon.kartu],
    ] as const)
      await putus(await k("system").buatApproval({ task: t.id, jenis, kartu }));
    return t.id as string;
  };
  const fakta = (task: string, o: Partial<FaktaGerbang> = {}): FaktaGerbang => ({
    repo: REPO,
    task,
    pr: 7,
    sha: X,
    direview: X,
    updateMerge: { parentM: [MAIN], ujungMain: MAIN, catatan: null },
    metadata: {},
    runCI: runCI(X, task),
    wajib: ["test"],
    workflow: [".github/workflows/ci.yml"],
    waktu: { mulaiMs: 0, sekarangMs: 1, batasMs: 10 },
    ujungMain: MAIN,
    ...o,
  });
  const nilai = async (f: FaktaGerbang) =>
    (await jalankanGerbang(buatG(), f, 5000, ["approval", "cakupan", "sensitif", "todo"])).hasil;
  return { l, p, k, putus, s, g, siapTask, fakta, nilai, AGENT };
}

const LOLOS = { lolos: true };
const gagal = (kode: string) => ({ lolos: false, kode });

describe("gerbangM3c: butir 1, 4, 5, 6 dengan Cairn asli", () => {
  it("task lengkap tanpa berkas sensitif → butir 1/4/5/6 lolos; diff dihitung sekali", async () => {
    const d = dunia();
    const t = await d.siapTask();
    expect(await d.nilai(d.fakta(t))).toEqual({
      approval: LOLOS,
      cakupan: LOLOS,
      sensitif: LOLOS,
      todo: LOLOS,
    });
    expect(d.s.diffDipanggil).toBe(1);
  });

  it("butir 7 (penerimaan, M5a2): kriteria spec sendiri wajib dinamai KP-i di tes yang ditambahkan", async () => {
    const d = dunia();
    const t = await d.siapTask(); // kriteria ["a"]
    const nilai7 = async () =>
      (await jalankanGerbang(d.g, d.fakta(t), 5000, ["penerimaan"])).hasil.penerimaan;
    expect(await nilai7()).toEqual(gagal("PENERIMAAN_TES_TIDAK_ADA:KP-1"));
    d.s.diff = {
      mergeBase: MAIN,
      head: X,
      entri: [
        entri("src/a.ts"),
        entri("packages/o/test/a.test.ts", { barisTambah: ['it("KP-1: a")'] }),
      ],
    };
    // Gerbang baru: diff di-memo per (basis, sha).
    const g = gerbangM3c({
      cairn: d.k("system"),
      diff: async () => d.s.diff,
      review: async () => null,
    });
    expect((await jalankanGerbang(g, d.fakta(t), 5000, ["penerimaan"])).hasil.penerimaan).toEqual(
      LOLOS,
    );
    // Tanpa approval efektif → kode approval (bukan lolos).
    const tanpa = d.l.tasks.create(d.AGENT, { project: d.p.id, judul: "u" }).id;
    expect(
      (await jalankanGerbang(g, d.fakta(tanpa), 5000, ["penerimaan"])).hasil.penerimaan,
    ).toEqual(gagal("APPROVAL_TIDAK_ADA"));
  });

  it("butir 7: anak yang mewarisi memakai kriteria entrinya di `rencana.anak` spec induk", async () => {
    const d = dunia();
    const induk = d.l.tasks.create(d.AGENT, { project: d.p.id, judul: "induk", repo: REPO }).id;
    const anak = d.l.tasks.create(d.AGENT, {
      project: d.p.id,
      judul: "anak",
      repo: REPO,
      induk,
    }).id;
    const cakupan = { berkas: ["src/**", "packages/**"] };
    const spec = kartuSpec({
      keputusan: "Spec?",
      konteks: "x",
      kriteria: ["induk 1"],
      rencana: {
        judul: "r",
        ringkasan: "r",
        sensitif: false,
        anak: [{ task: anak, judul: "anak", kriteria: ["c1", "c2"], sensitif: false }],
        bukti: { hash_brief: "h", hash_skema: "s", basis: MAIN, sesi: "p" },
      },
    });
    const kon = kartuKontrak({
      keputusan: "K?",
      konteks: "x",
      cakupan,
      anak: [{ task: anak, judul: "anak", cakupan }],
    });
    if (!spec.ok || !kon.ok) throw new Error("kartu");
    await d.putus(
      await d.k("system").buatApproval({ task: induk, jenis: "spec", kartu: spec.kartu }),
    );
    await d.putus(
      await d.k("system").buatApproval({
        task: induk,
        jenis: "kontrak",
        kartu: kon.kartu,
        anak: [{ task: anak, judul: "anak", cakupan }],
      }),
    );
    const g = (barisTes: string[]) =>
      gerbangM3c({
        cairn: d.k("system"),
        diff: async () => ({
          mergeBase: MAIN,
          head: X,
          entri: [entri("packages/o/test/b.test.ts", { barisTambah: barisTes })],
        }),
        review: async () => null,
      });
    const p7 = async (barisTes: string[], task: string) =>
      (await jalankanGerbang(g(barisTes), d.fakta(task), 5000, ["penerimaan"])).hasil.penerimaan;
    // Nomor kriteria yang belum dinamai ikut di kode (operator tahu yang kurang).
    expect(await p7(["KP-1"], anak)).toEqual(gagal("PENERIMAAN_TAK_DINAMAI:KP-2"));
    expect(await p7(["KP-1", "KP-2"], anak)).toEqual(LOLOS);
    // Induk memakai kriterianya sendiri (1 butir).
    expect(await p7(["KP-1"], induk)).toEqual(LOLOS);
  });

  it("tanpa approval → butir 1 dan 4 gagal; approval agent lebih baru → gagal", async () => {
    const d = dunia();
    const t = d.l.tasks.create(d.AGENT, { project: d.p.id, judul: "t" }).id;
    expect((await d.nilai(d.fakta(t))).approval).toEqual(gagal("APPROVAL_TIDAK_ADA"));
    const t2 = await d.siapTask();
    const spec = kartuSpec({ keputusan: "Spec?", konteks: "x", kriteria: ["a"] });
    if (!spec.ok) throw new Error("kartu");
    await d.putus(await d.k("agent").buatApproval({ task: t2, jenis: "spec", kartu: spec.kartu }));
    const h = await d.nilai(d.fakta(t2));
    expect(h.approval).toEqual(gagal("APPROVAL_BUKAN_SYSTEM"));
    expect(h.cakupan).toEqual(gagal("APPROVAL_BUKAN_SYSTEM"));
  });

  it("butir 1 membaca Cairn SETIAP panggilan (diperiksa ulang tepat sebelum merge)", async () => {
    const d = dunia();
    const t = await d.siapTask();
    const f = d.fakta(t);
    expect((await d.nilai(f)).approval).toEqual(LOLOS);
    const kon = kartuKontrak({ keputusan: "K2?", konteks: "x", cakupan: { berkas: ["lain/**"] } });
    if (!kon.ok) throw new Error("kartu");
    await d.k("system").buatApproval({ task: t, jenis: "kontrak", kartu: kon.kartu });
    expect((await d.nilai(f)).approval).toEqual(gagal("APPROVAL_MENUNGGU"));
  });

  it("Y4: PR tanpa perubahan → PR_TANPA_PERUBAHAN", async () => {
    const d = dunia();
    const t = await d.siapTask();
    d.s.diff = { ...d.s.diff, entri: [] };
    expect((await d.nilai(d.fakta(t))).cakupan).toEqual(gagal("PR_TANPA_PERUBAHAN"));
  });

  it("butir 4: keluar cakupan / ukuran lebih", async () => {
    const d = dunia();
    const t = await d.siapTask({ berkas: ["src/**"], maks_baris: 3 });
    d.s.diff = { ...d.s.diff, entri: [entri("lain/x.ts")] };
    expect((await d.nilai(d.fakta(t))).cakupan).toEqual(gagal("CAKUPAN_KELUAR"));
    d.s.diff = { ...d.s.diff, entri: [entri("src/a.ts", { tambah: 10 })] };
    expect((await d.nilai(d.fakta(t))).cakupan).toEqual(gagal("UKURAN_LEBIH"));
  });

  it("repo tak dikenal / task Cairn repo lain → ditolak di setiap butir", async () => {
    const d = dunia();
    const t = await d.siapTask();
    const h = await d.nilai(d.fakta(t, { repo: "adamramadhn/lain" }));
    for (const b of ["approval", "cakupan", "sensitif", "todo"] as const)
      expect(h[b]).toEqual(gagal("REPO_TIDAK_DIKENAL"));
    const p2 = d.l.projects.create(d.AGENT, {
      nama: "h",
      tujuan: "y",
      repo: "adamramadhn/hermes-client-oss",
    });
    const t2 = d.l.tasks.create(d.AGENT, { project: p2.id, judul: "t" }).id;
    expect((await d.nilai(d.fakta(t2))).approval).toEqual(gagal("TASK_REPO_BEDA"));
  });

  it("butir 6: TODO tanpa PND / PND tidak open / PND open", async () => {
    const d = dunia();
    const t = await d.siapTask();
    d.s.diff = { ...d.s.diff, entri: [entri("src/a.ts", { barisTambah: ["// TODO nanti"] })] };
    expect((await d.nilai(d.fakta(t))).todo).toEqual(gagal("TODO_TANPA_PND"));
    d.s.diff = { ...d.s.diff, entri: [entri("src/a.ts", { barisTambah: ["// TODO(PND-9)"] })] };
    expect((await d.nilai(d.fakta(t))).todo).toEqual(gagal("TODO_PND_TIDAK_OPEN"));
    const pnd = d.l.pending.create(d.AGENT, {
      project: d.p.id,
      task_asal: t,
      judul: "x",
      alasan: "y",
      blocking_for: "none",
    });
    d.s.diff = { ...d.s.diff, entri: [entri("src/a.ts", { barisTambah: [`// TODO(${pnd.id})`] })] };
    expect((await d.nilai(d.fakta(t))).todo).toEqual(LOLOS);
  });

  it("galat diff: pemeriksa gagal; galat tak menempel (langkah berikutnya mencoba ulang)", async () => {
    const d = dunia();
    const t = await d.siapTask();
    // Gerbang yang SAMA dipakai dua langkah: diff yang gagal tidak ter-memo.
    const sekali = async () =>
      (await jalankanGerbang(d.g, d.fakta(t), 5000, ["cakupan"])).hasil.cakupan;
    d.s.diffGagal = true;
    expect(await sekali()).toEqual(gagal("PEMERIKSA_GALAT"));
    d.s.diffGagal = false;
    expect(await sekali()).toEqual(LOLOS);
    expect(await sekali()).toEqual(LOLOS);
    expect(d.s.diffDipanggil).toBe(2);
  });
});

describe("gerbangM3c: lolos PENUH butir 1–8 (#77 S4, prasyarat W4)", () => {
  it("spec+kontrak system, CI hijau, reviewer AMAN, cakupan, sensitif disetujui, TODO bersih, KP-1 di tes, metadata PR", async () => {
    const d = dunia();
    // kriteria ["a"]; tes seneschal yang dijalankan CI ada di packages/*/test/ (POLA_TES_CI).
    const t = await d.siapTask({ berkas: ["src/**", "docs/**", "packages/**"] });
    d.s.diff = {
      mergeBase: MAIN,
      head: X,
      entri: [
        entri("src/a.ts"),
        entri("packages/o/test/a.test.ts", { barisTambah: ['it("KP-1: a", () => {});'] }),
      ],
    };
    d.s.review = catatan(t, X);
    const ci = [{ nama: "test", run: 10, attempt: 1, job: 3 }];
    const kartu = await ajukanKartuSensitif(d.k("system"), {
      repo: REPO,
      task: t,
      pr: 7,
      sha: X,
      fakta: d.s.diff,
      berkas: ["packages/o/test/a.test.ts", "src/a.ts"],
      review: { sesi: "sesi-rev", hash_brief: "h".repeat(64), sha: X },
      ci,
    });
    if (!kartu.ok) throw new Error(kartu.kode);
    await d.putus(kartu.id);
    const metadata = {
      number: 7,
      url: `https://github.com/${REPO}/pull/7`,
      state: "OPEN",
      isDraft: false,
      isCrossRepository: false,
      baseRefName: "main",
      headRefName: `seneschal/${t}`,
      headRefOid: X,
      headRepository: { name: "seneschal-oss" },
      headRepositoryOwner: { login: "adamramadhn" },
    };
    const h = await jalankanGerbang(d.g, d.fakta(t, { metadata }), 5000);
    expect(h.hasil).toEqual(
      Object.fromEntries(
        ["approval", "ci", "reviewer", "cakupan", "sensitif", "todo", "penerimaan", "metadata"].map(
          (b) => [b, LOLOS],
        ),
      ),
    );
    expect(h.lolos).toBe(true);
    // Penanda hanya di komentar → butir 7 gagal, gerbang tak lolos.
    d.s.diff = {
      ...d.s.diff,
      entri: [entri("src/a.ts"), entri("packages/o/test/a.test.ts", { barisTambah: ["// KP-1"] })],
    };
    const g2 = gerbangM3c({
      cairn: d.k("system"),
      diff: async () => d.s.diff,
      review: async () => d.s.review,
    });
    const h2 = await jalankanGerbang(g2, d.fakta(t, { metadata }), 5000);
    expect(h2.lolos).toBe(false);
    expect(h2.hasil.penerimaan).toEqual(gagal("PENERIMAAN_TAK_DINAMAI:KP-1"));
  });
});

describe("gerbangM3c butir 3: putusan reviewer terikat kriteria + templat (#84 S4)", () => {
  it("hash kriteria spec efektif dan versi templat kini wajib cocok; selain itu REVIEWER_BELUM_AMAN", async () => {
    const d = dunia();
    const t = await d.siapTask();
    const f = d.fakta(t);
    const butir3 = async () => (await jalankanGerbang(d.g, f, 5000, ["reviewer"])).hasil.reviewer;
    const dengan = (o: Partial<CatatanReview["bukti"]>) =>
      catatan(t, X, { bukti: { ...catatan(t, X).bukti, ...o } });
    d.s.review = catatan(t, X);
    expect(await butir3()).toEqual(LOLOS);
    for (const o of [
      { hashKriteria: hashKriteria(["b"]) },
      { hashKriteria: hashKriteria(["a", "b"]) },
      { hashKriteria: null },
      { versiTemplat: VERSI_TEMPLAT_REVIEWER - 1 },
      { versiTemplat: null },
    ]) {
      d.s.review = dengan(o);
      expect(await butir3()).toEqual(gagal("REVIEWER_BELUM_AMAN"));
    }
    // Pemilik menyetujui spec baru (kriteria berubah) sesudah review → putusan lama tak berlaku lagi.
    d.s.review = catatan(t, X);
    const spec = kartuSpec({ keputusan: "Spec?", konteks: "x", kriteria: ["a", "c"] });
    if (!spec.ok) throw new Error("kartu");
    await d.putus(await d.k("system").buatApproval({ task: t, jenis: "spec", kartu: spec.kartu }));
    expect(await butir3()).toEqual(gagal("REVIEWER_BELUM_AMAN"));
    d.s.review = dengan({ hashKriteria: hashKriteria(["a", "c"]) });
    expect(await butir3()).toEqual(LOLOS);
  });

  it("#84 catatan: task Cairn ber-id lain (task lain dengan kriteria sama) → butir 3 gagal", async () => {
    const d = dunia();
    const t = await d.siapTask();
    const t2 = await d.siapTask(); // kriteria ["a"] juga: hash cocok, tapi id beda
    d.s.review = catatan(t, X);
    const asli = d.k("system");
    const salah = Object.assign(Object.create(asli), {
      task: async () => asli.task(t2),
    }) as typeof asli;
    const g = gerbangM3c({
      cairn: salah,
      diff: async () => d.s.diff,
      review: async () => d.s.review,
    });
    expect((await jalankanGerbang(g, d.fakta(t), 5000, ["reviewer"])).hasil.reviewer).toEqual(
      gagal("REVIEWER_BELUM_AMAN"),
    );
    expect((await jalankanGerbang(d.g, d.fakta(t), 5000, ["reviewer"])).hasil.reviewer).toEqual(
      LOLOS,
    );
  });
});

describe("gerbangM3c butir 5: sensitif terikat SHA, terakhir dari semua", () => {
  const siapSensitif = async (d: ReturnType<typeof dunia>) => {
    const t = await d.siapTask();
    d.s.diff = { ...d.s.diff, entri: [entri("docs/a.md"), entri("package.json")] };
    d.s.review = catatan(t, X);
    const ci = [{ nama: "test", run: 10, attempt: 1, job: 3 }];
    const kartu = await ajukanKartuSensitif(d.k("system"), {
      repo: REPO,
      task: t,
      pr: 7,
      sha: X,
      fakta: d.s.diff,
      berkas: ["package.json"],
      review: { sesi: "sesi-rev", hash_brief: "h".repeat(64), sha: X },
      ci,
    });
    if (!kartu.ok) throw new Error("kartu");
    return { t, id: kartu.id };
  };

  it("berkas sensitif tanpa approval → SENSITIF_TANPA_APPROVAL; disetujui → lolos", async () => {
    const d = dunia();
    const t = await d.siapTask();
    d.s.diff = { ...d.s.diff, entri: [entri("package.json")] };
    d.s.review = catatan(t, X);
    expect((await d.nilai(d.fakta(t))).sensitif).toEqual(gagal("SENSITIF_TANPA_APPROVAL"));
    const d2 = dunia();
    const { t: t2, id } = await siapSensitif(d2);
    expect((await d2.nilai(d2.fakta(t2))).sensitif).toEqual(gagal("SENSITIF_MENUNGGU"));
    await d2.putus(id);
    expect((await d2.nilai(d2.fakta(t2))).sensitif).toEqual(LOLOS);
  });

  it("basi: head berubah, review ulang, re-run CI, putusan bukan aman, berkas beda", async () => {
    const d = dunia();
    const { t, id } = await siapSensitif(d);
    await d.putus(id);
    const f = d.fakta(t);
    // Putaran perbaikan: head = SHA baru (direview baru) → kartu X basi.
    const Y = "e".repeat(40);
    d.s.review = catatan(t, Y);
    expect((await d.nilai({ ...f, sha: Y, direview: Y, runCI: runCI(Y, t) })).sensitif).toEqual(
      gagal("SENSITIF_SHA_BEDA"),
    );
    d.s.review = catatan(t, X, { bukti: { ...catatan(t, X).bukti, sesi: "sesi-rev-2" } });
    expect((await d.nilai(f)).sensitif).toEqual(gagal("SENSITIF_BASI_REVIEW"));
    d.s.review = catatan(t, X, { putusan: "perlu_perbaikan" });
    expect((await d.nilai(f)).sensitif).toEqual(gagal("SENSITIF_BASI_REVIEW"));
    d.s.review = catatan(t, X);
    const reRun = runCI(X, t, { run_attempt: 2 });
    reRun[0]!.job = [job({ run_attempt: 2, id: 4 })];
    expect((await d.nilai({ ...f, runCI: reRun })).sensitif).toEqual(gagal("SENSITIF_BASI_CI"));
    d.s.diff = { ...d.s.diff, entri: [entri("package.json"), entri("pnpm-lock.yaml")] };
    expect((await d.nilai(f)).sensitif).toEqual(gagal("SENSITIF_BERKAS_BEDA"));
  });

  it("update-merge M sah dari X: kartu X berlaku (CI M dinilai butir 2); rantai/tak dicatat → gagal", async () => {
    const d = dunia();
    const { t, id } = await siapSensitif(d);
    await d.putus(id);
    const catatanUM = { sha: M, dariHead: X, main: MAIN, bersih: true, dibuatMs: 0 };
    const f = d.fakta(t, {
      sha: M,
      direview: X,
      // CI M = run/job lain (bukti kartu X tak dibandingkan dengan CI M; CI M dinilai butir 2).
      runCI: [
        {
          run: { ...runCI(M, t)[0]!.run, id: 20 },
          job: [job({ id: 99, run_id: 20, head_sha: M })],
        },
      ],
      updateMerge: { parentM: [X, MAIN], ujungMain: MAIN, catatan: catatanUM },
    });
    expect((await d.nilai(f)).sensitif).toEqual(LOLOS);
    const tak = { ...f, updateMerge: { ...f.updateMerge, catatan: null } };
    expect((await d.nilai(tak)).sensitif).toEqual(gagal("UPDATE_TIDAK_DICATAT"));
  });

  it("approval sensitif agent yang lebih baru → gagal (bukan diabaikan)", async () => {
    const d = dunia();
    const { t, id } = await siapSensitif(d);
    await d.putus(id);
    const kartu = (await d.k("system").approvals(d.p.id)) as Apa[];
    const k = kartu.find((a) => a.id === id).kartu;
    await d.putus(await d.k("agent").buatApproval({ task: t, jenis: "sensitif", kartu: k }));
    expect((await d.nilai(d.fakta(t))).sensitif).toEqual(gagal("SENSITIF_BUKAN_SYSTEM"));
  });
});

describe("gerbangM3c: data Cairn rusak", () => {
  const fakta = (o: Partial<FaktaGerbang> = {}): FaktaGerbang => ({
    repo: REPO,
    task: "T-1",
    pr: 7,
    sha: X,
    direview: X,
    updateMerge: { parentM: [MAIN], ujungMain: MAIN, catatan: null },
    metadata: {},
    runCI: [],
    wajib: ["test"],
    workflow: [],
    waktu: { mulaiMs: 0, sekarangMs: 1, batasMs: 10 },
    ujungMain: MAIN,
    ...o,
  });
  it.each([
    ["task lain", { id: "T-2", project: "PRJ-1", repo: REPO }],
    ["tanpa project", { id: "T-1", repo: REPO }],
    ["bukan objek", "T-1"],
  ] as [string, Apa][])("Cairn mengembalikan %s → CAIRN_DATA_RUSAK", async (_, task) => {
    const g = gerbangM3c({
      cairn: {
        task: async () => task,
        approvals: async () => [],
        pendingTerbuka: async () => new Set(),
        buatApproval: async () => "APR-1",
        buatTask: async () => "T-1",
      },
      diff: async () => ({ mergeBase: MAIN, head: X, entri: [entri("docs/a.md")] }),
      review: async () => null,
    });
    const h = await jalankanGerbang(g, fakta(), 5000, ["approval", "cakupan", "sensitif", "todo"]);
    for (const b of ["approval", "cakupan", "sensitif", "todo"] as const)
      expect(h.hasil[b]).toEqual(gagal("CAIRN_DATA_RUSAK"));
  });
});

describe("#61: kunci memo diff memuat repo", () => {
  it("basis + SHA sama di repo berbeda → diff dihitung per repo", async () => {
    const dipanggil: string[] = [];
    const g = gerbangM3c({
      cairn: {
        task: async () => ({ id: "T-1", project: "PRJ-1", repo: cari }),
        approvals: async () => [],
        pendingTerbuka: async () => new Set(),
        buatApproval: async () => "APR-1",
        buatTask: async () => "T-1",
      },
      diff: async (repo, basis, sha) => {
        dipanggil.push(repo);
        return { mergeBase: basis, head: sha, entri: [entri("docs/a.md")] };
      },
      review: async () => null,
    });
    let cari = REPO;
    const f = (repo: string): FaktaGerbang => ({
      repo,
      task: "T-1",
      pr: 7,
      sha: X,
      direview: X,
      updateMerge: { parentM: [MAIN], ujungMain: MAIN, catatan: null },
      metadata: {},
      runCI: [],
      wajib: ["test"],
      workflow: [],
      waktu: { mulaiMs: 0, sekarangMs: 1, batasMs: 10 },
      ujungMain: MAIN,
    });
    await jalankanGerbang(g, f(REPO), 5000, ["sensitif", "todo"]);
    cari = "adamramadhn/hermes-client-oss";
    await jalankanGerbang(g, f(cari), 5000, ["sensitif", "todo"]);
    await jalankanGerbang(g, f(cari), 5000, ["sensitif"]);
    expect(dipanggil).toEqual([REPO, "adamramadhn/hermes-client-oss"]);
  });
});
