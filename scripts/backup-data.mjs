import { constants } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readdir,
  realpath,
  rm,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The caller stops the gateway before copying so the JSON, SQLite and key
// files represent the same point in time. The destination must be new.
export async function copyData(sourcePath, destinationPath) {
  if (!(await lstat(sourcePath)).isDirectory())
    throw Error("Expected a real source data directory");
  const source = await realpath(sourcePath);
  const absolute = path.resolve(destinationPath);
  const target = path.join(
    await realpath(path.dirname(absolute)),
    path.basename(absolute),
  );
  const relative = path.relative(source, target);
  if (
    !relative ||
    (!path.isAbsolute(relative) &&
      relative !== ".." &&
      !relative.startsWith(".." + path.sep))
  )
    throw Error("Choose a destination outside the source data directory");

  async function visit(from, to) {
    for (const entry of await readdir(from, { withFileTypes: true })) {
      const input = path.join(from, entry.name);
      const output = path.join(to, entry.name);
      if (entry.isDirectory()) {
        await mkdir(output, { mode: 0o700 });
        await visit(input, output);
      } else if (entry.isFile()) {
        await copyFile(input, output, constants.COPYFILE_EXCL);
        if (process.platform !== "win32") await chmod(output, 0o600);
      } else {
        throw Error("Data snapshots require regular files and directories");
      }
    }
  }

  await mkdir(target, { mode: 0o700 });
  try {
    await visit(source, target);
  } catch (error) {
    await rm(target, { recursive: true });
    throw error;
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [source, destination, ...extra] = process.argv.slice(2);
  if (!source || !destination || extra.length) {
    console.error(
      "Usage: npm run backup-data -- <stopped-data-directory> <new-directory>",
    );
    process.exitCode = 1;
  } else {
    try {
      await copyData(source, destination);
      console.log("Data copy complete.");
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
