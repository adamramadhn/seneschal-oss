import { afterAll, describe, expect, it } from "vitest";
import { approvalEfektif, approvalSensitif, buktiCI, KODE_APPROVAL } from "../src/index.js";

// biome-ignore lint/suspicious/noExplicitAny: masukan rusak
type Apa = any;

const SHA = "a".repeat(40);
const LAIN = "b".repeat(40);
const KODE_TERUJI = new Set<string>();
const catat = <T extends { lolos: boolean; kode?: string }>(h: T) => {
  if (h.kode) KODE_TERUJI.add(h.kode);
  return h;
};
const tanpa = (o: Apa, k: string) => {
  const { [k]: _, ...sisa } = o;
  return sisa;
};

const CAK = { berkas: ["src/**"], maks_baris: 400 };
const CAK_ANAK = { berkas: ["src/anak/**"] };
let n = 0;
/** Approval mentah gaya REST Cairn; default disetujui `system`. */
const apr = (o: Apa = {}) => ({
  id: `APR-${++n}`,
  project: "P-1",
  task: "T-5",
  jenis: "spec",
  kartu: { keputusan: "x" },
  status: "decided",
  keputusan: "setuju",
  catatan: null,
  pending: null,
  gerbang: null,
  dibuat: "2026-12-07T00:00:00Z",
  diputuskan: "2026-12-07T00:00:00Z",
  diputuskan_oleh: "owner",
  dibuat_peran: "system",
  anak: null,
  digantikan_oleh: null,
  versi: "v",
  ...o,
});
const spec = (o: Apa = {}) => apr({ jenis: "spec", ...o });
const kontrak = (o: Apa = {}) =>
  apr({ jenis: "kontrak", kartu: { keputusan: "x", cakupan: CAK }, ...o });
const task = (o: Apa = {}) => ({
  id: "T-5",
  induk: null,
  warisan_dicabut: false,
  judul: "x",
  ...o,
});
const anakT = (o: Apa = {}) => task({ id: "T-6", induk: "T-5", ...o });
const kontrakInduk = (o: Apa = {}) =>
  kontrak({ anak: [{ task: "T-6", judul: "anak", cakupan: CAK_ANAK }], ...o });
const gagal = (kode: string) => ({ lolos: false, kode });

describe("approvalEfektif (§5.1 butir 1, §5.5)", () => {
  const tabel: [string, Apa, Apa[], Apa][] = [
    [
      "spec + kontrak sendiri disetujui system",
      task(),
      [spec(), kontrak()],
      { lolos: true, cakupan: CAK, kriteria: null },
    ],
    ["tanpa spec", task(), [kontrak()], gagal("APPROVAL_TIDAK_ADA")],
    ["tanpa kontrak", task(), [spec()], gagal("APPROVAL_TIDAK_ADA")],
    [
      "spec menunggu",
      task(),
      [spec({ status: "waiting", keputusan: null }), kontrak()],
      gagal("APPROVAL_MENUNGGU"),
    ],
    [
      "kontrak ditolak",
      task(),
      [spec(), kontrak({ keputusan: "tolak" })],
      gagal("APPROVAL_DITOLAK"),
    ],
    [
      "spec dibuat agent",
      task(),
      [spec({ dibuat_peran: "agent" }), kontrak()],
      gagal("APPROVAL_BUKAN_SYSTEM"),
    ],
    [
      "kontrak dibuat owner",
      task(),
      [spec(), kontrak({ dibuat_peran: "owner" })],
      gagal("APPROVAL_BUKAN_SYSTEM"),
    ],
    [
      "peran null (sebelum MC2)",
      task(),
      [spec({ dibuat_peran: null }), kontrak()],
      gagal("APPROVAL_BUKAN_SYSTEM"),
    ],
    [
      "terakhir dari semua: spec agent lebih baru mengalahkan spec system",
      task(),
      [spec(), kontrak(), spec({ dibuat_peran: "agent" })],
      gagal("APPROVAL_BUKAN_SYSTEM"),
    ],
    [
      "terakhir dari semua: spec waiting lebih baru",
      task(),
      [spec(), kontrak(), spec({ status: "waiting", keputusan: null })],
      gagal("APPROVAL_MENUNGGU"),
    ],
    [
      "yang dibatalkan dilewati",
      task(),
      [spec(), kontrak(), spec({ status: "dibatalkan", keputusan: null, dibuat_peran: "agent" })],
      { lolos: true, cakupan: CAK, kriteria: null },
    ],
    [
      "urutan dari nomor APR, bukan urutan array",
      task(),
      [
        spec({ id: "APR-90" }),
        kontrak({ id: "APR-91" }),
        spec({ id: "APR-9", dibuat_peran: "agent" }),
      ],
      { lolos: true, cakupan: CAK, kriteria: null },
    ],
    [
      "APR-10 > APR-9 (numerik, bukan leksikal)",
      task(),
      [spec({ id: "APR-9" }), kontrak({ id: "APR-8" }), spec({ id: "APR-10", keputusan: "tolak" })],
      gagal("APPROVAL_DITOLAK"),
    ],
    [
      "#58 W1: approval dibatalkan dengan keputusan lama (task mundur) dilewati, tak meracuni",
      task(),
      [
        spec(),
        kontrak(),
        spec({ status: "dibatalkan", keputusan: "setuju" }),
        kontrak({ task: "T-9", status: "dibatalkan", keputusan: "tolak" }),
      ],
      { lolos: true, cakupan: CAK, kriteria: null },
    ],
    [
      "#58 W1: approval task lain yang rusak (status aneh, id bukan APR) tak diurai",
      task(),
      [
        spec(),
        kontrak(),
        { id: "X", task: "T-9", status: "aneh", jenis: "lain" },
        { id: "APR-77", task: null, jenis: "tunda" },
      ],
      { lolos: true, cakupan: CAK, kriteria: null },
    ],
    [
      "approval task lain diabaikan",
      task(),
      [spec(), kontrak(), spec({ task: "T-7", keputusan: "tolak" })],
      { lolos: true, cakupan: CAK, kriteria: null },
    ],
    [
      "kontrak tanpa cakupan",
      task(),
      [spec(), kontrak({ kartu: { keputusan: "x" } })],
      gagal("CAKUPAN_TIDAK_ADA"),
    ],
    [
      "kartu kontrak string",
      task(),
      [spec(), kontrak({ kartu: "setujui?" })],
      gagal("CAKUPAN_TIDAK_ADA"),
    ],
    // Warisan.
    [
      "anak anggota snapshot mewarisi spec + kontrak, cakupan dari entri anak",
      anakT(),
      [spec(), kontrakInduk()],
      { lolos: true, cakupan: CAK_ANAK, kriteria: null },
    ],
    ["anak bukan anggota snapshot", anakT(), [spec(), kontrak()], gagal("APPROVAL_TIDAK_ADA")],
    [
      "snapshot baru tanpa anak mencabut warisan",
      anakT(),
      [spec(), kontrakInduk(), kontrak()],
      gagal("APPROVAL_TIDAK_ADA"),
    ],
    [
      "warisan dicabut (anak mundur)",
      anakT({ warisan_dicabut: true }),
      [spec(), kontrakInduk()],
      gagal("APPROVAL_TIDAK_ADA"),
    ],
    [
      "kontrak induk efektif ditolak",
      anakT(),
      [spec(), kontrakInduk({ keputusan: "tolak" })],
      gagal("APPROVAL_DITOLAK"),
    ],
    [
      "spec induk dibuat agent",
      anakT(),
      [spec({ dibuat_peran: "agent" }), kontrakInduk()],
      gagal("APPROVAL_BUKAN_SYSTEM"),
    ],
    [
      "approval kontrak sendiri anak mengalahkan warisan (cakupan sendiri)",
      anakT(),
      [
        spec(),
        kontrakInduk(),
        kontrak({ task: "T-6", kartu: { cakupan: { berkas: ["lain/**"] } } }),
      ],
      { lolos: true, cakupan: { berkas: ["lain/**"] }, kriteria: null },
    ],
    [
      "kontrak sendiri anak waiting mengalahkan warisan yang disetujui",
      anakT(),
      [spec(), kontrakInduk(), kontrak({ task: "T-6", status: "waiting", keputusan: null })],
      gagal("APPROVAL_MENUNGGU"),
    ],
    [
      "spec sendiri anak, kontrak warisan",
      anakT(),
      [spec(), kontrakInduk(), spec({ task: "T-6" })],
      { lolos: true, cakupan: CAK_ANAK, kriteria: null },
    ],
    [
      "entri anak tanpa cakupan",
      anakT(),
      [spec(), kontrakInduk({ anak: [{ task: "T-6", judul: "a", cakupan: null }] })],
      gagal("CAKUPAN_TIDAK_ADA"),
    ],
  ];
  it.each(tabel)("%s", (_, t, a, harapan) => {
    expect(catat(approvalEfektif(t, a))).toEqual(harapan);
  });

  const rusak: [string, Apa, Apa][] = [
    ["task null", null, [spec(), kontrak()]],
    ["task tanpa warisan_dicabut", tanpa(task(), "warisan_dicabut"), [spec(), kontrak()]],
    ["approvals bukan array", task(), { 0: spec() }],
    ["id bukan APR-n", task(), [spec({ id: "APR-0" }), kontrak()]],
    ["id ganda", task(), [spec({ id: "APR-1" }), kontrak({ id: "APR-1" })]],
    ["jenis asing", task(), [spec({ jenis: "lain" }), kontrak()]],
    ["status asing", task(), [spec({ status: "aneh" }), kontrak()]],
    ["decided tanpa keputusan", task(), [spec({ keputusan: null }), kontrak()]],
    ["waiting dengan keputusan", task(), [spec({ status: "waiting" }), kontrak()]],
    [
      "dibatalkan dengan keputusan asing",
      task(),
      [spec(), kontrak(), spec({ status: "dibatalkan", keputusan: "ya" })],
    ],
    ["keputusan asing", task(), [spec({ keputusan: "ya" }), kontrak()]],
    ["dibuat_peran hilang", task(), [tanpa(spec(), "dibuat_peran"), kontrak()]],
    ["anak bukan array", task(), [spec(), kontrak({ anak: {} })]],
    [
      "getter",
      task(),
      [
        Object.defineProperty(spec(), "keputusan", { get: () => "setuju", enumerable: true }),
        kontrak(),
      ],
    ],
  ];
  it.each(rusak)("rusak: %s → MASUKAN_TIDAK_VALID", (_, t, a) => {
    expect(catat(approvalEfektif(t, a))).toEqual(gagal("MASUKAN_TIDAK_VALID"));
  });
});

const REVIEW = { sesi: "sesi-rev-1", hash_brief: "h".repeat(64), sha: SHA };
const CI = [{ nama: "test", run: 10, attempt: 1, job: 1 }];
const sens = (o: Apa = {}) =>
  apr({
    jenis: "sensitif",
    kartu: {
      keputusan: "x",
      pr: 7,
      head_sha: SHA,
      berkas_sensitif: ["package.json"],
      review: REVIEW,
      ci: CI,
    },
    ...o,
  });
const ms = (approvals: Apa[], o: Apa = {}) => ({
  task: "T-5",
  pr: 7,
  sha: SHA,
  head: SHA,
  approvals,
  review: REVIEW,
  ci: CI,
  ...o,
});
const kartuDengan = (o: Apa) => ({ kartu: { ...sens().kartu, ...o } });

describe("approvalEfektif: kriteria penerimaan (§5.1 butir 7, M5a2)", () => {
  const RENCANA = (anak: Apa[]) => ({ judul: "r", ringkasan: "r", sensitif: false, anak });
  it("spec sendiri → kartu.kriteria; warisan → entri anak di rencana.anak spec induk", () => {
    const sendiri = approvalEfektif(task(), [
      spec({ kartu: { keputusan: "x", kriteria: ["a", "b"] } }),
      kontrak(),
    ]);
    expect(sendiri).toMatchObject({ lolos: true, kriteria: ["a", "b"] });
    const specInduk = spec({
      kartu: {
        keputusan: "x",
        kriteria: ["induk"],
        rencana: RENCANA([{ task: "T-6", judul: "a", kriteria: ["c1"], sensitif: false }]),
      },
    });
    expect(approvalEfektif(anakT(), [specInduk, kontrakInduk()])).toMatchObject({
      lolos: true,
      kriteria: ["c1"],
    });
  });

  it.each([
    ["tanpa rencana", { keputusan: "x", kriteria: ["induk"] }],
    [
      "anak tak tercantum",
      { kriteria: ["i"], rencana: RENCANA([{ task: "T-7", kriteria: ["x"] }]) },
    ],
    [
      "anak tercantum dua kali",
      {
        kriteria: ["i"],
        rencana: RENCANA([
          { task: "T-6", kriteria: ["x"] },
          { task: "T-6", kriteria: ["y"] },
        ]),
      },
    ],
    [
      "kriteria anak kosong",
      { kriteria: ["i"], rencana: RENCANA([{ task: "T-6", kriteria: [] }]) },
    ],
    ["rencana bukan objek", { kriteria: ["i"], rencana: "x" }],
  ])("warisan %s → kriteria null (butir 7 menolak), butir 1 tetap dinilai", (_n, kartu) => {
    const h = approvalEfektif(anakT(), [spec({ kartu }), kontrakInduk()]);
    expect(h).toMatchObject({ lolos: true, kriteria: null });
  });
});

describe("approvalSensitif (§5.4, terikat SHA, terakhir dari semua)", () => {
  const LOLOS = { lolos: true, berkas: ["package.json"] };
  const tabel: [string, Apa, Apa][] = [
    ["sah", ms([sens()]), LOLOS],
    [
      "head = update-merge M dari X: bukti CI tak dibandingkan (eksplisit)",
      ms([sens()], { ci: "update_merge", head: LAIN }),
      LOLOS,
    ],
    [
      "M3c-4: update_merge padahal head = X → basi (re-run CI X tetap membuat kartu basi)",
      ms([sens()], { ci: "update_merge" }),
      gagal("SENSITIF_BASI_CI"),
    ],
    [
      "update_merge tetap menuntut bukti CI X yang sah di kartu",
      ms([sens(kartuDengan({ ci: [{ nama: "test" }] }))], { ci: "update_merge", head: LAIN }),
      gagal("SENSITIF_BASI_CI"),
    ],
    [
      "#58 S1: bukti review kartu kosong {} → basi",
      ms([sens(kartuDengan({ review: {} }))]),
      gagal("SENSITIF_BASI_REVIEW"),
    ],
    [
      "#58 S1: bukti review kartu sesi spasi → basi",
      ms([sens(kartuDengan({ review: { ...REVIEW, sesi: " " } }))]),
      gagal("SENSITIF_BASI_REVIEW"),
    ],
    [
      "#58 S1: putusan reviewer untuk SHA lain → basi",
      ms([sens(kartuDengan({ review: { ...REVIEW, sha: LAIN } }))], {
        review: { ...REVIEW, sha: LAIN },
      }),
      gagal("SENSITIF_BASI_REVIEW"),
    ],
    [
      "kartu.ci entri tak sah → basi",
      ms([sens(kartuDengan({ ci: [{ ...CI[0], run: 0 }] }))]),
      gagal("SENSITIF_BASI_CI"),
    ],
    [
      "#58 W1: approval sensitif dibatalkan dengan keputusan lama tetap dilewati",
      ms([sens(), sens({ status: "dibatalkan", keputusan: "tolak" })]),
      LOLOS,
    ],
    [
      "#58 W1: approval task lain yang rusak tak diurai",
      ms([sens(), { task: "T-9", id: "bukan", status: "aneh" }]),
      LOLOS,
    ],
    ["tanpa approval", ms([]), gagal("SENSITIF_TANPA_APPROVAL")],
    ["menunggu", ms([sens({ status: "waiting", keputusan: null })]), gagal("SENSITIF_MENUNGGU")],
    ["ditolak", ms([sens({ keputusan: "tolak" })]), gagal("SENSITIF_DITOLAK")],
    ["dibuat agent", ms([sens({ dibuat_peran: "agent" })]), gagal("SENSITIF_BUKAN_SYSTEM")],
    [
      "terakhir dari semua: approval agent yang lebih baru → gagal, bukan diabaikan",
      ms([sens(), sens({ dibuat_peran: "agent" })]),
      gagal("SENSITIF_BUKAN_SYSTEM"),
    ],
    [
      "terakhir dari semua: kartu baru (SHA baru) waiting",
      ms([
        sens(),
        sens({ status: "waiting", keputusan: null, ...kartuDengan({ head_sha: LAIN }) }),
      ]),
      gagal("SENSITIF_MENUNGGU"),
    ],
    [
      "yang dibatalkan dilewati",
      ms([sens(), sens({ status: "dibatalkan", keputusan: null })]),
      LOLOS,
    ],
    [
      "approval sensitif task lain diabaikan",
      ms([sens(), sens({ task: "T-9", keputusan: "tolak" })]),
      LOLOS,
    ],
    [
      "head berubah: kartu untuk SHA lain basi",
      ms([sens(kartuDengan({ head_sha: LAIN }))]),
      gagal("SENSITIF_SHA_BEDA"),
    ],
    ["PR lain", ms([sens(kartuDengan({ pr: 8 }))]), gagal("SENSITIF_PR_BEDA")],
    [
      "review ulang sesudah approval (sesi lain)",
      ms([sens()], { review: { ...REVIEW, sesi: "sesi-rev-2" } }),
      gagal("SENSITIF_BASI_REVIEW"),
    ],
    [
      "review ulang dengan brief lain",
      ms([sens()], { review: { ...REVIEW, hash_brief: "i".repeat(64) } }),
      gagal("SENSITIF_BASI_REVIEW"),
    ],
    ["tak ada putusan AMAN terkini", ms([sens()], { review: null }), gagal("SENSITIF_BASI_REVIEW")],
    [
      "kartu review null + tak ada putusan terkini (null = null tetap basi)",
      ms([sens(kartuDengan({ review: null }))], { review: null }),
      gagal("SENSITIF_BASI_REVIEW"),
    ],
    [
      "kartu tanpa bukti review",
      ms([sens(kartuDengan({ review: undefined }))]),
      gagal("SENSITIF_BASI_REVIEW"),
    ],
    [
      "CI diulang sesudah approval (attempt baru)",
      ms([sens()], { ci: [{ ...CI[0], attempt: 2 }] }),
      gagal("SENSITIF_BASI_CI"),
    ],
    ["CI sekarang tidak hijau", ms([sens()], { ci: null }), gagal("SENSITIF_BASI_CI")],
  ];
  it.each(tabel)("%s", (_, m, harapan) => {
    expect(catat(approvalSensitif(m))).toEqual(harapan);
  });

  const rusak: [string, Apa][] = [
    ["masukan null", null],
    ["sha tak sah", ms([sens()], { sha: "abc" })],
    ["pr 0", ms([sens()], { pr: 0 })],
    ["kartu string", ms([sens({ kartu: "setuju?" })])],
    ["kartu tanpa ci", ms([sens(kartuDengan({ ci: undefined }))])],
    ["kartu ci kosong", ms([sens(kartuDengan({ ci: [] }))])],
    ["#58 S2: key ci hilang", tanpa(ms([sens()]), "ci")],
    ["#58 S1: review masukan {}", ms([sens()], { review: {} })],
    ["review masukan tanpa sha", ms([sens()], { review: tanpa(REVIEW, "sha") })],
    ["ci masukan string lain", ms([sens()], { ci: "lewati" })],
    ["M3c-4: bukti CI X padahal head = M", ms([sens()], { head: LAIN })],
    ["head hilang", tanpa(ms([sens()]), "head")],
    ["review #66 D1: head huruf besar", ms([sens()], { head: SHA.toUpperCase() })],
    ["review #66 D1: head 39 heks", ms([sens()], { head: SHA.slice(1) })],
    ["review #66 D1: head 41 heks", ms([sens()], { head: `${SHA}a` })],
    ["entri approval bukan objek", ms([sens(), "x"])],
    ["berkas_sensitif bukan array", ms([sens(kartuDengan({ berkas_sensitif: "package.json" }))])],
    ["berkas_sensitif berisi angka", ms([sens(kartuDengan({ berkas_sensitif: [1] }))])],
    ["kartu tanpa head_sha", ms([sens(kartuDengan({ head_sha: undefined }))], {})],
  ];
  it.each(rusak)("rusak: %s → tidak lolos", (_, m) => {
    const h = catat(approvalSensitif(m));
    expect(h.lolos).toBe(false);
  });
  it("#58 S2: key ci hilang / masukan review rusak → MASUKAN_TIDAK_VALID", () => {
    expect(approvalSensitif(tanpa(ms([sens()]), "ci"))).toEqual(gagal("MASUKAN_TIDAK_VALID"));
    expect(approvalSensitif(ms([sens()], { review: {} }))).toEqual(gagal("MASUKAN_TIDAK_VALID"));
    // Sesi kosong/spasi di masukan DAN kartu tetap tidak sah (bukan "sama").
    const kosong = { ...REVIEW, sesi: " " };
    expect(
      approvalSensitif(ms([sens(kartuDengan({ review: kosong }))], { review: kosong })),
    ).toEqual(gagal("MASUKAN_TIDAK_VALID"));
  });
  it("kartu tanpa head_sha = SHA beda (gagal-tertutup)", () => {
    expect(approvalSensitif(ms([sens(kartuDengan({ head_sha: undefined }))]))).toEqual(
      gagal("SENSITIF_SHA_BEDA"),
    );
  });
});

describe("buktiCI (M3c): bukti job wajib hanya bila CI hijau", () => {
  const job = (o: Apa = {}) => ({
    id: 1,
    name: "test",
    status: "completed",
    conclusion: "success",
    head_sha: SHA,
    run_id: 10,
    run_attempt: 1,
    ...o,
  });
  const run = (o: Apa = {}, j: Apa[] = [job()]) => ({
    run: {
      id: 10,
      path: ".github/workflows/ci.yml",
      event: "pull_request",
      run_attempt: 1,
      status: "completed",
      head_sha: SHA,
      repository: { full_name: "adamramadhn/seneschal-oss" },
      head_repository: { full_name: "adamramadhn/seneschal-oss" },
      head_branch: "seneschal/T-5",
      pull_requests: [{ number: 7, base: { ref: "main" }, head: { ref: "seneschal/T-5" } }],
      ...o,
    },
    job: j,
  });
  const m = (o: Apa = {}) => ({
    sha: SHA,
    repo: "adamramadhn/seneschal-oss",
    pr: 7,
    task: "T-5",
    wajib: ["test"],
    workflow: [".github/workflows/ci.yml"],
    run: [run()],
    waktu: { mulaiMs: 0, sekarangMs: 1, batasMs: 10 },
    ...o,
  });
  it("hijau → bukti terurut nama", () => {
    const j = [job({ id: 3, name: "z" }), job({ id: 2, name: "a" }), job({ id: 4, name: "lain" })];
    expect(buktiCI(m({ wajib: ["z", "a"], run: [run({ run_attempt: 1 }, j)] }))).toEqual([
      { nama: "a", run: 10, attempt: 1, job: 2 },
      { nama: "z", run: 10, attempt: 1, job: 3 },
    ]);
    expect(
      buktiCI(m({ run: [run({ run_attempt: 3 }, [job({ run_attempt: 3, id: 9 })])] })),
    ).toEqual([{ nama: "test", run: 10, attempt: 3, job: 9 }]);
  });
  it.each([
    ["gagal", m({ run: [run({}, [job({ conclusion: "failure" })])] })],
    ["menunggu", m({ run: [run({ status: "in_progress" })] })],
    ["rusak", m({ run: null })],
    ["null", null],
  ] as [string, Apa][])("%s → null", (_, x) => {
    expect(buktiCI(x)).toBeNull();
  });
});

afterAll(() => {
  for (const k of KODE_APPROVAL) expect(KODE_TERUJI, k).toContain(k);
  for (const k of KODE_TERUJI) expect(KODE_APPROVAL, k).toContain(k);
});

describe("#58 W1 dengan data Cairn ASLI: approval decided lalu task mundur", () => {
  it("approval task A yang dibatalkan (keputusan tetap setuju) tak meracuni task B", async () => {
    const cairn = (p: string) =>
      import(/* @vite-ignore */ new URL(`../../cairn/src/${p}`, import.meta.url).href);
    const { Ledger } = await cairn("service/ledger.ts");
    const l = Ledger.buka(":memory:");
    const AGENT = { peran: "agent", pelaku: "uji" };
    const SYSTEM = { peran: "system", pelaku: "uji" };
    const OWNER = { peran: "owner", pelaku: "uji" };
    const p = l.projects.create(AGENT, {
      nama: "x",
      tujuan: "y",
      repo: "adamramadhn/seneschal-oss",
    });
    const buat = (t: string) => {
      for (const jenis of ["spec", "kontrak"]) {
        const kartu = { keputusan: "x", ...(jenis === "kontrak" && { cakupan: CAK }) };
        const a = l.approvals.create(SYSTEM, { task: t, jenis, kartu });
        l.approvals.decide(OWNER, a.id, { keputusan: "setuju" });
      }
    };
    const A = l.tasks.create(AGENT, { project: p.id, judul: "A" }).id;
    const B = l.tasks.create(AGENT, { project: p.id, judul: "B" }).id;
    buat(A);
    buat(B);
    const nilai = () =>
      approvalEfektif(
        JSON.parse(JSON.stringify(l.tasks.get(B))),
        JSON.parse(JSON.stringify(l.approvals.list({ project: p.id }))),
      );
    expect(nilai()).toEqual({ lolos: true, cakupan: CAK, kriteria: null });
    l.tasks.transisi(AGENT, A, { status: "desain" });
    l.tasks.transisi(AGENT, A, { status: "spec" });
    const daftar = l.approvals.list({ project: p.id }) as Apa[];
    // Data sah Cairn: dibatalkan + keputusan lama tetap ada.
    expect(
      daftar.some((a) => a.task === A && a.status === "dibatalkan" && a.keputusan === "setuju"),
    ).toBe(true);
    expect(nilai()).toEqual({ lolos: true, cakupan: CAK, kriteria: null });
    // Task A sendiri: approval efektifnya kini tidak ada (dibatalkan tak pernah dihitung).
    expect(
      approvalEfektif(
        JSON.parse(JSON.stringify(l.tasks.get(A))),
        JSON.parse(JSON.stringify(daftar)),
      ),
    ).toEqual({ lolos: false, kode: "APPROVAL_TIDAK_ADA" });
  });
});
