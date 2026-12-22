// Throwaway folders and git repositories for the tests.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A temp folder with forward slashes, resolved as git prints it. */
export async function folder(t) {
  const dir = (await fs.realpath(await fs.mkdtemp(join(tmpdir(), "herdr-config-")))).replace(/\\/g, "/");
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

export const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** A repository in dir with one commit holding the files: { path: text }. */
export async function repo(dir, files = { "a.txt": "a\n" }) {
  await fs.mkdir(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.com"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) git(dir, "config", k, v);
  for (const [path, text] of Object.entries(files)) {
    await fs.mkdir(join(dir, path, ".."), { recursive: true });
    await fs.writeFile(join(dir, path), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}
