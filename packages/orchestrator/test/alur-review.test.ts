import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NAMA_BUNDLE_REVIEW } from "../src/alur/review.js";
import {
  type CatatanReview,
  type FaktaDiff,
  gerbangM3c,
  hapusCloneReview,
  hashKriteria,
  KlienCairnHttp,
  kartuKontrak,
  kartuSpec,
  klienApproval,
  kodeReviewSementara,
  konfigGit,
  langkahPascaReview,
  langkahReview,
  nilaiCI,
  type OpsiLangkahReview,
  PeluncurLokal,
  StatusDaemon,
  siapkanCloneReview,
  VERSI_TEMPLAT_REVIEWER,
} from "../src/index.js";
import { commit, dirBaru, g } from "./git/helpers.js";
import { BINER_PALSU } from "./helpers.js";

// biome-ignore lint/suspicious/noExplicitAny: palsu
type Apa = any;

const SESI_W = "11111111-aaaa-4aaa-8aaa-111111111111";
const SESI_R = "22222222-aaaa-4aaa-8aaa-222222222222";
const k = konfigGit({ batasWaktuMs: 30_000 });
/** Clone review dibuat baca-saja: dihapus dengan `hapusCloneReview` sebelum pembersih direktori. */
const cloneDibuat: string[] = [];
afterEach(() => {
  for (const c of cloneDibuat.splice(0)) hapusCloneReview(c);
});

/** Mirror bare dengan `main` dan `refs/karantina/T-7` = satu commit di atasnya. */
async function dunia(berkas = "src/a.ts", kriteria: string[] | null = ["fitur a ada"]) {
  // Cairn asli: task ke-7 (= T-7, ref karantina mirror) dengan spec (kriteria) + kontrak `system` disetujui.
  const c = duniaCairn(7);
  if (kriteria) await siapkanApproval(c, kriteria);
  const akar = dirBaru();
  const kerja = join(akar, "kerja");
  mkdirSync(kerja);
  g(kerja, "init", "-q", "-b", "main");
  const main = commit(kerja, "README.md", "halo\n");
  mkdirSync(join(kerja, "src"), { recursive: true });
  const x = commit(kerja, berkas, "export const a = 1;\n");
  const mirror = join(akar, "mirror.git");
  g(akar, "init", "-q", "--bare", "-b", "main", mirror);
  g(kerja, "push", "-q", mirror, `${main}:refs/heads/main`, `${x}:refs/karantina/T-7`);
  const masuk = join(akar, "masuk");
  const log = join(akar, "log");
  const netral = join(akar, "netral");
  for (const d of [masuk, log, netral]) mkdirSync(d, { mode: 0o700 });
  const status = StatusDaemon.memori();
  status.mulaiSesi({ sesi: SESI_W, task: "T-7", jenis: "pekerja", slot: "p1", putaran: 0 });
  const clone = join(akar, "clone");
  cloneDibuat.push(clone);
  const opsi = (o: Partial<OpsiLangkahReview> = {}): OpsiLangkahReview => ({
    task: "T-7",
    repo: "adamramadhn/seneschal-oss",
    sha: x,
    ujungMain: main,
    putaran: 0,
    sesiId: SESI_R,
    status,
    git: k,
    mirror,
    masuk,
    cairn: c.sys,
    giliran: {
      peluncur: new PeluncurLokal(),
      lokalDisengaja: true,
      cwdNetral: netral,
      clone,
      dirLog: log,
      model: "opus",
      effort: "high",
      batasWaktuDetik: 20,
      biner: BINER_PALSU,
    },
    siapkanClone: (bundle) => siapkanCloneReview(k, bundle, "T-7", x, clone).then(() => {}),
    ...o,
  });
  return { akar, main, x, mirror, masuk, log, netral, status, opsi, c };
}

describe("langkahReview (M5a2): fakta mirror → bundle/clone → reviewer → catatan per SHA", () => {
  it("putusan AMAN disimpan per SHA; sesi penulis = semua sesi pekerja; config MCP dibersihkan", async () => {
    const d = await dunia();
    writeFileSync(join(d.netral, "skenario"), "review-aman");
    let cabut = 0;
    const h = await langkahReview(d.opsi({ setelahSesi: () => void cabut++ }));
    expect(h).toMatchObject({ aksi: "putusan", catatan: { putusan: "aman", sha: d.x } });
    if (h.aksi !== "putusan") throw new Error("x");
    expect(h.fakta.head).toBe(d.x);
    expect((await d.status.review("T-7", d.x))?.putusan).toBe("aman");
    expect(d.status.sesiTask("T-7").map((s) => [s.jenis, s.hasil])).toEqual([
      ["pekerja", null],
      ["reviewer", "SELESAI"],
    ]);
    expect(cabut).toBe(1);
    expect(readdirSync(d.log).filter((f) => f.endsWith(".mcp.json"))).toEqual([]);
    // Brief: kriteria dinamai KP-i, head X dari mirror.
    const echo = JSON.parse(readFileSync(join(d.netral, "echo.json"), "utf8"));
    expect(echo.stdin).toContain("KP-1: fitur a ada");
    expect(echo.stdin).not.toContain("KP-1: KP-1"); // tak dinomori dua kali
    expect(echo.stdin).toContain(`head: ${d.x}`);
    // #84 S4: catatan terikat kriteria spec efektif yang SAMA dengan gerbang → butir 3 lolos.
    expect(h.catatan.bukti.hashKriteria).toBe(hashKriteria(["fitur a ada"]));
    expect(h.catatan.bukti.versiTemplat).toBe(VERSI_TEMPLAT_REVIEWER);
    const g = gerbangM3c({
      cairn: d.c.sys,
      diff: async () => h.fakta,
      review: (t, s) => d.status.review(t, s),
    });
    const f = {
      repo: REPO,
      task: "T-7",
      sha: d.x,
      direview: d.x,
      updateMerge: { parentM: [d.main], ujungMain: d.main, catatan: null },
    } as Apa;
    expect(await g.reviewer(f)).toEqual({ lolos: true });
    // Spec diubah sesudah review (kriteria baru disetujui) → putusan lama tak berlaku di butir 3.
    await siapkanApproval(d.c, ["fitur a ada", "fitur b ada"], false);
    expect(await g.reviewer(f)).toEqual({ lolos: false, kode: "REVIEWER_BELUM_AMAN" });
  });

  it("kriteria dari Cairn: tanpa spec, task repo lain, atau task Cairn ber-id lain → gagal tanpa sesi", async () => {
    const d = await dunia("src/a.ts", null);
    writeFileSync(join(d.netral, "skenario"), "review-aman");
    expect(await langkahReview(d.opsi())).toEqual({
      aksi: "gagal",
      task: "T-7",
      kode: "APPROVAL_TIDAK_ADA",
      sementara: false,
    });
    const e = await dunia();
    expect(await langkahReview(e.opsi({ repo: "adamramadhn/lain" }))).toMatchObject({
      kode: "TASK_REPO_BEDA",
    });
    const palsu = {
      task: async () => ({ id: "T-8", project: "PRJ-1", repo: REPO }),
      approvals: async () => [],
    };
    expect(await langkahReview(e.opsi({ cairn: palsu as Apa }))).toMatchObject({
      kode: "CAIRN_DATA_RUSAK",
    });
    const melempar = {
      task: async () => {
        throw new Error("jaringan");
      },
      approvals: async () => [],
    };
    expect(await langkahReview(e.opsi({ cairn: melempar as Apa }))).toMatchObject({
      kode: "CAIRN_GAGAL",
    });
    for (const x of [d, e]) expect(x.status.sesiTask("T-7")).toHaveLength(1); // hanya sesi pekerja
  });

  it("#81 S4: review.bundle sisa giliran gagal sebelumnya dihapus dulu → review tetap jalan", async () => {
    const d = await dunia();
    writeFileSync(join(d.netral, "skenario"), "review-aman");
    writeFileSync(join(d.masuk, NAMA_BUNDLE_REVIEW), "sisa");
    expect(await langkahReview(d.opsi())).toMatchObject({ aksi: "putusan" });
  });

  it("#81 C3: SHA bukan ujung refs/karantina/T-n → HEAD_BUKAN_KARANTINA permanen, tanpa sesi", async () => {
    const d = await dunia();
    writeFileSync(join(d.netral, "skenario"), "review-aman");
    expect(await langkahReview(d.opsi({ sha: d.main }))).toEqual({
      aksi: "gagal",
      task: "T-7",
      kode: "HEAD_BUKAN_KARANTINA",
      sementara: false,
    });
    expect(d.status.sesiTask("T-7")).toHaveLength(1);
  });

  it("#81 W1-lanjutan: spec baru masih waiting → langkahReview menunggu_pemilik tanpa sesi", async () => {
    const d = await dunia();
    writeFileSync(join(d.netral, "skenario"), "review-aman");
    await ajukanSpec(d.c, ["fitur a ada", "fitur baru"]);
    expect(await langkahReview(d.opsi())).toEqual({
      aksi: "menunggu_pemilik",
      task: "T-7",
      kode: "APPROVAL_MENUNGGU",
    });
    expect(d.status.sesiTask("T-7")).toHaveLength(1); // hanya sesi pekerja
  });

  it("#81 S1: pengklasifikasi kode gagal — infrastruktur sementara, isi/agent/data permanen", () => {
    for (const k of [
      "SPAWN_GAGAL",
      "BATAS_WAKTU",
      "KELUAR_NON_NOL",
      "GILIRAN_GALAT",
      "STATUS_GAGAL",
      "FAKTA_GAGAL",
      "CAIRN_GAGAL",
      "SLOT_AKTIF",
      "PEMERIKSA_GALAT",
    ])
      expect([k, kodeReviewSementara(k)]).toEqual([k, true]);
    for (const k of [
      "DIFF_TIDAK_LENGKAP",
      "KRITERIA_TERPOTONG",
      "TASK_REPO_BEDA",
      "KARTU_TERLALU_BESAR",
      "PENERIMAAN_TAK_DINAMAI:KP-1",
      "PENERIMAAN_KRITERIA_TIDAK_ADA",
      "APPROVAL_TIDAK_ADA",
      "KELUARAN_SHA_BEDA",
      "SENSITIF_BERKAS_BEDA",
      "HEAD_BUKAN_KARANTINA",
    ])
      expect([k, kodeReviewSementara(k)]).toEqual([k, false]);
  });

  it("sesi reviewer = sesi penulis → ditolak (bukan putusan); perlu perbaikan tetap disimpan", async () => {
    const d = await dunia();
    writeFileSync(join(d.netral, "skenario"), "review-aman");
    // Id sesi sudah tercatat sebagai pekerja: tak bisa dicatat lagi → tak dimulai (STATUS_KONFLIK sejak #80).
    const r = await langkahReview(d.opsi({ sesiId: SESI_W }));
    expect(r.aksi).toBe("gagal");
    expect(["STATUS_KONFLIK", "STATUS_GAGAL"]).toContain((r as Apa).kode);
    expect(await d.status.review("T-7", d.x)).toBeNull();
    const e = await dunia();
    writeFileSync(join(e.netral, "skenario"), "review-perlu");
    const h = await langkahReview(e.opsi());
    expect(h).toMatchObject({ aksi: "putusan", catatan: { putusan: "perlu_perbaikan" } });
    expect((await e.status.review("T-7", e.x))?.putusan).toBe("perlu_perbaikan");
  });

  it("keluaran reviewer tak sah → gagal kode tetap, tak disimpan; sesi ditandai dengan kodenya", async () => {
    const d = await dunia();
    writeFileSync(join(d.netral, "skenario"), "review-sha-beda");
    const h = await langkahReview(d.opsi());
    expect(h).toMatchObject({ aksi: "gagal", sesi: SESI_R });
    expect(await d.status.review("T-7", d.x)).toBeNull();
    expect(d.status.sesiTask("T-7")[1]?.hasil).toBe((h as Apa).kode);
  });

  it("SHA tak ada di mirror / argumen tak sah → gagal tanpa sesi", async () => {
    const d = await dunia();
    expect(await langkahReview(d.opsi({ sha: "f".repeat(40) }))).toMatchObject({ aksi: "gagal" });
    expect(await langkahReview(d.opsi({ sesiId: "x" }))).toMatchObject({
      kode: "ARGUMEN_TIDAK_VALID",
    });
    expect(d.status.sesiTask("T-7")).toHaveLength(1);
  });
});

describe("nilaiCI", () => {
  const job = (o: Apa = {}) => ({
    id: 3,
    name: "test",
    status: "completed",
    conclusion: "success",
    head_sha: "a".repeat(40),
    run_id: 10,
    run_attempt: 1,
    ...o,
  });
  const run = (o: Apa = {}) => ({
    id: 10,
    path: ".github/workflows/ci.yml",
    event: "pull_request",
    run_attempt: 1,
    status: "completed",
    head_sha: "a".repeat(40),
    repository: { full_name: "o/r" },
    head_repository: { full_name: "o/r" },
    head_branch: "seneschal/T-7",
    pull_requests: [{ number: 7, base: { ref: "main" }, head: { ref: "seneschal/T-7" } }],
    ...o,
  });
  const opsi = (runCI: unknown, gagal = false) => ({
    repo: "o/r",
    task: "T-7",
    pr: 7,
    sha: "a".repeat(40),
    wajib: ["test"],
    github: {
      runCI: async () => {
        if (gagal) throw new Error("x");
        return runCI as never;
      },
    },
    mirror: {
      segarkanMain: async () => "b".repeat(40),
      workflowMain: async () => [".github/workflows/ci.yml"],
    },
    waktu: { mulaiMs: 0, sekarangMs: 1, batasMs: 10 },
  });
  it("hijau → bukti; berjalan → menunggu; gagal → gagal; fakta gagal → menunggu", async () => {
    expect(await nilaiCI(opsi([{ run: run(), job: [job()] }]))).toMatchObject({
      status: "hijau",
      bukti: [{ nama: "test", run: 10, attempt: 1, job: 3 }],
      ujungMain: "b".repeat(40),
    });
    expect(
      await nilaiCI(
        opsi([
          {
            run: run({ status: "in_progress" }),
            job: [job({ status: "in_progress", conclusion: null })],
          },
        ]),
      ),
    ).toMatchObject({ status: "menunggu" });
    expect(
      await nilaiCI(opsi([{ run: run(), job: [job({ conclusion: "failure" })] }])),
    ).toMatchObject({ status: "gagal" });
    expect(await nilaiCI(opsi([], true))).toEqual({ status: "menunggu", kode: "FAKTA_GAGAL" });
  });

  it("#81 W2: data CI rusak / wajib kosong (MASUKAN_TIDAK_VALID) → galat infrastruktur, BUKAN gagal pekerja", async () => {
    expect(await nilaiCI(opsi([{ run: run(), job: "bukan larik" }]))).toEqual({
      status: "galat",
      kode: "MASUKAN_TIDAK_VALID",
    });
    expect(await nilaiCI(opsi("rusak"))).toEqual({ status: "galat", kode: "MASUKAN_TIDAK_VALID" });
    expect(await nilaiCI({ ...opsi([{ run: run(), job: [job()] }]), wajib: [] })).toEqual({
      status: "galat",
      kode: "MASUKAN_TIDAK_VALID",
    });
    // Kegagalan CI sungguhan tetap `gagal` (kembali ke pekerja).
    expect(await nilaiCI(opsi([{ run: run(), job: [job({ conclusion: "failure" })] }]))).toEqual({
      status: "gagal",
      kode: "CI_GAGAL",
    });
  });
});

// Cairn ASLI in-process untuk kartu sensitif + enqueue.
const cairn = (p: string) =>
  import(/* @vite-ignore */ new URL(`../../cairn/src/${p}`, import.meta.url).href);
const { buatApp } = await cairn("http/app.ts");
const { Ledger } = await cairn("service/ledger.ts");
const TOKEN = {
  owner: "owner-token-0123456789abcdef0123456789",
  system: "system-token-0123456789abcdef012345678",
  agent: "agent-token-0123456789abcdef0123456789",
};
const REPO = "adamramadhn/seneschal-oss";

/** Cairn in-process; `nTask` task dibuat, yang terakhir dipakai (`T-<nTask>`). */
function duniaCairn(nTask = 1) {
  const l = Ledger.buka(":memory:");
  const app = buatApp({ ledger: l, token: TOKEN });
  const AGENT = { peran: "agent", pelaku: "uji" };
  const p = l.projects.create(AGENT, { nama: "x", tujuan: "y", repo: REPO });
  let t = l.tasks.create(AGENT, { project: p.id, judul: "t", repo: REPO });
  for (let i = 1; i < nTask; i++)
    t = l.tasks.create(AGENT, { project: p.id, judul: "t", repo: REPO });
  const http = (peran: keyof typeof TOKEN) =>
    new KlienCairnHttp({
      url: "http://cairn.lokal",
      token: TOKEN[peran],
      fetch: ((u: URL, init: RequestInit) => app.request(u.toString(), init)) as Apa,
    });
  const sys = klienApproval((m, j, b, i) => http("system").kirimApi(m, j, b, i));
  const putus = (id: string, keputusan: "setuju" | "tolak") =>
    http("owner").kirimApi("POST", `/ledger/approvals/${id}/decide`, {
      keputusan,
      ...(keputusan === "tolak" && { catatan: "tidak" }),
    });
  const antre: [string, string, number | undefined][] = [];
  const harapan: [string, string][] = [];
  return { l, t: t.id as string, sys, putus, antre, harapan };
}

/** Ajukan spec baru (kriteria) `system` untuk task dunia Cairn TANPA diputuskan (Cairn: `waiting`). */
async function ajukanSpec(c: ReturnType<typeof duniaCairn>, kriteria: string[]): Promise<string> {
  const spec = kartuSpec({ keputusan: "Spec?", konteks: "x", kriteria });
  if (!spec.ok) throw new Error("kartu");
  return c.sys.buatApproval({ task: c.t, jenis: "spec", kartu: spec.kartu } as Apa);
}

/** Approval spec (kriteria) [+ kontrak] `system` untuk task dunia Cairn, disetujui pemilik. */
async function siapkanApproval(
  c: ReturnType<typeof duniaCairn>,
  kriteria: string[],
  kontrak = true,
) {
  const spec = kartuSpec({ keputusan: "Spec?", konteks: "x", kriteria });
  const kon = kartuKontrak({
    keputusan: "Kontrak?",
    konteks: "x",
    cakupan: { berkas: ["src/**", "docs/**", "packages/**"] },
  });
  if (!spec.ok || !kon.ok) throw new Error("kartu");
  const kartu: [string, unknown][] = [["spec", spec.kartu]];
  if (kontrak) kartu.push(["kontrak", kon.kartu]);
  for (const [jenis, k] of kartu)
    await c.putus(await c.sys.buatApproval({ task: c.t, jenis, kartu: k } as Apa), "setuju");
}

describe("langkahPascaReview: kartu sensitif (idempoten) → approval pemilik → enqueue", () => {
  const X = "a".repeat(40);
  const KRIT = ["fitur ada"];
  const TES = "packages/o/test/a.test.ts";
  const entri = (path: string, barisTambah = ["x"]) => ({
    path,
    status: "M" as const,
    modeLama: "100644",
    modeBaru: "100644",
    tambah: barisTambah.length,
    hapus: 0,
    barisTambah,
    byteBerubah: 1,
    aneh: [],
  });
  /** Diff X: berkas `path` + tes penerimaan KP-1 di berkas yang dijalankan CI (butir 7). */
  const fakta = (path: string, kp = true): FaktaDiff => ({
    mergeBase: "b".repeat(40),
    head: X,
    entri: [entri(path), ...(kp ? [entri(TES, ['it("KP-1: fitur ada", () => {});'])] : [])],
  });
  /** Dunia Cairn dengan spec (KRIT) + kontrak disetujui untuk task-nya. */
  const siap = async () => {
    const c = duniaCairn();
    await siapkanApproval(c, KRIT);
    return c;
  };
  const catatan = (task: string, o: Partial<CatatanReview> = {}): CatatanReview => ({
    task,
    sha: X,
    putusan: "aman",
    ringkasan: "ok",
    temuan: [],
    bukti: {
      hashBrief: "h".repeat(64),
      hashSkema: "s",
      sesi: SESI_R,
      model: "opus",
      modelSesi: null,
      effort: "high",
      berkasStream: "/x",
      hashKriteria: hashKriteria(KRIT),
      versiTemplat: VERSI_TEMPLAT_REVIEWER,
    },
    ...o,
  });
  const ci = [{ nama: "test", run: 10, attempt: 1, job: 3 }];
  const opsi = (c: ReturnType<typeof duniaCairn>, path = "src/a.ts", o: Apa = {}) => ({
    task: c.t,
    repo: REPO,
    pr: 7,
    sha: X,
    fakta: fakta(path),
    catatan: catatan(c.t),
    ci,
    cairn: c.sys,
    antrean: {
      enqueue: async (t: string, h: string, _d?: readonly string[], pr?: number) =>
        void c.antre.push([t, h, pr]),
    },
    status: { setelHarapan: (t: string, s: string) => void c.harapan.push([t, s]) },
    ...o,
  });

  it("sensitif: kartu dibuat sekali (idempoten), menunggu → setuju → enqueue dengan harapan", async () => {
    const c = await siap();
    const a = await langkahPascaReview(opsi(c));
    expect(a).toMatchObject({ aksi: "menunggu_pemilik" });
    const b = await langkahPascaReview(opsi(c));
    expect(b).toEqual(a); // APR sama: tak ada kartu ganda
    expect(c.antre).toEqual([]);
    await c.putus((a as Apa).kartu, "setuju");
    expect(await langkahPascaReview(opsi(c))).toEqual({
      aksi: "antre",
      task: c.t,
      sha: X,
      kartu: (a as Apa).kartu,
    });
    expect(c.harapan).toEqual([[c.t, X]]);
    expect(c.antre).toEqual([[c.t, X, 7]]);
  });

  it("ditolak pemilik → ditolak_pemilik (tak diulang, tak antre)", async () => {
    const c = await siap();
    const a = await langkahPascaReview(opsi(c));
    await c.putus((a as Apa).kartu, "tolak");
    expect(await langkahPascaReview(opsi(c))).toMatchObject({ aksi: "ditolak_pemilik" });
    expect(c.antre).toEqual([]);
  });

  it("#81 S3: docs saja tanpa tes KP-i → perbaikan (butir 7) SEBELUM kartu/enqueue, bukan item halted", async () => {
    const c = await siap();
    expect(
      await langkahPascaReview(opsi(c, "docs/a.md", { fakta: fakta("docs/a.md", false) })),
    ).toEqual({
      aksi: "perbaikan",
      task: c.t,
      kode: "PENERIMAAN:PENERIMAAN_TES_TIDAK_ADA:KP-1",
    });
    // Di luar cakupan kontrak (butir 4) → perbaikan juga; TODO tanpa PND (butir 6) → perbaikan.
    expect(await langkahPascaReview(opsi(c, "lain/x.ts"))).toMatchObject({
      aksi: "perbaikan",
      kode: "CAKUPAN:CAKUPAN_KELUAR",
    });
    const todo = { ...fakta("src/a.ts"), entri: [entri("src/a.ts", ["// TODO perbaiki"])] };
    todo.entri.push(entri(TES, ['it("KP-1: fitur ada", () => {});']));
    expect(await langkahPascaReview(opsi(c, "src/a.ts", { fakta: todo }))).toMatchObject({
      aksi: "perbaikan",
      kode: "TODO:TODO_TANPA_PND",
    });
    expect(c.antre).toEqual([]);
    expect(c.l.approvals.list({}).filter((a: Apa) => a.jenis === "sensitif")).toEqual([]);
    // Kode perbaikan wajib lolos validasi kode status daemon (huruf besar; tabel alur/sesi).
    const r = await langkahPascaReview(opsi(c, "lain/x.ts"));
    expect((r as Apa).kode).toMatch(/^[A-Z0-9_:.-]{1,128}$/);
  });

  it("#81 W1: spec disetujui ulang (kriteria bertambah) sesudah review → review_ulang, TIDAK di-enqueue", async () => {
    const c = await siap();
    const a = await langkahPascaReview(opsi(c));
    expect(a).toMatchObject({ aksi: "menunggu_pemilik" });
    // Pemilik menyetujui spec baru dengan kriteria tambahan, lalu menyetujui kartu sensitif.
    await siapkanApproval(c, [...KRIT, "kriteria baru"], false);
    await c.putus((a as Apa).kartu, "setuju");
    expect(await langkahPascaReview(opsi(c))).toEqual({
      aksi: "review_ulang",
      task: c.t,
      kode: "REVIEW_BASI",
    });
    expect(c.antre).toEqual([]);
    expect(c.harapan).toEqual([]);
  });

  it("#81 W1-lanjutan: spec baru masih waiting → menunggu_pemilik (kartu null, tanpa antre/kartu baru); disetujui → review_ulang", async () => {
    const c = await siap();
    const a = await langkahPascaReview(opsi(c));
    expect(a).toMatchObject({ aksi: "menunggu_pemilik" });
    const sensitif = () => c.l.approvals.list({}).filter((x: Apa) => x.jenis === "sensitif").length;
    expect(sensitif()).toBe(1);
    const specBaru = await ajukanSpec(c, [...KRIT, "kriteria baru"]);
    for (let i = 0; i < 3; i++)
      expect(await langkahPascaReview(opsi(c))).toEqual({
        aksi: "menunggu_pemilik",
        task: c.t,
        kartu: null,
      });
    expect(c.antre).toEqual([]);
    expect(sensitif()).toBe(1); // tak ada kartu baru selama spec menunggu
    await c.putus(specBaru, "setuju");
    expect(await langkahPascaReview(opsi(c))).toEqual({
      aksi: "review_ulang",
      task: c.t,
      kode: "REVIEW_BASI",
    });
    expect(c.antre).toEqual([]);
  });

  it("#90: spec baru diajukan di sela reviewTerikat dan butir 1 praGerbang → menunggu_pemilik (bukan gagal)", async () => {
    const c = await siap();
    let n = 0;
    const cairn = Object.assign(Object.create(c.sys), {
      approvals: async (p: string) => {
        const r = await c.sys.approvals(p);
        if (++n === 1) await ajukanSpec(c, [...KRIT, "kriteria baru"]); // sesudah reviewTerikat membaca
        return r;
      },
    }) as typeof c.sys;
    expect(await langkahPascaReview(opsi(c, "src/a.ts", { cairn }))).toEqual({
      aksi: "menunggu_pemilik",
      task: c.t,
      kartu: null,
    });
    expect(c.antre).toEqual([]);
    expect(c.l.approvals.list({}).filter((x: Apa) => x.jenis === "sensitif")).toEqual([]);
  });

  it("#81 S-a: pengklasifikasi membuang awalan <BUTIR>: dari praGerbang", () => {
    expect(kodeReviewSementara("APPROVAL:APPROVAL_DITOLAK")).toBe(false);
    expect(kodeReviewSementara("CAKUPAN:CAKUPAN_TIDAK_VALID")).toBe(false);
    expect(kodeReviewSementara("TODO:TODO_TIDAK_VALID")).toBe(false);
    expect(kodeReviewSementara("PENERIMAAN:REPO_TIDAK_DIKENAL")).toBe(false);
    expect(kodeReviewSementara("TODO:PEMERIKSA_GALAT")).toBe(true);
    expect(kodeReviewSementara("APPROVAL:CAIRN_GAGAL")).toBe(true);
  });

  it("#81 W1: catatan tanpa ikatan kriteria (hashKriteria null) / templat lama → review_ulang", async () => {
    const c = await siap();
    const tanpa = catatan(c.t);
    for (const bukti of [
      { ...tanpa.bukti, hashKriteria: null },
      { ...tanpa.bukti, versiTemplat: VERSI_TEMPLAT_REVIEWER - 1 },
    ])
      expect(
        await langkahPascaReview(opsi(c, "src/a.ts", { catatan: { ...tanpa, bukti } })),
      ).toMatchObject({ aksi: "review_ulang" });
    expect(c.antre).toEqual([]);
  });

  it("putusan bukan AMAN / untuk SHA lain / fakta SHA lain → gagal tanpa kartu", async () => {
    const c = await siap();
    expect(
      await langkahPascaReview(
        opsi(c, "src/a.ts", { catatan: catatan(c.t, { putusan: "tolak" }) }),
      ),
    ).toMatchObject({ kode: "REVIEW_BUKAN_AMAN" });
    expect(
      await langkahPascaReview(
        opsi(c, "src/a.ts", { catatan: catatan(c.t, { sha: "c".repeat(40) }) }),
      ),
    ).toMatchObject({ kode: "REVIEW_BUKAN_AMAN" });
    expect(
      await langkahPascaReview(
        opsi(c, "src/a.ts", { fakta: { ...fakta("src/a.ts"), head: "c".repeat(40) } }),
      ),
    ).toMatchObject({ kode: "FAKTA_BUKAN_SHA", sementara: false });
    expect(c.l.approvals.list({}).filter((a: Apa) => a.jenis === "sensitif")).toEqual([]);
  });
});
