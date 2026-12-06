import { delimiter, extname, isAbsolute, resolve } from "node:path";

/** Plain environment objects lose process.env's case-insensitive Windows lookup. */
export function environmentValue(
  env: Readonly<NodeJS.ProcessEnv>,
  name: string,
): string | undefined {
  if (process.platform !== "win32") return env[name];
  const key = Object.keys(env)
    .sort()
    .find((key) => key.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}

/** PATH order takes precedence over PATHEXT order, just as on Windows. */
export function* binaryCandidates(
  binary: string,
  env: Readonly<NodeJS.ProcessEnv>,
  cwd: string,
): Generator<string> {
  const paths =
    isAbsolute(binary) || /[/\\]/.test(binary)
      ? [resolve(cwd, binary)]
      : (environmentValue(env, "PATH") ?? "")
          .split(delimiter)
          .filter(Boolean)
          .map((directory) => resolve(cwd, directory, binary));
  const pathext = (environmentValue(env, "PATHEXT") ?? ".EXE;.CMD;.BAT")
    .split(";")
    .filter(Boolean);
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
