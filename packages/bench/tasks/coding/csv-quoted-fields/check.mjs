import assert from "node:assert/strict";
import { withWorkspace } from "../ts-harness.mjs";

await withWorkspace(
  ["src/index.ts"],
  ({ parseCsv, stringifyCsv, importRows }) => {
    assert.deepEqual(parseCsv('id,name\n1,"Smith, Jane ""JJ"""\n'), [
      ["id", "name"],
      ["1", 'Smith, Jane "JJ"'],
    ]);
    assert.deepEqual(parseCsv("a,b\r\n1,2\r\n"), [
      ["a", "b"],
      ["1", "2"],
    ]);
    assert.deepEqual(parseCsv('id,note\n7,"line one\nline two"\n8,plain'), [
      ["id", "note"],
      ["7", "line one\nline two"],
      ["8", "plain"],
    ]);
    assert.deepEqual(parseCsv('id,note\r\n9,"a\r\nb"\r\n'), [
      ["id", "note"],
      ["9", "a\r\nb"],
    ]);
    assert.deepEqual(parseCsv('a,b,c\n,,\n"",x,""\n'), [
      ["a", "b", "c"],
      ["", "", ""],
      ["", "x", ""],
    ]);
    assert.deepEqual(parseCsv(' a , b \n"q,""r"""," s"'), [
      [" a ", " b "],
      ['q,"r"', " s"],
    ]);
    assert.deepEqual(parseCsv('a;b\n"x;y";z', { delimiter: ";" }), [
      ["a", "b"],
      ["x;y", "z"],
    ]);
    const rows = [
      ["id", "text"],
      ["1", 'He said "no", then left.\nNext day: "yes".'],
      ["2", ",,,"],
      ["3", ""],
    ];
    assert.deepEqual(parseCsv(stringifyCsv(rows)), rows);
    assert.deepEqual(parseCsv(stringifyCsv(rows, { lineBreak: "\n" })), rows);

    const { records, problems } = importRows(
      'id,name,active\n1,"Okafor, Kofi",yes\n2,"Rossi ""Ana""",no\n3,"Multi\nline",true\n',
      { id: "integer", name: "string", active: "boolean" },
    );
    assert.deepEqual(problems, []);
    assert.deepEqual(records, [
      { id: 1, name: "Okafor, Kofi", active: true },
      { id: 2, name: 'Rossi "Ana"', active: false },
      { id: 3, name: "Multi\nline", active: true },
    ]);
  },
);
