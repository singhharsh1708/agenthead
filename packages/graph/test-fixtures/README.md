# Hand-checked code graph fixture

`repo/` contains seven files; `expected.json` lists every supported definition,
import, call and reference in source order, grouped in lexical file order.
Locations were checked against the short files (one-based lines/columns).
Definition tuples are `[qualifiedName, kind, line, column]`; call tuples are
`[callee, caller, kind, line, column]`; reference tuples are `[name, line, column]`.
Import tuples are `[source, resolvedTarget, bindings]`. Tests separately validate
exclusive end positions against source spelling and SHA-256 hash shape.

- `ts/math.ts` defines `Value`, `base`, `double` and `Counter.run`; the method
  calls `double`, whose body references its parameter and `base`.
- `ts/main.ts` imports `double` as `twice` and `Counter` using the emitted
  `.js` specifier. It calls `twice` at module scope and constructs `Counter`
  then calls `.run()` inside the exported `run` arrow function.
- `ts/legacy.cjs` imports the same math file with `require`, calls `double`
  inside `greet`, and assigns `greet` to `module.exports`.
- `ts/view.tsx` imports `run` from `main` and passes the reference as a JSX
  event handler. JSX tag/attribute names are syntactic references, not calls.
- `py/shop/helpers.py` defines `double` and `Counter.run`. Its method calls
  `double`.
- `py/shop/app.py` uses relative and dotted absolute imports of `helpers`.
  `run` defines `result` and `counter`, calls the aliased `twice`, constructs
  `Counter`, and calls `tools.double` and `counter.run`.
- `py/shop/__init__.py` re-exports `Counter` through a relative import.

Thus math's importers are `legacy.cjs` and `main.ts`; helpers' importers are
`__init__.py` and `app.py`, with duplicate edges from `app.py` collapsed in the
importers query. Declaration and parameter names, import clauses, string contents
and interface property labels do not count as references.
