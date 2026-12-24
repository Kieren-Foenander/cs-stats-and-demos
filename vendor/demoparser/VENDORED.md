# Vendored demoparser core

`src/parser` and `src/csgoproto` originate from
[`LaihoE/demoparser` commit `57f24c76776ac176e893833f3a5b4aad718a8196`](https://github.com/LaihoE/demoparser/tree/57f24c76776ac176e893833f3a5b4aad718a8196).
The upstream code is MIT licensed; see `LICENSE`. The upstream-only
`src/parser/test_demo.dem` fixture is not distributed with omarCS.

`OMARCS.patch.gz` contains the complete, machine-applicable difference between
that upstream revision and the two runtime crates distributed here. It includes
every behavioral, generated, formatting, manifest, test-pruning, and
build-script change; the prose summary below is not a substitute for the
compressed patch.

## Changes from upstream

- Build scripts use the checked-in protobuf and item-map outputs. They do not
  clone or execute remote source during an omarCS build.
- The generated protobuf bindings are updated and checked in. Related parser
  tables, fixtures, and formatting changes needed by those bindings are in the
  patch.
- Two later upstream fixes are backported for demos recorded after the CS2
  2026-11-11 update (build 14197): the `fixed8` field encoder
  ([`4ba136a`](https://github.com/LaihoE/demoparser/commit/4ba136aa27aa7cf40f0d34b3b36512aa70cfb442))
  and 64-bit `ResourceId_t` decoding
  ([`4f4b07d`](https://github.com/LaihoE/demoparser/commit/4f4b07d23e640129603073d725327bd8687f33e9)).
  Without them these demos fail with `EntityNotFound`.
- A compact, column-oriented Match Facts tick accumulator is populated during
  the parser's full-packet second pass. This avoids constructing the generic
  dataframe for omarCS while retaining the upstream parsing design.
- Player-referencing game events include the compact team number from parser
  metadata, which Match Facts use for round-side and enemy/friendly attribution.
- `fire_bullets` events include the shot, attack and render ticks, so omarCS can
  place a target where the server rewound it to for each bullet.
- The second pass also keeps a log of the networked changes a replay needs, such
  as grenades, fires, the bomb, guns and their finishes. See
  `src/parser/src/second_pass/replay.rs`.
- That log also has every sound the server had players hear, from
  `GE_SosStartSoundEvent`: which one, when, whose and where.
- Crate-local profile and build dependencies are removed where the containing
  omarCS workspace supplies or no longer needs them.
- Upstream protobuf generators, their Python wrapper and input checkout,
  parser benchmarks, and upstream-only end-to-end fixtures are omitted. They
  are not part of an omarCS build or its tests; the generated runtime sources
  remain checked in.

## Reproduce and verify

The GitHub source archive and the patch used for this release have these
SHA-256 digests:

```text
a3185b123408deb44304b2c7d2927e4b38ba6aac70b49727d7a75ec6dac769ef  demoparser-upstream.tar.gz
162cba4eb6224789444d25e4f458ecd520ec285cfae4e1d55f5877f73afa37de  OMARCS.patch.gz
```

A reviewer can download the source archive for the pinned commit, verify the
first digest, extract it, and run this from the extracted upstream root:

```sh
gzip -dc /path/to/omarCS/vendor/demoparser/OMARCS.patch.gz | git apply
diff -ru --exclude=test_demo.dem src/parser /path/to/omarCS/vendor/demoparser/src/parser
diff -ru src/csgoproto /path/to/omarCS/vendor/demoparser/src/csgoproto
```

Both `diff` commands produce no output.
