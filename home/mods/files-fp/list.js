// Listing folders with one sh, however many are open: starting a program costs more than reading a folder, and
// PowerShell takes half a second to start. No herdr import, so the tests run it under Node and a real sh.

export const PER_FOLDER = 500;
const MAX_SCRIPT = 20000;   // Windows caps a command line at 32,767 characters

// Prints NUL-separated pairs: "@" and the folder's number, then "d" or "f" and a name for each entry (folders
// first, one past PER_FOLDER at most, so that a cut shows). "!" instead of "@": the folder can't be read. A link
// to a folder is a folder; a dangling one is a file.
const ONE = 'pair() { printf "%s\\0%s\\0" "$1" "$2"; n=$((n+1)); [ "$n" -le ' + PER_FOLDER + ' ]; }; '
  + 'one() { n=0; for p in "$1"/*/ "$1"/.[!.]*/ "$1"/..?*/; do p=${p%/}; [ -d "$p" ] || continue; [ "${p##*/}" = .git ] && continue; pair d "${p##*/}" || return 0; done; '
  + 'for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -d "$p" ] && continue; [ -e "$p" ] || [ -L "$p" ] || continue; [ "${p##*/}" = .git ] && continue; pair f "${p##*/}" || return 0; done; }; '
  + 'i=0; for d do if [ -d "$d" ] && { [ -r "$d" ] || ls -- "$d" >/dev/null 2>&1; }; then printf "@\\0%s\\0" "$i"; one "${d%/}"; else printf "!\\0%s\\0" "$i"; fi; i=$((i+1)); done';

const quote = (s) => `'${s.replace(/'/g, "'\\''")}'`;

/**
 * Scripts that list the folders, each as { script, paths }: more than one when the paths are too long for a command
 * line. The paths are written into the script: as arguments of their own, Git's sh would expand one like "[id]".
 */
export function listScripts(paths) {
  const out = [];
  let size = Infinity;
  for (const path of paths) {
    const word = quote(path);
    if (size + word.length > MAX_SCRIPT) { out.push({ words: [], paths: [] }); size = ONE.length; }
    out.at(-1).words.push(word); out.at(-1).paths.push(path);
    size += word.length + 1;
  }
  return out.map(({ words, paths }) => ({ script: `set -- ${words.join(" ")}; ${ONE}`, paths }));
}

/** What a script printed, for its paths in order: each folder's [{ name, dir }], or null for one that can't be read. */
export function parseLists(stdout, paths) {
  const lists = paths.map(() => null), f = stdout.split("\0");
  let list = null;
  for (let i = 0; i + 1 < f.length; i += 2) {
    if (f[i] === "@") list = lists[Number(f[i + 1])] = [];
    else if (f[i] === "!") list = null;
    else list?.push({ name: f[i + 1], dir: f[i] === "d" });
  }
  return lists;
}
