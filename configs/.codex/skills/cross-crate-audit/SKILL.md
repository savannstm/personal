---
name: cross-crate-audit
description: Perform a read-only differential audit across multiple Rust crate repositories that share a maintenance template. Identifies actionable drift in boilerplate, lints, crate and binding documentation, binding tooling, fuzzing setup, and CI contracts while filtering out legitimate domain, size, and topology differences. Use when auditing consistency across multiple crates.io packages.
---

# Cross-Crate Differential Analysis

Perform a read-only structural, documentation, and configuration audit across multiple Rust crates that share a common template. Establish the consensus baseline (or use a user-specified reference crate) and surface only **actionable template drift**.

## Inputs

- **Target crates:** Paths to each crate repository, or a parent directory containing them.
- **Reference crate (optional):** If the user designates one crate as the gold standard, diff all other crates against it. Otherwise, derive the baseline from the majority pattern across applicable crates.

## The Standardization Gate

Before reporting ANY finding, apply this test:

> _"Could every applicable crate adopt the exact same pattern here without breaking its domain requirements, size/complexity needs, or repository architecture?"_

If the answer is **no**, silently drop it. Do not include it in the matrix, drift report, or a "non-violations" section.

## Explicit Exclusions (Never Report as Drift)

- **Per-crate metadata values:** `name`, `version`, `description`, `edition`, `rust-version`, `license`, `repository`, `homepage`, `documentation`, `keywords`, `categories`, and crate dependencies.
- **Feature graphs and dependency wiring:** Exact `default` features, `std`/`alloc` forwarding lists (e.g., `serde?/std`, `parallel`, domain-specific flags), or whether a crate exposes optional features.
- **Tuned quantitative parameters:** Fuzzing durations/minutes, CI timeouts, job schedules/frequencies, runner sizes, or benchmark parameters. Small crates legitimately need shorter fuzz runs than complex ones.
- **Repository topology:** Single-crate repo vs. monorepo containing a library plus a CLI or auxiliary crate. Normalize comparisons so the core library crate is audited consistently regardless of whether it lives at the repo root or in a workspace member.
- **Project-specific local configs:** Files existing solely for crate-specific build needs (e.g., `.cargo/config.toml` with crate-specific rustflags/linker args, `build.rs`, domain fixtures).
- **Presence/absence of optional bindings:** Whether a crate ships `capi/`, `wasm/`, or `python/` is a scope choice, not drift. Compare a binding's docs, tooling, and CI coverage only across crates that actually have that binding.
- **Build/runtime artifacts & domain logic:** `target/`, `node_modules/`, `.git/`, `fuzz/corpus/`, `fuzz/artifacts/`, `Cargo.lock`, generated binding outputs, and `src/` implementation logic.

## Constraints

- **Read-only:** Never modify, create, or delete files.
- **Fact-grounded:** Inspect actual files on disk. Cite exact file paths, keys, or workflow job names. Never guess.
- **Signal over summary:** Keep the baseline compact. Only report concrete, standardizable deviations.

## Audit Axes

### 1. Shared Boilerplate & Root Hygiene

- Consistent presence and naming of template-level files (`LICENSE*`, `CHANGELOG.md`, `.gitignore`, `.editorconfig`, `rustfmt.toml`, `clippy.toml`, `rust-toolchain.toml`).
- `.gitignore` hygiene (consistent ignoring of build, binding, and fuzz artifacts).

### 2. `Cargo.toml` & Crate-Root Lint Conventions

- Presence/omission of standard packaging/docs keys (`readme`, `include`/`exclude`, `[package.metadata.docs.rs]`).
- Lint configuration style: `[lints]` / `[workspace.lints]` vs. crate-root attributes in `src/lib.rs` (`#![warn(missing_docs)]`, `#![forbid(unsafe_code)]`, clippy lint groups), and consistency of lint strictness.

### 3. Crate & Binding Documentation (Direct Comparison)

Read and directly compare the actual documentation content across crates and their bindings-not just file presence.

- **Crate `README.md`:**
    - Badge set and ordering (which badge types appear, not crate-specific URLs).
    - Top-level section headings, ordering, and depth consistency (installation, usage example, bindings overview, license).
- **Binding Documentation (`capi/README.md`, `wasm/README.md`, `python/README.md`, etc.):**
    - Bindings do not have `docs.rs` pages, so their documentation must be self-sufficient. Directly compare binding docs across peer crates on:
        1. **Common usage example:** Must include a clear, realistic end-to-end usage example for the primary workflow. Flag missing, skeletal, or inconsistent examples.
        2. **API surface coverage:** Must document the exposed API surface (functions, types, classes, error/return conventions) rather than leaving callers to inspect generated headers or source files.
        3. **Audience-calibrated signal-to-noise (critical):**
            - **Flag unnecessary host-language hand-holding as bloat/drift.** For example, C binding READMEs should _not_ spell out trivial idioms like _"free the return value of `foo()` using `foo_free()`"_-per-function header docs already cover ownership, and C programmers know `_free` pairing conventions.
            - **Require non-obvious, mandatory runtime/setup steps.** Do not flag required ecosystem-specific setup as bloat; flag its _absence_ as drift. For example, WASM binding docs _must_ explain how to initialize the module (e.g., `await init()`, bundler vs. Node/web setup), because initialization is strictly required to run and most JS/TS developers do not use WASM daily.
            - Apply this same heuristic across all bindings: omit obvious host-language idioms; require non-obvious FFI, build, linking, or runtime initialization prerequisites.

### 4. Bindings Tooling & Parity (Compare Only Within Peer Groups)

- **`capi/`:** Build/header tooling (`CMakeLists.txt`, `cbindgen.toml`, `crate-type`, test harness).
- **`wasm/`:** Tooling (`wasm-pack`/bundler setup, `package.json`, `crate-type`, test harness).
- **`python/`:** Tooling (`maturin`/`pyproject.toml`, `crate-type`, `.pyi` type stubs, test harness).

### 5. Fuzzing Setup (Compare Only Among Crates With `fuzz/`)

- Harness framework (`cargo-fuzz` vs. other), `fuzz/Cargo.toml` structure, target naming conventions, seed/dictionary layout, and `.gitignore` coverage for working corpora and crash artifacts. _(Ignore fuzzing run duration/minutes.)_

### 6. CI / Workflows (`.github/workflows/`)

- Workflow file naming, trigger conventions (`push`, `pull_request`, tags/releases), action versions/pinning, toolchain setup, and caching actions.
- Standard check parity: `rustfmt`, `clippy` (exact flags such as `-D warnings`, `--all-targets`, `--all-features`), unit/doc tests, and MSRV check job presence.
- **Conditional CI contracts:**
    - Supports `no_std` (or optional `std`) → CI verifies `--no-default-features`.
    - Has `capi/`, `wasm/`, or `python/` → CI builds and tests every binding present.
    - Has `fuzz/` → CI builds or smoke-tests the fuzz targets.

## Execution Workflow

1. **Inventory:** Inspect all target crates across the 6 axes. If auditing more than ~6 crates, build a compact per-crate internal inventory before diffing so no details are dropped.
2. **Baseline:** Establish the majority convention (or load the designated reference crate).
3. **Filter & Diff:** Run every candidate difference through the Standardization Gate and Explicit Exclusions, then classify remaining items as outliers, fragmented conventions, or broken conditional contracts.

## Output Format

### 1. Consensus Baseline (Compact)

A short bullet list defining the shared template conventions observed across the majority of crates (or the reference crate).

### 2. Comparison Matrix

A Markdown table with **audit items as rows** and **crates as columns**.

- Include only rows that pass the Standardization Gate AND have at least one differing crate.
- Use `✓` (matches baseline), `✗` or the exact differing value (deviates), and `N/A` (conditional check does not apply).

### 3. Fragmented Conventions (No Consensus)

Standardizable areas where crates split across 3+ competing patterns with no clear majority (e.g., inconsistent CI action versions, competing `clippy` flags, diverging README structures or binding doc styles), listing each variant and its crates.

### 4. Per-Crate Drift Report

One subsection per crate listing only actionable deviations:

- **`<file_path>`** - `<exact deviation vs. baseline>`

### 5. Recommended Standardization Priority

A short ranked list of the highest-leverage fixes first (e.g., missing binding API/usage docs or WASM init instructions, broken conditional CI contracts, missing lint/formatting checks, stale workflow actions).
