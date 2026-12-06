import { afterEach, beforeEach } from "vitest";
import { setCurrentTest } from "./capabilities.js";

// Test repositories must not inherit the runner's autocrlf setting.
process.env.GIT_CONFIG_COUNT = String(
  Number(process.env.GIT_CONFIG_COUNT ?? 0) + 1,
);
const index = Number(process.env.GIT_CONFIG_COUNT) - 1;
process.env[`GIT_CONFIG_KEY_${index}`] = "core.autocrlf";
process.env[`GIT_CONFIG_VALUE_${index}`] = "false";

beforeEach((context) => setCurrentTest(context));
afterEach(() => setCurrentTest(undefined));
