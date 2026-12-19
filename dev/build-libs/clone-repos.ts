// Shallow-clones every git library from libraries.ts at its pinned tag into C:/Repos-<toolchain>,
// and moves existing clones to the new tag when the pin changed.
// Usage: node clone-repos.ts [--toolchain=clang|msvc]
import $ from "dax";
import { existsSync } from "node:fs";

import { LIBRARIES } from "./libraries.ts";
import { RUBY_DEPENDENCIES } from "./ruby.ts";
import { TOOLCHAINS } from "./toolchain.ts";
import type { Toolchain } from "./types.ts";

const BRANCH_TAGS = new Set(["main", "master", "devel"]),
    arg = process.argv.find((item) => item.startsWith("--toolchain="))?.slice("--toolchain=".length) ?? "clang";

if (!TOOLCHAINS.includes(arg as Toolchain)) {
    throw new Error(`Unknown toolchain "${arg}", expected one of: ${TOOLCHAINS.join(", ")}`);
}

const root = `C:/Repos-${arg}`;

const skipped = new Set(RUBY_DEPENDENCIES.map((library) => library.name));

for (const { name, source, toolchains } of LIBRARIES) {
    if (toolchains && !toolchains.includes(arg as Toolchain)) {
        continue;
    }
    let git: string, tag: string;
    if ("git" in source) {
        if (source.git.endsWith("/llvm-project") || skipped.has(name)) {
            continue;
        }
        ({ git, tag } = source);
    } else if (name.startsWith("ruby-")) {
        // Ruby is pinned as a tarball; upstream tags it like 1.8.7-p374 -> v1_8_7_374 (4.x: v4.0.10).
        // 1.9.2-p330 was never tagged, so the closest tag is used.
        git = "https://github.com/ruby/ruby";
        tag =
            source.version === "1.9.2-p330"
                ? "v1_9_2_320"
                : source.version.startsWith("4.")
                  ? `v${source.version}`
                  : `v${source.version.replaceAll(/[.-]p?/g, "_")}`;
    } else {
        continue;
    }
    const path = `${root}/${name}`;

    if (!existsSync(path)) {
        console.log(`clone ${name} @ ${tag}`);
        try {
            await $`git clone --branch ${tag} --depth 1 ${git} ${path}`;
        } catch {
            console.warn(`skipped ${name}: tag ${tag} not found in ${git}`);
        }
        continue;
    }

    const isBranch = BRANCH_TAGS.has(tag);
    if (!isBranch) {
        const current = (await $`git describe --tags --exact-match`.cwd(path).noThrow().stdout("piped")).stdout.trim();
        if (current === tag) {
            continue;
        }
    }
    console.log(`update ${name} @ ${tag}`);
    // Patches from a previous build are still in the tree and would block the checkout.
    await $`git reset --hard`.cwd(path);
    if (isBranch) {
        await $`git fetch --depth=1 origin ${tag}`.cwd(path);
        await $`git checkout --force -B ${tag} FETCH_HEAD`.cwd(path);
    } else {
        await $`git fetch --depth=1 origin tag ${tag}`.cwd(path);
        await $`git checkout --force ${tag}`.cwd(path);
    }
}
