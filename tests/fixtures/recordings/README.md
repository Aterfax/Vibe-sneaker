# Tacview recording fixtures

Full-length server recordings kept (via Git LFS) for import
performance/memory profiling and relay sizing. They are not used by the
automated test suite, and CI does not download them: a plain checkout
only fetches the small LFS pointer files. Fetch the real file with
`git lfs pull` (requires [Git LFS](https://git-lfs.com/)).

These are third-party recordings, kept for development and testing;
they are not covered by this repository's MIT licence.

## Georgia At War, 2026-12-07 evening

`Tacview-20261207-052250-DCS-Host-Georgia_At_War_v3.0.24_evening.txt.acmi.br`

- Source: Hoggit server recordings, <https://atwar.online/acmi.php>
  (Georgia At War and Training Server, roughly one recording per
  4-hour mission cycle; listings rotate, so this exact file may no
  longer be downloadable there). Downloaded 2026-12-07.
- Recording: `Title=Georgia At War v3.0.24_evening`,
  `RecordingTime=2026-12-07T10:22:50.362Z`,
  `ReferenceTime=2026-12-07T19:00:00Z`, `Author=Hoggy`,
  `DataRecorder=DCS2ACMI 1.9.4.200`, `DataSource=DCS 2.9.32.30490`.
- Shape: 4h00 duration, 9,416 distinct objects, peak 1,107 concurrent
  entities (710 ground, 362 misc, 20 air), 13,968 playback frames,
  max 107 tracks/frame after import filtering, longest line 337
  chars, peak merged snapshot ≈165 KiB.

The original download was a `.zip.acmi` (deflate). It is stored here
recompressed with Brotli quality 11 (`lgwin=24`), the smallest of the
formats tried (deflate -9: 62,347,013 bytes; xz -9e: 41,865,132;
Brotli q11: 40,363,164 — about 35% smaller than the original). The
decompressed ACMI text is byte-identical to the original zip entry
(verified by SHA-256 below). Linesman imports `.txt.acmi` and
`.zip.acmi`, not `.br`, so decompress first:

```sh
git lfs pull
brotli -dk Tacview-20261207-052250-DCS-Host-Georgia_At_War_v3.0.24_evening.txt.acmi.br
# or: python3 -m brotli -d Tacview-...txt.acmi.br
# then import the resulting .txt.acmi in the app
```

| Form | Bytes | SHA-256 |
| --- | ---: | --- |
| Original `.zip.acmi` download | 62,359,343 | `1ce8e17e23fbc125c88b2dbd918ddea9f7db46eb8f5ad5480c00cf621052708d` |
| Decompressed `.txt.acmi` | 164,896,944 | `5cebe3fd5cb53398eecf8194d60005ba1acdf23792825dbd6c4010fec51ac2fc` |
| Stored `.txt.acmi.br` (Brotli q11) | 40,363,164 | `50127041b0475681192ec235596362462c1f0e842913cfb31c9f6e61576a8276` |
