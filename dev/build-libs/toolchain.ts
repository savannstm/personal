import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter } from "node:path";

import { FFMPEG_VARIANTS } from "./ffmpeg.ts";
import { latestVersionDir } from "./msvc.ts";
import { buildDir, buildRoot, CLANG64, settings, TOOLCHAINS_DIR } from "./settings.ts";
import { bash } from "./shell.ts";
import type { BuildConfig, Conf, Library, Shared, Toolchain, ToolchainProfile, Tools } from "./types.ts";

const INJECT_TARGETS = `${TOOLCHAINS_DIR}/inject-targets.cmake`,
    LLVM_ROOT = "C:/LLVM",
    SEP = delimiter;

export const CLANG_WIN_TARGET = "x86_64-w64-windows-gnu";

// The llvm-runtimes install under a prefix (per-target runtime dirs): libc++ (libc++abi merged in), libunwind, libomp, and
// compiler-rt with its headers in the resource directory. Null while it isn't installed there.
export function installedRuntimes(root: string) {
    if (!existsSync(`${root}/lib/${CLANG_WIN_TARGET}/libc++.a`)) {
        return null;
    }
    return {
        cxxIncludes: [`${root}/include/${CLANG_WIN_TARGET}/c++/v1`, `${root}/include/c++/v1`],
        // Not ${root}/lib: a debug link would take the release prefix's libraries (libjpeg 6) over CLANG64's.
        libDirs: [`${root}/lib/${CLANG_WIN_TARGET}`],
        resourceDir: `${root}/lib/clang/${latestVersionDir(`${root}/lib/clang`)}`,
    };
}

const C_STD = "17",
    CXX_STD = "23",
    MSVC_TARGET = "x86_64-pc-windows-msvc";

export const TOOLCHAINS: readonly Toolchain[] = ["clang", "msvc"];

export function rustPlatform(toolchain: Toolchain): string {
    return toolchain === "msvc" ? "win-msvc" : "win-clang";
}

let current: Conf | null = null;

export const DEFAULT_PROFILE: ToolchainProfile = { asan: false, debugOpt: true, rtti: false };

export const CONSUMER_PROFILE: ToolchainProfile = {
    asan: false,
    consumer: true,
    debugOpt: false,
    linkLibsProfile: true,
    // The consumer's own clang brings its runtimes; the prefix only holds the libraries.
    ownRuntimes: false,
    rtti: true,
};

export function profileOf(library: Library): ToolchainProfile {
    return { ...DEFAULT_PROFILE, ...library.profile };
}

export function configureToolchain(profile: ToolchainProfile = DEFAULT_PROFILE): Conf {
    current = genToolchains(profile);
    return current;
}

export function toolchainState(): Conf {
    if (!current) {
        throw new Error("Toolchain not configured yet: call configureToolchain() first.");
    }
    return current;
}

export async function computeFlags(isDebug: boolean) {
    const flags = toolchainState(),
        ldFlags = isDebug ? flags.ldDebug : flags.ldRelease,
        opt = isDebug ? flags.debug : flags.release,
        root = buildRoot(isDebug);

    const pkgconfPaths = `${root}/lib/pkgconfig${SEP}${root}/share/pkgconfig`;

    let libcxx = "";
    if (flags.toolchain !== "msvc" && !flags.ownLibcxx) {
        const runtimes = flags.ownClang || flags.ownRuntimes ? installedRuntimes(buildRoot(false)) : null;
        libcxx = runtimes
            ? `-nostdinc++ ${runtimes.cxxIncludes.map((dir) => `-isystem ${dir}`).join(" ")}`
            : `-isystem ${CLANG64}/include/c++/v1`;
    }

    const cFlags = `-std=gnu17 ${opt}`,
        cxxFlags = `-std=gnu++${flags.cxxStd} ${libcxx} ${opt}`,
        includeFlags = (
            await bash`shopt -s nullglob; PKG_CONFIG_PATH="${pkgconfPaths}" pkg-config --cflags $(basename -s .pc ${`${root}/lib/pkgconfig/*.pc`}) 2>/dev/null`
                .noThrow()
                .text()
        )
            .trim()
            .replaceAll("-I", "-isystem ");

    // pkg-config drops the prefix's own include directory, and the MSYS2 packages' one (-isystem CLANG64/include, from the .pc files of
    // libraries not in the prefix) would then be searched first: the prefix's static headers must win (libzip's ZIP_STATIC, libjpeg's API).
    const prefixInclude = flags.toolchain === "msvc" ? "" : `-isystem ${root}/include `;

    return { cFlags, cxxFlags, includeFlags: prefixInclude + includeFlags, ldFlags, root };
}

function dualRoot(sub: string, isDebug: boolean) {
    const debug = `${buildRoot(true)}/${sub}`,
        release = `${buildRoot(false)}/${sub}`;
    return isDebug ? { active: debug, inactive: release } : { active: release, inactive: debug };
}

function replaceEntry(existing: string | undefined, active: string, inactive: string): string {
    const rest = (existing ?? "").split(SEP).filter((entry) => entry && entry !== active && entry !== inactive);
    return [...rest, active].join(SEP);
}

function prepend(entries: string[], existing: string | undefined): string {
    return [...entries, ...(existing ?? "").split(SEP)].filter(Boolean).join(SEP);
}

const BASE_ENV_LISTS = [
    "PATH",
    "INCLUDE",
    "LIB",
    "PKG_CONFIG_PATH",
    "C_INCLUDE_PATH",
    "CPATH",
    "LIBRARY_PATH",
] as const;

let baseEnv: Record<string, string | undefined> | undefined;

export async function updateEnv(isDebug: boolean) {
    const { cFlags, cxxFlags, includeFlags, ldFlags, root } = await computeFlags(isDebug),
        { ownClang, ownRuntimes, toolchain, tools } = toolchainState(),
        base = (baseEnv ??= Object.fromEntries(BASE_ENV_LISTS.map((name) => [name, process.env[name]]))),
        path = dualRoot("bin", isDebug);

    if (toolchain === "msvc") {
        const include = dualRoot("include", isDebug),
            lib = dualRoot("lib", isDebug);

        process.env.INCLUDE = replaceEntry(base.INCLUDE, include.active, include.inactive);
        process.env.LIB = replaceEntry(base.LIB, lib.active, lib.inactive);
    }

    const ownBin = ownClang ? `${buildRoot(false)}/bin${SEP}` : "";
    // llvm-runtimes installs the ASan DLL in the resource dir: without it, no debug program a configure script runs starts.
    const runtimeBin = ownRuntimes
        ? `${SEP}${installedRuntimes(buildRoot(false))!.resourceDir}/lib/${CLANG_WIN_TARGET}`
        : "";
    process.env.PATH = ownBin + replaceEntry(base.PATH, path.active, path.inactive) + runtimeBin;

    Object.assign(process.env, {
        ADDR2LINE: tools.addr2line,
        AR: tools.ar,
        AS: tools.asm,
        C_INCLUDE_PATH: prepend([`${root}/include`], base.C_INCLUDE_PATH),
        CC: tools.cc,
        CFLAGS: `${cFlags} ${includeFlags}`,
        CPATH: prepend([`${root}/include`], base.CPATH),
        CXX: tools.cxx,
        CXXFLAGS: `${cxxFlags} ${includeFlags}`,
        LD: tools.cc,
        LDFLAGS: `${ldFlags} -L${root}/lib ${includeFlags}`,
        LIBRARY_PATH: prepend([`${root}/lib`], base.LIBRARY_PATH),
        OBJCOPY: tools.objcopy,
        OBJDUMP: tools.objdump,
        PKG_CONFIG_PATH: prepend([`${root}/lib/pkgconfig`, `${root}/share/pkgconfig`], base.PKG_CONFIG_PATH),
        RANLIB: tools.ranlib,
        RC: tools.rc,
        STRIP: tools.strip,
        WINDRES: tools.rc,
    });
}

function createTargets(libs: Record<string, string>) {
    const content = Object.entries(libs)
        .map(
            ([name, lib]) => `if(NOT TARGET ${name})
    add_library(${name} STATIC IMPORTED GLOBAL)
    set_target_properties(${name} PROPERTIES
        IMPORTED_LOCATION "${buildRoot(false)}/lib/${lib}"
        INTERFACE_INCLUDE_DIRECTORIES "${buildRoot(false)}/include"
    )
endif()`,
        )
        .join("\n\n");

    writeFileSync(INJECT_TARGETS, content);
}

function genToolchains(profile: ToolchainProfile): Conf {
    const { toolchain } = settings,
        // The PGO library chain always uses CLANG64's clang: the profile is trained with it.
        ownClang =
            profile.ownClang !== false && settings.libsPgo === null && existsSync(`${buildRoot(false)}/bin/clang.exe`),
        // Every build uses the llvm-runtimes install once it is in the prefix (CI downloads it first), not CLANG64's runtimes.
        ownRuntimes =
            toolchain !== "msvc" && profile.ownRuntimes !== false && installedRuntimes(buildRoot(false)) !== null,
        shared = buildShared(toolchain, profile, ownClang, ownRuntimes),
        debug = buildDebug(shared, profile),
        release = buildRelease(shared, profile),
        tools = getTools(toolchain),
        fileTools = profile.consumer ? getTools(toolchain, LLVM_ROOT) : tools;

    mkdirSync(TOOLCHAINS_DIR, { recursive: true });

    if (toolchain === "msvc") {
        createTargets({
            "BZip2::BZip2": "bz2.lib",
            "liblzma::liblzma": "lzma.lib",
            "Deflate::Deflate": "deflatestatic.lib",
            "ZSTD::ZSTD": "zstd_static.lib",
        });
    } else {
        createTargets({
            "BZip2::BZip2": "libbz2.a",
            "liblzma::liblzma": "liblzma.a",
            "Deflate::Deflate": "libdeflate.a",
            "ZSTD::ZSTD": "libzstd.a",
        });
    }

    // CMake and Meson give C++ the C flags, whose resource-dir headers (buildShared) would be searched before libc++'s wrappers.
    const cxxLead =
        ownRuntimes && !ownClang
            ? `-nostdinc++ ${installedRuntimes(buildRoot(false))!
                  .cxxIncludes.map((dir) => `-isystem ${dir}`)
                  .join(" ")}`
            : "";

    for (const isDebug of [true, false] as const) {
        const config = isDebug ? debug : release,
            name = buildDir(isDebug);
        writeFileSync(`${TOOLCHAINS_DIR}/native-${name}.ini`, toIni(isDebug, config, fileTools, cxxLead));
        writeFileSync(`${TOOLCHAINS_DIR}/${name}.cmake`, toCmakeToolchain(isDebug, config, fileTools, cxxLead));
        writeFileSync(`${TOOLCHAINS_DIR}/ffmpeg-root-${name}.cmake`, toFfmpegRoot(isDebug));
    }

    if (settings.genToolchains) {
        // Same prefix and ffmpeg-root as release: only the optimization flags differ, so no ffmpeg-root file of its own.
        const sizeRelease = buildRelease(shared, profile, true);
        writeFileSync(`${TOOLCHAINS_DIR}/native-release-size.ini`, toIni(false, sizeRelease, fileTools, cxxLead));
        writeFileSync(`${TOOLCHAINS_DIR}/release-size.cmake`, toCmakeToolchain(false, sizeRelease, fileTools, cxxLead));
    }

    return {
        cxxStd: debug.cxxStd,
        debug: debug.cflags,
        ldDebug: debug.ldflags,
        ldRelease: release.ldflags,
        ownClang,
        ownLibcxx: profile.ownLibcxx === true,
        ownRuntimes,
        release: release.cflags,
        toolchain,
        tools,
    };
}

const RELEASE_NON_LTO_CFLAGS = [
    "-O3",
    "-fmerge-all-constants",
    "-ffunction-sections",
    "-fdata-sections",
    "-fno-math-errno",
    "-fno-trapping-math",
    "-Qn",
    "-Brepro",
];
// Size release: -Oz in place of -O3.
const RELEASE_SIZE_CFLAGS = RELEASE_NON_LTO_CFLAGS.map((flag) => (flag === "-O3" ? "-Oz" : flag));
// Raised -O3 budgets: inlining 250 -> 400, full unrolling 300 -> 450. An explicit inline threshold also lifts the one for
// cold functions, so that stays at LLVM's 45.
const LLVM_THRESHOLDS = ["-inline-threshold=400", "-inlinecold-threshold=45", "-unroll-threshold-aggressive=450"];
// Compile flags also reach link commands, where they are unused: CMake's and meson's flag probes fail on that warning.
const THRESHOLD_CFLAGS = [
    "--start-no-unused-arguments",
    ...LLVM_THRESHOLDS.map((option) => `-mllvm=${option}`),
    "--end-no-unused-arguments",
];
// Full LTO optimizes at the link, which takes the options from the linker.
export const THRESHOLD_LTO_LDFLAGS = LLVM_THRESHOLDS.map((option) => `-Wl,-mllvm,${option}`);
const THRESHOLD_MSVC_LTO_LDFLAGS = LLVM_THRESHOLDS.map((option) => `-Wl,-mllvm:${option}`);
const RELEASE_NON_LTO_MSVC_LINKER_FLAGS = [
    "-Wl,-DEBUG:NONE",
    "-Wl,-OPT:REF",
    "-Wl,-OPT:ICF=10",
    "-Wl,-OPT:LBR",
    "-Wl,-INCREMENTAL:NO",
    "-Wl,-SAFESEH:NO",
    "-Wl,-EMITTOOLVERSIONINFO:NO",
    "-Wl,-NOCOFFGRPINFO",
    "-Wl,-EMITPOGOPHASEINFO",
];
export const RELEASE_NON_LTO_LINKER_FLAGS = [
    "-Wl,-O3",
    "-Wl,--gc-sections",
    "-Wl,--as-needed",
    "-Wl,--strip-all",
    "-Wl,--build-id=none",
    "-Wl,--icf=all",
    "-Wl,--no-insert-timestamp",
];
export const DEBUG_TRAIN_CFLAGS = [
    "-O0",
    "-g2",
    "-gdwarf-5",
    "-glldb",
    "-gcolumn-info",
    "-fstandalone-debug",
    "-gz=zstd",
    "-fstack-protector-strong",
    "-ftrivial-auto-var-init=pattern",
    "-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_EXTENSIVE",
    "-fsanitize=address",
    "-fsanitize-address-use-after-scope",
    "-fsanitize-address-use-after-return=runtime",
    "-fsanitize-annotate-debug-info=address",
];

function buildDebug(shared: Shared, profile: ToolchainProfile): BuildConfig {
    const cflags = [...shared.cflags],
        ldflags = [...shared.ldflags];

    if (profile.debugOpt) {
        cflags.push(...RELEASE_NON_LTO_CFLAGS);
        if (settings.toolchain === "msvc") {
            ldflags.push(...RELEASE_NON_LTO_MSVC_LINKER_FLAGS);
        } else {
            ldflags.push(...RELEASE_NON_LTO_LINKER_FLAGS);
        }
    } else {
        cflags.push("-O0", "-g2", "-gdwarf-5", "-glldb", "-gcolumn-info", "-fstandalone-debug");
        if (settings.toolchain === "msvc") {
            cflags.push("-gcodeview");
        } else {
            cflags.push("-gz=zstd");
        }
        cflags.push("-fstack-protector-strong", "-ftrivial-auto-var-init=pattern");
    }

    if (settings.toolchain === "msvc") {
        cflags.push("-fms-runtime-lib=dll", "-D_DLL", "-D_MSVC_STL_HARDENING=1", "-D_MSVC_STL_DESTRUCTOR_TOMBSTONES=1");
        //! -D_DLL has to be defined in ldflags in order for the linker to link the right runtime library.
        ldflags.push("-fms-runtime-lib=dll", "-D_DLL");
        if (!profile.debugOpt) {
            ldflags.push("-Wl,-DEBUG:FULL", "-Wl,-OPT:NOREF", "-Wl,-OPT:NOICF", "-Wl,-OPT:NOLBR");
        }
    } else {
        cflags.push(
            "-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_EXTENSIVE",
            "-D_GLIBCXX_ASSERTIONS",
            "-D_GLIBCXX_DEBUG",
        );
    }

    if (profile.asan && !profile.debugOpt) {
        cflags.push(
            "-fsanitize=address",
            "-fsanitize-address-use-after-scope",
            "-fsanitize-address-use-after-return=runtime",
            "-fsanitize-annotate-debug-info=address",
        );
        ldflags.push("-fsanitize=address");
    }

    if (settings.genToolchains) {
        cflags.push(
            "-Wall",
            "-Wpedantic",
            "-fsanitize=address,undefined",
            "-fsanitize-address-use-after-scope",
            "-fsanitize-address-use-after-return=runtime",
            "-fsanitize-annotate-debug-info=address",
        );
        ldflags.push("-fsanitize=address,undefined");
    }

    return {
        cflags: cflags.join(" "),
        cxxStd: profile.cxxStd ?? CXX_STD,
        ldflags: ldflags.join(" "),
    };
}

export function marchFlags(profile: ToolchainProfile): string[] {
    return [`-march=${profile.march ?? "x86-64-v3"}`, `-mtune=${profile.mtune ?? "generic"}`];
}

export function releaseOptFlags(lto: boolean, fatLto: boolean, size = false): string[] {
    const flags = size ? [...RELEASE_SIZE_CFLAGS] : [...RELEASE_NON_LTO_CFLAGS, ...THRESHOLD_CFLAGS];
    if (lto) {
        flags.push("-flto=full");
        // Fat objects add native code next to the bitcode, for links without LTO: the size variant's links always use LTO.
        if (fatLto && !size) {
            flags.push("-ffat-lto-objects");
        }
    }
    flags.push("-fvisibility=hidden", "-fvisibility-inlines-hidden", "-DNDEBUG");
    return flags;
}

function buildRelease(shared: Shared, profile: ToolchainProfile, size = false): BuildConfig {
    const lto = !settings.pgoTraining && profile.lto !== false,
        fatLto = profile.fatLto !== false,
        libsPgo = profile.pgo === false ? null : settings.libsPgo;

    const commonOptFlags = releaseOptFlags(lto, fatLto, size);

    const cflags = shared.cflags.map((flag) => (libsPgo === "use" && flag === "-w" ? "-Wno-everything" : flag));
    cflags.push(...commonOptFlags);
    if (libsPgo === "use") {
        cflags.push("-Wprofile-instr-out-of-date");
    }

    // LTO level 2 is lld's top size level (it takes 0-3); the default-budget builds keep 3.
    const linkerFlags: string[] = [],
        ltoLevel = size ? 2 : 3;
    if (settings.toolchain === "msvc") {
        linkerFlags.push(...RELEASE_NON_LTO_MSVC_LINKER_FLAGS);
        if (lto) {
            linkerFlags.push("-Wl,-LTCG", `-Wl,-OPT:LLDLTO=${ltoLevel}`, ...(size ? [] : THRESHOLD_MSVC_LTO_LDFLAGS));
            if (fatLto && !size) {
                linkerFlags.push("-Wl,-fat-lto-objects");
            }
        }
    } else {
        linkerFlags.push(...RELEASE_NON_LTO_LINKER_FLAGS);
        if (lto) {
            linkerFlags.push(`-Wl,--lto-O${ltoLevel}`, ...(size ? [] : THRESHOLD_LTO_LDFLAGS));
        }
    }

    if (!profile.rtti) {
        cflags.push("-fno-rtti");
    }

    const ldflags = [...shared.ldflags, ...commonOptFlags, ...linkerFlags];

    if (libsPgo === "gen") {
        cflags.push("-fprofile-generate", "-fprofile-update=atomic");
        ldflags.push("-fprofile-generate");
    } else if (libsPgo === "use") {
        cflags.push(`-fprofile-use=${settings.libsIrProfdata || settings.libsProfdata}`);
    }

    if (
        profile.linkLibsProfile &&
        settings.toolchain !== "msvc" &&
        !settings.pgoTraining &&
        existsSync(settings.libsProfdata)
    ) {
        ldflags.push(`-fprofile-use=${settings.libsProfdata}`);
    }

    if (settings.toolchain === "msvc") {
        cflags.push("-fms-runtime-lib=static");
        ldflags.push("-fms-runtime-lib=static");
    } else {
        // Link-only: meson's compile probes reject them as unused under the PGO path's -Wno-everything.
        ldflags.push("-static", "-static-libgcc", "-static-libstdc++", "-static-openmp");
    }

    return {
        cflags: cflags.join(" "),
        cxxStd: profile.cxxStd ?? CXX_STD,
        ldflags: ldflags.join(" "),
    };
}

// CLANG64's clang builtin headers (mm_malloc.h, stddef.h, ...): tied to its version, so they stay when -resource-dir points at compiler-rt's install.
export function clangBuiltinHeaders(): string {
    return `${CLANG64}/lib/clang/${latestVersionDir(`${CLANG64}/lib/clang`)}/include`;
}

function buildShared(toolchain: Toolchain, profile: ToolchainProfile, ownClang: boolean, ownRuntimes: boolean): Shared {
    const march = marchFlags(profile),
        userClang = profile.consumer === true && toolchain === "clang",
        builtins = ownClang || userClang ? [] : [ownRuntimes ? "-lclang_rt.builtins" : "-lclang_rt.builtins-x86_64"],
        // Link-only: in cflags, meson's compile-only probes reject it under the PGO path's -Wno-everything.
        cflags = ["-pipe", ...march, "-w", "-fopenmp"],
        ldflags = [...march, "-fopenmp", ...builtins];

    cflags.push("-fuse-ld=lld");
    ldflags.push("-fuse-ld=lld");

    if (ownClang) {
        cflags.push(`--sysroot=${CLANG64}`, `-isystem ${CLANG64}/include`);
        ldflags.push(`--sysroot=${CLANG64}`, `-L${buildRoot(false)}/lib`);
    }

    if (userClang) {
        cflags.push(`--sysroot=${CLANG64}`);
        ldflags.push(`--sysroot=${CLANG64}`);
    }

    if (ownRuntimes) {
        const runtimes = installedRuntimes(buildRoot(false))!;
        if (!ownClang) {
            // CLANG64's clang takes compiler-rt (libraries and headers) from the install through its resource dir. Its own
            // builtin headers are tied to the clang version, so they stay, searched after compiler-rt's.
            cflags.push(
                `-resource-dir ${runtimes.resourceDir}`,
                `-isystem ${runtimes.resourceDir}/include`,
                `-isystem ${clangBuiltinHeaders()}`,
            );
            ldflags.push(`-resource-dir ${runtimes.resourceDir}`);
        }
        ldflags.push(...runtimes.libDirs.map((dir) => `-L${dir}`), "-lc++", "-lc++abi", "-lunwind");
    }

    ldflags.push("-rtlib=compiler-rt", "--unwindlib=libunwind");

    const target = resolveWinTarget(toolchain);
    cflags.push(`--target=${target}`);
    ldflags.push(`--target=${target}`);

    if (toolchain === "msvc") {
        cflags.push("-DWIN32", "-D_MT", "-DNOMINMAX");
        ldflags.push("-Wl,-IGNORE:LONGSECTIONS");
    }

    cflags.push("-D_WIN32_WINNT=0x0A00", "-DWINVER=0x0A00");

    return { cflags, ldflags };
}

function cq(s: string): string {
    return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function getTools(toolchain: Toolchain, root?: string): Tools {
    const bin = (tool: string) => (root ? `${root}/bin/${tool}.exe` : tool);
    const rcTool = toolchain === "msvc" ? "llvm-rc" : "llvm-windres";
    return {
        addr2line: bin("llvm-addr2line"),
        ar: bin("llvm-ar"),
        asm: bin("clang"),
        cc: bin("clang"),
        cxx: bin("clang++"),
        dlltool: bin("llvm-dlltool"),
        objcopy: bin("llvm-objcopy"),
        objdump: bin("llvm-objdump"),
        ranlib: bin("llvm-ranlib"),
        rc: bin(rcTool),
        strip: bin("llvm-strip"),
    };
}

function quoteArr(spaceDelimited: string): string {
    const parts = spaceDelimited.split(/\s+/).filter(Boolean);
    return `[${parts.map((v) => `'${v.replace(/'/g, "\\'")}'`).join(", ")}]`;
}

function resolveWinTarget(toolchain: Toolchain): string {
    return toolchain === "msvc" ? MSVC_TARGET : CLANG_WIN_TARGET;
}

function toCmakeToolchain(isDebug: boolean, b: BuildConfig, tools: Tools, cxxLead: string): string {
    const { toolchain } = settings,
        type = buildDir(isDebug),
        cmakeType = isDebug ? "Debug" : "Release",
        root = buildRoot(isDebug),
        lines: string[] = ["include(CMakeFindDependencyMacro)"];

    lines.push(
        `set(CMAKE_C_COMPILER ${tools.cc})`,
        `set(CMAKE_CXX_COMPILER ${tools.cxx})`,
        `set(CMAKE_ASM_COMPILER ${tools.asm})`,
        `set(CMAKE_AR ${tools.ar})`,
        `set(CMAKE_C_COMPILER_AR ${tools.ar})`,
        `set(CMAKE_CXX_COMPILER_AR ${tools.ar})`,
        `set(CMAKE_RANLIB ${tools.ranlib})`,
        `set(CMAKE_C_COMPILER_RANLIB ${tools.ranlib})`,
        `set(CMAKE_CXX_COMPILER_RANLIB ${tools.ranlib})`,
        `set(CMAKE_STRIP ${tools.strip})`,
        `set(CMAKE_OBJCOPY ${tools.objcopy})`,
        `set(CMAKE_OBJDUMP ${tools.objdump})`,
        `set(CMAKE_ADDR2LINE ${tools.addr2line})`,
        `set(CMAKE_DLLTOOL ${tools.dlltool})`,
        `set(CMAKE_RC_COMPILER ${tools.rc})`,
    );
    lines.push(`set(CMAKE_GENERATOR Ninja CACHE STRING "" FORCE)`);
    lines.push(`set(CMAKE_C_COMPILER_LAUNCHER sccache CACHE STRING "" FORCE)`);
    lines.push(`set(CMAKE_CXX_COMPILER_LAUNCHER sccache CACHE STRING "" FORCE)`);
    lines.push(`set(CMAKE_C_STANDARD "${C_STD}" CACHE STRING "" FORCE)`);
    lines.push(`set(CMAKE_CXX_STANDARD "${b.cxxStd}" CACHE STRING "" FORCE)`);
    lines.push(`set(CMAKE_C_EXTENSIONS ON CACHE BOOL "" FORCE)`);
    lines.push(`set(CMAKE_CXX_EXTENSIONS ON CACHE BOOL "" FORCE)`);
    lines.push(`set(CMAKE_BUILD_TYPE ${cmakeType} CACHE STRING "" FORCE)`);
    if (isDebug) {
        lines.push(`set(ENABLE_DEBUG_POSTFIX OFF CACHE BOOL "" FORCE)`);
        lines.push(`set(CMAKE_DEBUG_POSTFIX "" CACHE STRING "" FORCE)`);
    } else {
        lines.push(`set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)`);
        lines.push(`set(CMAKE_RELEASE_POSTFIX "" CACHE STRING "" FORCE)`);
    }
    if (toolchain === "msvc") {
        const runtime = isDebug ? "MultiThreadedDLL" : "MultiThreaded";
        lines.push(`set(CMAKE_MSVC_RUNTIME_LIBRARY "${runtime}" CACHE STRING "" FORCE)`);
    }

    const suffix = cmakeType.toUpperCase();
    lines.push(`set(CMAKE_C_FLAGS_${suffix} ${cq(b.cflags)} CACHE STRING "" FORCE)`);
    lines.push(`set(CMAKE_CXX_FLAGS_${suffix} ${cq(`${cxxLead} ${b.cflags}`.trim())} CACHE STRING "" FORCE)`);
    lines.push(`set(CMAKE_EXE_LINKER_FLAGS_${suffix} ${cq(b.ldflags)} CACHE STRING "" FORCE)`);
    lines.push(`set(CMAKE_SHARED_LINKER_FLAGS_${suffix} ${cq(b.ldflags)} CACHE STRING "" FORCE)`);
    lines.push(`set(CMAKE_MODULE_LINKER_FLAGS_${suffix} ${cq(b.ldflags)} CACHE STRING "" FORCE)`);
    lines.push(`set(CMAKE_PREFIX_PATH ${cq(root)} CACHE STRING "" FORCE)`);
    const prefix = cq(root).slice(1, -1),
        pcDirs = [`${prefix}/lib/pkgconfig`, `${prefix}/share/pkgconfig`];
    lines.push("if (DEFINED ENV{LLVM_DEPS_PREFIX})");
    lines.push('    set(CMAKE_PREFIX_PATH "$ENV{LLVM_DEPS_PREFIX}" CACHE STRING "" FORCE)');
    lines.push(
        '    set(ENV{PKG_CONFIG_PATH} "$ENV{LLVM_DEPS_PREFIX}/lib/pkgconfig;$ENV{LLVM_DEPS_PREFIX}/share/pkgconfig")',
    );
    lines.push("else()");
    lines.push(`    set(ENV{PKG_CONFIG_PATH} "${pcDirs.join(";")}")`);
    lines.push("endif()");

    if (toolchain === "msvc") {
        lines.push('if (NOT CMAKE_BINARY_DIR MATCHES "/CMakeFiles/CMakeScratch/")');
        lines.push(`    set(CMAKE_PDB_OUTPUT_DIRECTORY "${prefix}/bin" CACHE STRING "" FORCE)`);
        lines.push("endif()");
    }

    lines.push(`set(CMAKE_INSTALL_PREFIX ${cq(root)} CACHE PATH "" FORCE)`);
    lines.push(`set(ICU_ROOT ${cq(root)} CACHE STRING "" FORCE)`);
    lines.push(`set(RUST_PROFILE "${rustPlatform(toolchain)}-${type}" CACHE STRING "")`);
    if (toolchain === "msvc") {
        const icuLibDir = `${prefix}/lib`;
        lines.push(`set(ICU_UC_LIBRARY "${icuLibDir}/cicuuc.lib" CACHE STRING "" FORCE)`);
        lines.push(`set(ICU_UC_LIBRARY_DEBUG "${icuLibDir}/cicuuc.lib" CACHE STRING "" FORCE)`);
        lines.push(`set(ICU_UC_LIBRARY_RELEASE "${icuLibDir}/cicuuc.lib" CACHE STRING "" FORCE)`);
        lines.push(`set(ICU_DATA_LIBRARY "${icuLibDir}/cicudt.lib" CACHE STRING "" FORCE)`);
        lines.push(`set(ICU_DATA_LIBRARY_DEBUG "${icuLibDir}/cicudt.lib" CACHE STRING "" FORCE)`);
        lines.push(`set(ICU_DATA_LIBRARY_RELEASE "${icuLibDir}/cicudt.lib" CACHE STRING "" FORCE)`);
    }

    const topLevelIncludes = [`\${CMAKE_CURRENT_LIST_DIR}/ffmpeg-root-${type}.cmake`];
    if (!isDebug) {
        topLevelIncludes.unshift("${CMAKE_CURRENT_LIST_DIR}/inject-targets.cmake");
    }
    lines.push(`set(CMAKE_PROJECT_TOP_LEVEL_INCLUDES "${topLevelIncludes.join(";")}" CACHE FILEPATH "" FORCE)`);

    return `${lines.join("\n")}\n`;
}

function toFfmpegRoot(isDebug: boolean): string {
    const projects = new Map<string, string[]>();
    for (const [variant, { consumers }] of Object.entries(FFMPEG_VARIANTS)) {
        if (!settings.ffmpegVariants.includes(variant)) {
            continue;
        }
        for (const [project, cacheVar] of consumers) {
            const sets = projects.get(project) ?? [];
            sets.push(
                `    set(${cacheVar} "${buildRoot(isDebug)}/ffmpeg-${variant}" CACHE PATH "FFmpeg install prefix")`,
            );
            projects.set(project, sets);
        }
    }
    if (projects.size === 0) {
        return "";
    }
    const branches = [...projects].map(
        ([project, sets], i) => `${i === 0 ? "if" : "elseif"} (PROJECT_NAME STREQUAL "${project}")\n${sets.join("\n")}`,
    );
    return `${branches.join("\n")}\nendif()\n`;
}

function toIni(isDebug: boolean, b: BuildConfig, tools: Tools, cxxLead: string): string {
    const { toolchain } = settings,
        type = buildDir(isDebug),
        root = buildRoot(isDebug),
        lines: string[] = [];

    lines.push("[binaries]");
    if (toolchain !== "msvc") {
        // Meson drops `-isystem` dirs that the compiler already searches by default, probing the bare binary: without the resource dir
        // here, CLANG64's builtin headers (buildShared's `-isystem clangHeaders`) count as default and vanish from the command line.
        const resourceDir = /-resource-dir (\S+)/.exec(b.cflags)?.[1],
            winArgs = `-fuse-ld=lld --target=${resolveWinTarget(toolchain)}${resourceDir ? ` -resource-dir ${resourceDir}` : ""}`;
        lines.push(
            `c = ${quoteArr(`sccache ${tools.cc} ${winArgs}`)}`,
            `cpp = ${quoteArr(`sccache ${tools.cxx} ${winArgs}`)}`,
        );
    } else {
        lines.push(`c = ['sccache', '${tools.cc}']`, `cpp = ['sccache', '${tools.cxx}']`);
    }
    lines.push(
        `ar = '${tools.ar}'`,
        `ranlib = '${tools.ranlib}'`,
        `strip = '${tools.strip}'`,
        `objcopy = '${tools.objcopy}'`,
        `windres = '${tools.rc}'`,
    );
    lines.push("[built-in options]");
    lines.push(`c_std = 'gnu${C_STD}'`);
    lines.push(`cpp_std = 'gnu++${b.cxxStd}'`);
    lines.push(`default_library = '${isDebug ? "shared" : "static"}'`);
    lines.push(`buildtype = '${type}'`);
    lines.push(`prefix = '${root}'`);
    if (toolchain === "msvc") {
        lines.push(`b_vscrt = '${isDebug ? "md" : "mt"}'`);
    }
    lines.push(`c_args = ${quoteArr(b.cflags)}`);
    lines.push(`c_link_args = ${quoteArr(b.ldflags)}`);
    lines.push(`cpp_args = ${quoteArr(`${cxxLead} ${b.cflags}`)}`);
    lines.push(`cpp_link_args = c_link_args`);
    lines.push("[properties]");
    lines.push(`cmake_prefix_path = ${quoteArr(root)}`);

    return lines.join("\n");
}
