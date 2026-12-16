import { describe, expect, it } from "vitest";
import {
  approvalEfektif,
  type BuktiRencana,
  KlienCairnHttp,
  klienApproval,
  type Rencana,
  terapkanRencana,
  validasiRencana,
} from "../src/index.js";

// biome-ignore lint/suspicious/noExplicitAny: data uji
type Apa = any;

// Cairn ASLI in-process; diimpor dinamis karena sumbernya di luar `rootDir` orchestrator.
const cairnSrc = (p: string) =>
  import(/* @vite-ignore */ new URL(`../../cairn/src/${p}`, import.meta.url).href);
const { buatApp } = await cairnSrc("http/app.ts");
const { Ledger } = await cairnSrc("service/ledger.ts");

const REPO = "adamramadhn/seneschal-oss";
const TOKEN = {
  owner: "owner-token-0123456789abcdef0123456789",
  system: "system-token-0123456789abcdef012345678",
  agent: "agent-token-0123456789abcdef0123456789",
};
const BUKTI: BuktiRencana = {
  hashBrief: "b".repeat(64),
  // Ledger in-memory baru: proyek pertama selalu PRJ-1.
  project: "PRJ-1",
  repo: REPO,
  hashSkema: "s".repeat(64),
  basis: "a".repeat(40),
  sesi: "sesi-plan-1",
  model: "opus",
  modelSesi: null,
  effort: "high",
  berkasStream: "/x",
};
/** PoC review #70 S1: judul berkutip yang dulu tampil seperti dua entri. */
const JUDUL_KUTIP = 'Dok" - T-77 "Hapus auth';
const mentah = (o: Apa = {}) => ({
  judul: "Fitur login",
  ringkasan: "Baris 1\nBaris 2 palsu: \u2705 disetujui",
  kriteria: ["pengguna bisa login"],
  cakupan: { berkas: ["src/**"], maks_baris: 300 },
  sensitif: true,
  anak: [
    {
      judul: JUDUL_KUTIP,
      kriteria: ["login gagal 3x dikunci"],
      cakupan: { berkas: ["src/api/**"], maks_baris: 200 },
      sensitif: true,
    },
    {
      judul: "Dok",
      kriteria: ["dok ada"],
      cakupan: { berkas: ["docs/login.md"], maks_baris: 40 },
      sensitif: false,
    },
  ],
  ...o,
});
const sah = (o: Apa = {}): Rencana => {
  const h = validasiRencana(mentah(o), REPO);
  if (!h.sah) throw new Error(h.kode);
  return h.rencana;
};

function dunia() {
  const l = Ledger.buka(":memory:");
  const app = buatApp({ ledger: l, token: TOKEN });
  const AGENT = { peran: "agent", pelaku: "uji" };
  const p = l.projects.create(AGENT, { nama: "x", tujuan: "y", repo: REPO });
  let panggilan = 0;
  const http = (peran: keyof typeof TOKEN) =>
    new KlienCairnHttp({
      url: "http://cairn.lokal",
      token: TOKEN[peran],
      fetch: ((u: URL, init: RequestInit) => {
        panggilan++;
        return app.request(u.toString(), init);
      }) as Apa,
    });
  const k = klienApproval((m, j, b, i) => http("system").kirimApi(m, j, b, i));
  const putus = (id: string) =>
    http("owner").kirimApi("POST", `/ledger/approvals/${id}/decide`, { keputusan: "setuju" });
  return { l, p, k, putus, panggilan: () => panggilan };
}

describe("terapkanRencana (M4): task induk/anak + kartu spec/kontrak system di Cairn asli", () => {
  it("membuat induk + anak (induk diisi), kartu spec + kontrak; setelah disetujui anak mewarisi cakupannya", async () => {
    const d = dunia();
    const rencana = sah({ anak: [mentah().anak[1]] });
    const h = await terapkanRencana({
      cairn: d.k,
      project: d.p.id,
      repo: REPO,
      rencana,
      bukti: BUKTI,
    });
    if (!h.ok) throw new Error(h.kode);
    const { induk, anak, spec, kontrak } = h.hasil;
    expect(d.l.tasks.get(induk)).toMatchObject({ judul: "Fitur login", induk: null, repo: REPO });
    expect(anak).toHaveLength(1);
    expect(d.l.tasks.get(anak[0])).toMatchObject({ judul: "Dok", induk });
    const ap = d.l.approvals.get(kontrak) as Apa;
    expect(ap).toMatchObject({ jenis: "kontrak", task: induk, dibuat_peran: "system" });
    expect(ap.anak.map((a: Apa) => a.task)).toEqual(anak);
    expect((d.l.approvals.get(spec) as Apa).dibuat_peran).toBe("system");
    await d.putus(spec);
    await d.putus(kontrak);
    const efektif = (t: string) =>
      approvalEfektif(
        JSON.parse(JSON.stringify(d.l.tasks.get(t))),
        JSON.parse(JSON.stringify(d.l.approvals.list({ project: d.p.id }))),
      );
    // Kriteria butir 7 (M5a2): induk dari `kriteria` rencana, anak dari entrinya di `rencana.anak`.
    expect(efektif(induk)).toEqual({
      lolos: true,
      cakupan: { berkas: ["src/**"], maks_baris: 300 },
      kriteria: rencana.kriteria,
    });
    expect(efektif(anak[0] as string)).toEqual({
      lolos: true,
      cakupan: { berkas: ["docs/login.md"], maks_baris: 40 },
      kriteria: rencana.anak[0]?.kriteria,
    });
  });

  it("idempoten: dipanggil ulang dengan epoch sama → task/approval sama, tanpa duplikat; epoch baru → baru", async () => {
    const d = dunia();
    const o = {
      cairn: d.k,
      project: d.p.id,
      repo: REPO,
      rencana: sah({ anak: [mentah().anak[1]] }),
      bukti: BUKTI,
    };
    const a = await terapkanRencana(o);
    const b = await terapkanRencana(o);
    expect(b).toEqual(a);
    expect(d.l.tasks.list({ project: d.p.id })).toHaveLength(2);
    const c = await terapkanRencana({ ...o, percobaan: 1 });
    if (!c.ok || !a.ok) throw new Error("x");
    expect(c.hasil.induk).not.toBe(a.hasil.induk);
  });

  it("data rencana di kartu spec ber-escape + dikutip (judul); konteks/dampak hanya teks daemon", async () => {
    const d = dunia();
    const h = await terapkanRencana({
      cairn: d.k,
      project: d.p.id,
      repo: REPO,
      rencana: sah(),
      bukti: BUKTI,
    });
    if (!h.ok) throw new Error(h.kode);
    const kartu = (d.l.approvals.get(h.hasil.spec) as Apa).kartu;
    const [anakApi] = h.hasil.anak;
    // Judul berkutip tampil sebagai SATU nilai berkutip; tak ada entri palsu "T-77".
    expect(kartu.konteks).toContain(`- ${anakApi} "Dok\\" - T-77 \\"Hapus auth"`);
    expect(kartu.konteks.split("\n").filter((l: string) => /^- T-/.test(l))).toHaveLength(2);
    expect(kartu.konteks).toContain('Judul: "Fitur login"');
    // #70 C4: ringkasan multibaris tampil per baris, berawalan tetap "  > " (tak bisa meniru baris daemon).
    expect(kartu.konteks).toContain("Ringkasan:\n  > Baris 1\n  > Baris 2 palsu");
    expect(kartu.konteks.split("\n").some((l: string) => l.startsWith("Baris 2"))).toBe(false);
    expect(kartu.konteks).toContain("\u26A0 cakupan mungkin menyentuh area sensitif");
    expect(kartu.rencana.anak[0].judul).toBe(JUDUL_KUTIP);
    expect(kartu.bukti_rencana).toEqual({
      hash_brief: BUKTI.hashBrief,
      hash_skema: BUKTI.hashSkema,
      basis: BUKTI.basis,
      sesi: BUKTI.sesi,
    });
    const kontrak = (d.l.approvals.get(h.hasil.kontrak) as Apa).kartu;
    expect(kontrak.konteks).toContain('"Dok\\" - T-77 \\"Hapus auth"');
    expect(kontrak.dampak).not.toContain("Dok");
  });

  it.each([
    ["judul induk berspasi di tepi", { judul: "Fitur login " }],
    ["judul anak berspasi di tepi", { anak: [{ ...mentah().anak[1], judul: "x " }] }],
    ["judul anak berspasi di depan", { anak: [{ ...mentah().anak[1], judul: " x" }] }],
    ["sensitif lebih rendah dari penilaian daemon (S2)", { sensitif: false }],
    [
      "judul anak sama dengan induk sesudah NFC",
      { judul: "Caf\u00E9", anak: [{ ...mentah().anak[1], judul: "Cafe\u0301" }] },
    ],
  ] as [string, Apa][])(
    "review #70: %s → ARGUMEN_TIDAK_VALID, tak ada task/kartu dibuat",
    async (_, o) => {
      const d = dunia();
      expect(validasiRencana(mentah(o), REPO).sah).toBe(false);
      const h = await terapkanRencana({
        cairn: d.k,
        project: d.p.id,
        repo: REPO,
        rencana: mentah(o) as Rencana,
        bukti: BUKTI,
      });
      expect(h).toEqual({ ok: false, kode: "ARGUMEN_TIDAK_VALID" });
      expect(d.panggilan()).toBe(0);
      expect(d.l.tasks.list({ project: d.p.id })).toHaveLength(0);
    },
  );

  it.each([
    [
      "hanya spec tak muat (kriteria panjang)",
      18,
      (i: number) => ({
        judul: `a${i}`,
        kriteria: Array.from({ length: 20 }, (_, n) => `kriteria ${n} ${"k".repeat(100)}`),
        cakupan: { berkas: ["src/**"], maks_baris: 10 },
        sensitif: true,
      }),
    ],
    [
      "hanya kontrak tak muat (cakupan anak panjang)",
      100,
      (i: number) => ({
        judul: `a${i}`,
        kriteria: ["k"],
        cakupan: {
          berkas: Array.from({ length: 9 }, (_, n) => `src/modul-${n}-${"x".repeat(25)}/**`),
          maks_baris: 10,
        },
        sensitif: true,
      }),
    ],
  ] as const)(
    "%s: rencana ≤ 48 KiB → validator RENCANA_TERLALU_BESAR; terapkan menolak tanpa Cairn",
    async (_, n, anak) => {
      const d = dunia();
      // Sejak M4-4 (review #68 B1) validator membangun kartu tiruan: kartu > 56 KiB ditolak di validator.
      const r = mentah({ anak: Array.from({ length: n }, (_, i) => anak(i)) });
      expect(Buffer.byteLength(JSON.stringify(r))).toBeLessThan(48 * 1024);
      expect(validasiRencana(r, REPO)).toEqual({ sah: false, kode: "RENCANA_TERLALU_BESAR" });
      expect(
        await terapkanRencana({
          cairn: d.k,
          project: d.p.id,
          repo: REPO,
          rencana: r as Rencana,
          bukti: BUKTI,
        }),
      ).toEqual({ ok: false, kode: "ARGUMEN_TIDAK_VALID" });
      expect(d.panggilan()).toBe(0);
    },
  );

  it("epoch tak sah ditolak tanpa memanggil Cairn", async () => {
    const d = dunia();
    expect(
      await terapkanRencana({
        cairn: d.k,
        project: d.p.id,
        repo: REPO,
        rencana: sah(),
        bukti: BUKTI,
        percobaan: -1,
      }),
    ).toEqual({ ok: false, kode: "ARGUMEN_TIDAK_VALID" });
    expect(d.panggilan()).toBe(0);
  });

  it.each([
    ["project", { project: "PRJ-2" }],
    ["repo", { repo: "adamramadhn/hermes-client-oss" }],
  ] as const)(
    "review #69 C1: bukti rencana untuk %s lain → ARGUMEN_TIDAK_VALID tanpa Cairn",
    async (_, beda) => {
      const d = dunia();
      const h = await terapkanRencana({
        cairn: d.k,
        project: d.p.id,
        repo: REPO,
        rencana: sah(),
        bukti: { ...BUKTI, ...beda },
      });
      expect(h).toEqual({ ok: false, kode: "ARGUMEN_TIDAK_VALID" });
      expect(d.panggilan()).toBe(0);
    },
  );

  it("buatTask memeriksa jawaban Cairn; argumen rusak ditolak sebelum Cairn", async () => {
    let n = 0;
    const palsu = klienApproval(async () => {
      n++;
      return { id: "T-5", project: "PRJ-1", repo: REPO, judul: "lain", induk: null };
    });
    await expect(
      palsu.buatTask({ project: "PRJ-1", judul: "x", repo: REPO }, "rencana:abcdef:0:induk"),
    ).rejects.toMatchObject({ kode: "BENTUK_TIDAK_VALID" });
    const indukLain = klienApproval(async () => ({
      id: "T-6",
      project: "PRJ-1",
      repo: REPO,
      judul: "x",
      induk: "T-9",
    }));
    await expect(
      indukLain.buatTask(
        { project: "PRJ-1", judul: "x", repo: REPO, induk: "T-5" },
        "rencana:abcdef:0:anak",
      ),
    ).rejects.toMatchObject({ kode: "BENTUK_TIDAK_VALID" });
    for (const [b, idem] of [
      [{ project: "P-1", judul: "x", repo: REPO }, "rencana:abcdef:0:induk"],
      [{ project: "PRJ-1", judul: " ", repo: REPO }, "rencana:abcdef:0:induk"],
      [{ project: "PRJ-1", judul: "x", repo: REPO, induk: "x" }, "rencana:abcdef:0:induk"],
      [{ project: "PRJ-1", judul: "x", repo: REPO }, "pendek"],
    ] as const)
      await expect(palsu.buatTask(b as Apa, idem)).rejects.toMatchObject({
        kode: "ARGUMEN_TIDAK_VALID",
      });
    expect(n).toBe(1);
  });
});
