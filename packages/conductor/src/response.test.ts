import { expect, it } from "vitest";
import { responseText } from "./response.js";

it.each([
  "Plain implementation plan",
  '{"steps":["inspect files","run tests"]}',
  '{\n  "steps": ["inspect files", "run tests"]\n}',
])("preserves assistant text, including JSON plans: %s", (text) => {
  expect(responseText(text)).toBe(text);
});

it.each([
  '{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":5}}',
  '{"type":"item.completed","item":{"type":"command_execution","text":"VERDICT: SHIP"}}',
  '{"type":"result","result":"truncated',
])("fails closed on events without assistant text: %s", (text) => {
  expect(responseText(text)).toBe("");
});
