// Windows fit (not upstream): Herdr's exec has a minimal PATH without Git's sh, so local commands use the sh.exe
// of the Git for Windows that `git` on the PATH belongs to (a per-user install isn't in Program Files), which sets
// up its own PATH. Remote machines, and this one when Herdr works in WSL, keep plain sh.
// The same file in changes-fp, file-preview and files-fp: Herdr refuses imports from another mod's folder.
import { exec, settings, window } from "herdr";

const USUAL = "C:/Program Files/Git/bin/sh.exe";
let found = null;

async function locate() {
  const r = await exec("git", ["--exec-path"]).catch(() => null);   // <Git>/mingw64/libexec/git-core
  const root = r?.code === 0 ? /^(.+)\/[^/]+\/libexec\/git-core\/?$/.exec(r.stdout.trim().replace(/\\/g, "/"))?.[1] : null;
  if (!root) return USUAL;
  const own = `${root}/bin/sh.exe`, tried = await exec(own, ["-c", "exit 0"]).catch(() => null);
  return tried?.code === 0 ? own : USUAL;
}

/** The sh that runs a script on a machine, or here. */
export async function sh(on) {
  if (on || window()?.platform !== "windows" || settings()?.wsl) return "sh";
  // The path is kept, not the promise: one left behind by a closed copy of the mod would never answer.
  return (found ??= await locate());
}
