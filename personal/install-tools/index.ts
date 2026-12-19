// Installs/updates the dev toolchain and the personal GUI tools in one go.
// Usage: node personal/install-tools/index.ts
//        node personal/install-tools/index.ts --clear [--yes]            (Windows only)
//        (Windows: powershell bootstrap.ps1 installs Node first if missing, and forwards the arguments)
// On Windows the C/C++ dev tools come from MSYS2's CLANG64; the MSVC and gnullvm Rust toolchains and VS Build Tools (fall-back) are installed too.
// Personal GUI tools (Alacritty, qBittorrent, ...) never go through MSYS2.
// Everything installs under C:\PATH where the program allows it, except MSYS2, Steam, VS Build Tools and .NET. --clear removes it all again (asks first, or pass --yes);
// user settings and the configs this repo provides are kept.
// dev/set-env.ts sets up the environment.
import process from "node:process";
import { parseArgs } from "node:util";

import { clearWindows } from "./clear.ts";
import { installLinux } from "./linux.ts";
import { PERSONAL_WINDOWS } from "./personal.ts";
import { Report } from "./util.ts";
import { installWindows } from "./windows.ts";

const { values } = parseArgs({
    options: { clear: { type: "boolean" }, yes: { type: "boolean" } },
});
const report = new Report();

if (values.clear) {
    if (process.platform !== "win32") {
        throw new Error("--clear only applies to Windows.");
    }
    await clearWindows(report, values.yes === true);
} else if (process.platform === "win32") {
    await installWindows(report, PERSONAL_WINDOWS);
} else {
    await installLinux(report);
}

report.print();
