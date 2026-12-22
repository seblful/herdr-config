// Git in a folder that isn't trusted. A copied or unzipped folder brings its own .git/config (`git clone` doesn't
// copy it), and the panels and the tab bar run git every few seconds in whatever folder is focused, so nothing that
// config names may run. After herdr-file-preview 1.0.1, which explains each switch at length in its git.js.
// The same file in changes-fp, files-fp and tabs-fp: Herdr refuses imports from another mod's folder. No herdr
// import, so the tests run it under Node.

/**
 * What goes before every read. It writes nothing under .git (no index refresh or lock, no fsmonitor cookie): the
 * folder watch would see it, and every refresh would start the next one. And it starts nothing the config names: no
 * fsmonitor, pager or signature check, and no fetch, which a partial clone would make for a missing object.
 */
export const READ = [
  "--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false",
  "-c", "log.showSignature=false", "-c", "gpg.program=false", "-c", "gpg.ssh.program=false", "-c", "gpg.x509.program=false",
  "-c", "protocol.allow=never", ...["file", "ssh", "git", "http", "https", "ext"].flatMap((p) => ["-c", `protocol.${p}.allow=never`]),
];

/** The uncommitted files. Git doesn't go inside submodules, where their own config would count. */
export const STATUS = ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=dirty"];

const LIST = ["--includes", "-z", "--get-regexp", "^filter[.]"];

/**
 * The arguments that switch off the folder's own filters: `filter.<name>.clean` and `.process` run on every file
 * that status or diff reads again, and only a name turns one off. Filters from the person's global config stay
 * (git-lfs). Goes after READ; throws when a filter can't be switched off, so that git isn't run at all.
 */
export async function filtersOff(exec, cwd, on, timeout) {
  let r = await exec("git", ["config", "--show-scope", "--name-only", ...LIST], { cwd, on, timeout });
  let keys;
  if (r.code === 129) {   // git before 2.26 has no --show-scope
    r = await exec("git", ["config", "--local", ...LIST], { cwd, on, timeout });
    keys = r.stdout.split("\0").map((e) => e.split("\n")[0]);
  } else {
    const f = r.stdout.split("\0");   // scope, key, scope, key, ...
    keys = f.filter((_k, i) => i % 2 === 1 && (f[i - 1] === "local" || f[i - 1] === "worktree"));
  }
  if (r.code !== 0 && r.code !== 1) throw new Error((r.stderr || "Cannot read this folder's git config").trim());   // 1: none
  const names = new Set(keys.filter((k) => /^filter\..+\./s.test(k)).map((k) => k.slice(7, k.lastIndexOf("."))));
  return [...names].flatMap((name) => {
    // -c ends the key at the first "=", so such a name would turn off some other filter.
    if (name.includes("=")) throw new Error(`Git isn't run here: this folder's config has a filter that can't be switched off ("${name}")`);
    return ["clean=", "smudge=", "process=", "required=false"].flatMap((v) => ["-c", `filter.${name}.${v}`]);
  });
}
