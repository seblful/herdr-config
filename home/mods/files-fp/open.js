// The command that opens a local file from a right-click in the tree. The system's default for a type may run the file
// (on Windows .js goes to Windows Script Host, .bat to cmd), and no list of such types is complete. So only the types
// below, which are read and not run, go to their default program; every other file opens in the plain text editor.
const DOCUMENT = new RegExp("\\.(" + [
  "md|markdown|txt|log|csv|tsv|json|jsonc|ya?ml|toml|xml|ini|cfg|conf|diff|patch|html?|css|scss|less",
  "ts|tsx|mts|cts|vue|svelte|rs|go|c|h|cc|cpp|hpp|cs|java|kt|swift|sql|graphql|proto",
  "pdf|rtf|docx?|xlsx?|pptx?|odt|ods|odp|epub",
  "png|jpe?g|gif|webp|bmp|ico|tiff?|avif|heic|svg|psd|mp3|wav|flac|ogg|m4a|mp4|mov|mkv|webm|avi|zip|7z|rar|gz|tar",
].join("|") + ")$", "i");
// Nothing to read in an editor: shown in the file manager. For convenience, not safety: missing here means the text editor.
const PROGRAM = /\.(exe|com|scr|pif|dll|msi|msp|msix|appx|cpl|jar|lnk|app|appimage|iso|dmg)$/i;

// $1 a file: its real path, links followed; fails for anything but a file. Git's sh says /c/x where Windows needs C:/x.
const REAL = 'p=$(readlink -f -- "$1") && [ -f "$p" ] || exit 1; if command -v cygpath >/dev/null 2>&1; then cygpath -m -- "$p"; else printf "%s\\n" "$p"; fi';

/** The file that abs, perhaps a link, leads to: a link's name says nothing about what opens. Null when it can't be told. */
export async function realFile(exec, shell, abs) {
  const r = await exec(shell, ["-c", REAL, "files", abs.replace(/^[a-z]:.*/is, (p) => p.replace(/\\/g, "/"))]).catch(() => null);
  return r?.code === 0 ? r.stdout.replace(/\r?\n$/, "") || null : null;
}

// Linux has no one command for "the text editor": the default program for plain text ($1: the file), else its folder.
const LINUX_TEXT = 'app=$(xdg-mime query default text/plain 2>/dev/null); { [ -n "$app" ] && gtk-launch "$app" "$1"; } || exec xdg-open "$(dirname -- "$1")"';

// Herdr's exec ends what it started after its time limit, which would close an editor in use: sh starts it and leaves.
const START = 'MSYS_NO_PATHCONV=1 "$@" </dev/null >/dev/null 2>&1 &';

/** Start a program that goes on by itself; says nothing about how it ends. */
export const start = (exec, shell, command, args) => exec(shell, ["-c", START, "files", command, ...args]).catch(() => null);

/** [command, args] for the file at abs (a real path: see realFile), or null to show it in the file manager instead. */
export function opener(platform, abs) {
  if (PROGRAM.test(abs)) return null;
  const document = DOCUMENT.test(abs);
  if (platform === "windows") {
    if (document && abs.includes(",")) return null;   // explorer takes a comma as the end of the path, so it could open another file
    return [document ? "explorer.exe" : "notepad.exe", [abs.replace(/\//g, "\\")]];
  }
  if (platform === "macos") return ["open", document ? [abs] : ["-t", abs]];
  return document ? ["xdg-open", [abs]] : ["sh", ["-c", LINUX_TEXT, "files", abs]];
}
