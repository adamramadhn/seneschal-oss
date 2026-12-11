#!/usr/bin/env node
import { backupLedger } from "../db/backup.js";

const tujuan = process.argv[2];
if (!tujuan) {
  console.error("pemakaian: cairn-backup <tujuan>   (sumber: CAIRN_DB, default ./cairn.db)");
  process.exit(2);
}
try {
  const h = await backupLedger(process.env.CAIRN_DB ?? "./cairn.db", tujuan);
  console.log(`cairn: backup ${h.tujuan} selesai; integrity_check ok; versi skema ${h.versiSkema}`);
} catch (e) {
  console.error(`cairn-backup: ${(e as Error).message}`);
  process.exit(1);
}
