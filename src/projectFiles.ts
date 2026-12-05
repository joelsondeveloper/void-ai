import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const sourceRoot = dirname(fileURLToPath(import.meta.url));

/**
 * A file read at run time, given its place in the repository ("src/conversation/personality.md"). Next to the code
 * when it runs from its files (tsx, dist). A bundler (Next on Vercel) moves the code but not these files, which are
 * then traced into the function and found from the working directory, the project root or the Next folder under it.
 */
export function projectFile(path: string): string {
  const candidates = [
    resolve(sourceRoot, path.replace(/^src\//, "")), resolve(sourceRoot, "..", path),
    resolve(process.cwd(), path), resolve(process.cwd(), "..", path),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[1]!;
}
