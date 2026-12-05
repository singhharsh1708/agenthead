import { delimiter, extname, isAbsolute, resolve } from "node:path";

/** PATH order takes precedence over PATHEXT order, just as on Windows. */
export function* binaryCandidates(
  binary: string,
  env: Readonly<NodeJS.ProcessEnv>,
  cwd: string,
): Generator<string> {
  const paths =
    isAbsolute(binary) || /[/\\]/.test(binary)
      ? [resolve(cwd, binary)]
      : (env.PATH ?? "")
          .split(delimiter)
          .filter(Boolean)
          .map((directory) => resolve(cwd, directory, binary));
  const pathext = (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean);
  const extensions =
    process.platform !== "win32" ||
    pathext.some(
      (extension) => extension.toLowerCase() === extname(binary).toLowerCase(),
    )
      ? [""]
      : pathext;
  for (const path of paths)
    for (const extension of extensions) yield path + extension;
}
