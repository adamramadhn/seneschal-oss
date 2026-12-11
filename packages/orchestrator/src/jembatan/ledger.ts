import type { KirimCairn } from "../kartu/cairn.js";
import { GalatJembatan } from "./galat.js";
import type { KlienLedger } from "./tool.js";

const RE_TASK = /^T-[1-9][0-9]*$/;
const RE_PROJECT = /^PRJ-[1-9][0-9]*$/;
const RE_KUNCI = /^[0-9a-f]{64}$/;

/** Argumen yang sudah dicakup kapabilitas tetap divalidasi lagi sebelum menjadi jalur URL (gagal-tertutup). */
const sah = (re: RegExp, x: string) => {
  if (!re.test(x)) throw new GalatJembatan("INPUT_TIDAK_VALID");
  return x;
};

/**
 * `KlienLedger` jembatan MCP (M5b-5 PR-2) di atas REST Cairn dengan token **agent** (kontrak v2 §3.7: tool MCP
 * memakai token agent, tanpa decide). Hanya empat panggilan yang dipakai tool jembatan; cakupan (task/project
 * kapabilitas) sudah ditegakkan `panggilTool`. Token hanya di header klien (`KlienCairnHttp`), tak pernah di log.
 */
export function klienLedgerCairn(kirim: KirimCairn): KlienLedger {
  return {
    ambilTask: (task) => kirim("GET", `/ledger/tasks/${sah(RE_TASK, task)}`),
    daftarApproval: (project) =>
      kirim("GET", `/ledger/approvals?project=${sah(RE_PROJECT, project)}`),
    ambilDigest: (project) => kirim("GET", `/ledger/projects/${sah(RE_PROJECT, project)}/digest`),
    buatPending: (body, kunci) => {
      sah(RE_PROJECT, body.project);
      sah(RE_TASK, body.task_asal);
      return kirim("POST", "/ledger/pending", body, sah(RE_KUNCI, kunci));
    },
  };
}
