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

/** [command, args] for the file at abs, or null to show it in the file manager instead. */
export function opener(platform, abs) {
  if (PROGRAM.test(abs)) return null;
  const document = DOCUMENT.test(abs);
  if (platform === "windows") {
    if (document && abs.includes(",")) return null;   // explorer takes a comma as the end of the path, so it could open another file
    return [document ? "explorer.exe" : "notepad.exe", [abs.replace(/\//g, "\\")]];
  }
  if (platform === "macos") return ["open", document ? [abs] : ["-t", abs]];
  return document ? ["xdg-open", [abs]] : null;   // no command for "the text editor" that every Linux has
}
