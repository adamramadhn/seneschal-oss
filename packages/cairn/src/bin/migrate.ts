#!/usr/bin/env node
import Database from "better-sqlite3";
import { migrate, versiSkema } from "../db/migrate.js";

const dbPath = process.env.CAIRN_DB ?? "./cairn.db";
const db = new Database(dbPath);
const diterapkan = migrate(db);
console.log(
  diterapkan.length
    ? `cairn: migrasi diterapkan ${diterapkan.join(", ")}; versi skema ${versiSkema(db)}`
    : `cairn: skema sudah terbaru (versi ${versiSkema(db)})`,
);
db.close();
