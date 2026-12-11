# Seneschal

Monorepo sistem orkestrasi Seneschal (pengganti bertahap Hermes). Kontrak, batas tanggung jawab,
keputusan, dan fase: [`docs/kontrak-v2.md`](docs/kontrak-v2.md).

| Paket | Isi | Fase |
|---|---|---|
| [`packages/cairn`](packages/cairn) (`@seneschal/cairn`) | **Cairn**, ledger proyek: SQLite + REST + MCP | 1 (selesai) |
| [`packages/orchestrator`](packages/orchestrator) (`@seneschal/orchestrator`) | Orkestrator + CLI `seneschal` (M1a: runner sesi) | 3 (berjalan) |
| `packages/runner` | Runner VPS / runner lokal milik pemilik | 5 |

Keputusan desain: [`docs/keputusan-desain.md`](docs/keputusan-desain.md). Desain Fase 3: [`docs/fase-3-orkestrator.md`](docs/fase-3-orkestrator.md).
Skema kartu approval (dibaca layar `/ledger` hermes-client): [`docs/kartu-approval.md`](docs/kartu-approval.md).

## Pengembangan

Butuh Node ≥ 22 dan pnpm.

```sh
pnpm install
pnpm test        # semua uji (vitest)
pnpm typecheck
pnpm lint        # Biome
pnpm build
```

Paket baru cukup ditambahkan sebagai folder di `packages/`; workspace mengambilnya otomatis.

## Catatan nomor PR dan issue

Nomor PR/issue yang muncul di komentar kode dan dokumen (mis. `#101`, `review #118`) merujuk riwayat
repo privat lama. Penomoran di repo publik dimulai ulang dari awal, jadi nomor itu tidak cocok dengan
PR/issue repo ini.
