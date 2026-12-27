import { execFileSync } from "node:child_process";
import console from "node:console";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { BIN } from "../personal/install-tools/toolchain.ts";

const WORKFLOW = "build-libs.yml",
    LLVM_DIR = "C:\\LLVM",
    DEV_CLANG = "C:\\dev-clang";

interface WorkflowRun {
    databaseId: number;
    number: number;
    conclusion: string;
    url: string;
}

interface Artifact {
    name: string;
    expired: boolean;
}

interface Options {
    run?: string;
    repo?: string;
    only?: Set<string>;
    dryRun: boolean;
}

function parseCliArgs(): Options {
    const { values } = parseArgs({
        options: {
            run: { type: "string" },
            repo: { type: "string" },
            only: { type: "string" },
            "dry-run": { type: "boolean", default: false },
        },
    });

    const only = values.only
        ? new Set(
              values.only
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
          )
        : undefined;

    return {
        run: values.run,
        repo: values.repo,
        only,
        dryRun: values["dry-run"] ?? false,
    };
}

function gh(args: string[], repo?: string): string {
    const fullArgs = repo ? [...args, "--repo", repo] : args;
    return execFileSync("gh", fullArgs, { encoding: "utf8", windowsHide: true }).trim();
}

function resolveRunId(opts: Options): WorkflowRun {
    if (opts.run) {
        const json = gh(["run", "view", opts.run, "--json", "databaseId,number,conclusion,url"], opts.repo);
        return JSON.parse(json) as WorkflowRun;
    }

    const json = gh(
        ["run", "list", "--workflow", WORKFLOW, "--status", "completed", "--limit", "1", "--json", "databaseId,number,conclusion,url"],
        opts.repo,
    );
    const runs = JSON.parse(json) as WorkflowRun[];
    const latest = runs[0];
    if (!latest) {
        throw new Error(`No completed runs found for workflow '${WORKFLOW}'.`);
    }
    return latest;
}

function listArtifacts(runId: number, repo?: string): Artifact[] {
    const repoArg = repo ? repo : gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
    const json = execFileSync(
        "gh",
        ["api", `repos/${repoArg}/actions/runs/${runId}/artifacts`, "--jq", ".artifacts | map({name, expired})"],
        { encoding: "utf8", windowsHide: true },
    ).trim();
    return JSON.parse(json) as Artifact[];
}

interface Target {
    dest: string;
    stripRelease?: boolean;
    group: string;
}

/** Map a CI artifact name from build-libs.yml to its local destination directory. */
function artifactTarget(name: string): Target | undefined {
    if (/^llvm-bin-\d+$/.test(name)) {
        return { dest: LLVM_DIR, stripRelease: true, group: "llvm-bin" };
    }
    if (/^llvm-rt-\d+$/.test(name)) {
        return { dest: LLVM_DIR, stripRelease: true, group: "llvm-rt" };
    }
    if (/^cargo-tools-\d+$/.test(name)) {
        return { dest: BIN, group: "cargo-tools" };
    }
    if (/^libs-\d+$/.test(name)) {
        return { dest: DEV_CLANG, group: "libs" };
    }
    const ruby = /^(ruby-[\d.]+)-\d+$/.exec(name);
    if (ruby) {
        return { dest: join(DEV_CLANG, "release", ruby[1]!), group: ruby[1]! };
    }
    return undefined;
}

function copyArtifact(srcDir: string, target: Target) {
    let from = srcDir;
    if (target.stripRelease) {
        const releaseDir = join(srcDir, "release");
        if (existsSync(releaseDir)) {
            from = releaseDir;
        }
    }

    mkdirSync(target.dest, { recursive: true });
    for (const entry of readdirSync(from)) {
        cpSync(join(from, entry), join(target.dest, entry), { recursive: true, force: true });
    }
}

function main() {
    const opts = parseCliArgs();
    const run = resolveRunId(opts);
    console.log(`Run #${run.number} (${run.databaseId}, ${run.conclusion}): ${run.url}`);

    const artifacts = listArtifacts(run.databaseId, opts.repo);
    const plan = artifacts.flatMap((artifact) => {
        if (artifact.expired) {
            return [];
        }
        const target = artifactTarget(artifact.name);
        if (!target) {
            return [];
        }
        if (opts.only && !opts.only.has(target.group)) {
            return [];
        }
        return [{ artifact, target }];
    });

    if (plan.length === 0) {
        console.log("No matching non-expired artifacts found.");
        return;
    }

    for (const { artifact, target } of plan) {
        console.log(`  ${artifact.name} -> ${target.dest}${target.stripRelease ? " (strip release/)" : ""}`);
    }

    if (opts.dryRun) {
        return;
    }

    const workDir = mkdtempSync(join(tmpdir(), "fetch-ci-"));
    try {
        for (const { artifact, target } of plan) {
            const extractDir = join(workDir, artifact.name);
            mkdirSync(extractDir, { recursive: true });
            console.log(`Downloading ${artifact.name}...`);
            const args = ["run", "download", String(run.databaseId), "--name", artifact.name, "--dir", extractDir];
            if (opts.repo) {
                args.push("--repo", opts.repo);
            }
            execFileSync("gh", args, { stdio: "inherit", windowsHide: true });

            console.log(`Installing ${artifact.name} -> ${target.dest}`);
            copyArtifact(extractDir, target);
        }
        console.log("Done.");
    } finally {
        rmSync(workDir, { recursive: true, force: true });
    }
}

try {
    main();
} catch (err: unknown) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
}
