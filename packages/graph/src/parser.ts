import { createRequire } from "node:module";
import type {
  FileGraph,
  Import,
  Language,
  Location,
  SymbolDefinition,
} from "./types.js";

// The prebuilt runtime is CommonJS. Keep the small API surface we use explicit:
// its upstream declaration file is not shipped consistently by this distribution.
interface SyntaxNode {
  id: number;
  type: string;
  text: string;
  startIndex: number;
  endIndex: number;
  startPosition: { row: number; column: number };
  endPosition: { row: number; column: number };
  namedChildren: SyntaxNode[];
  parent: SyntaxNode | null;
  hasError: boolean;
  childForFieldName(name: string): SyntaxNode | null;
}
interface Tree {
  rootNode: SyntaxNode;
  delete(): void;
}
interface Parser {
  setLanguage(language: unknown): void;
  parse(source: string): Tree | null;
  delete(): void;
}
interface Runtime {
  Parser: { new (): Parser; init(): Promise<void> };
  Language: { load(path: string): Promise<unknown> };
}

const require = createRequire(import.meta.url);
let runtime: Runtime | undefined;
let initialization: Promise<void> | undefined;
const languages = new Map<Language, Promise<unknown>>();

export function languageFor(file: string): Language | undefined {
  if (/\.py$/i.test(file)) return "python";
  if (/\.tsx$/i.test(file)) return "tsx";
  if (/\.(?:ts|mts|cts)$/i.test(file)) return "typescript";
  if (/\.(?:js|jsx|mjs|cjs)$/i.test(file)) return "javascript";
  return undefined;
}

function location(file: string, node: SyntaxNode): Location {
  return {
    file,
    line: node.startPosition.row + 1,
    column: node.startPosition.column + 1,
    endLine: node.endPosition.row + 1,
    endColumn: node.endPosition.column + 1,
  };
}

function literal(node: SyntaxNode | null): string | undefined {
  if (!node || node.type !== "string") return undefined;
  // Module specifiers containing escapes need language-specific decoding; leave
  // them unresolved rather than interpreting arbitrary source as a path.
  const value = node.text.slice(1, -1);
  return /[\\\r\n]/.test(value) ? undefined : value;
}

function field(node: SyntaxNode, name: string): SyntaxNode | null {
  return node.childForFieldName(name);
}

function bindingNames(node: SyntaxNode | null): SyntaxNode[] {
  if (!node) return [];
  if (
    [
      "identifier",
      "shorthand_property_identifier_pattern",
      "property_identifier",
    ].includes(node.type)
  )
    return [node];
  if (
    [
      "pair_pattern",
      "assignment_pattern",
      "object_assignment_pattern",
    ].includes(node.type)
  )
    return bindingNames(
      field(node, node.type === "pair_pattern" ? "value" : "left"),
    );
  if (
    [
      "object_pattern",
      "array_pattern",
      "rest_pattern",
      "pattern_list",
      "tuple_pattern",
      "list_pattern",
      "list_splat_pattern",
      "dictionary_splat_pattern",
    ].includes(node.type)
  )
    return node.namedChildren.flatMap(bindingNames);
  return [];
}

function pythonBinding(node: SyntaxNode): { imported: string; local: string } {
  const name = field(node, "name") ?? node;
  return {
    imported: name.text,
    local: field(node, "alias")?.text ?? name.text.split(".")[0]!,
  };
}

function requireBindings(node: SyntaxNode): Import["bindings"] {
  const declaration = node.parent;
  if (
    declaration?.type !== "variable_declarator" ||
    field(declaration, "value")?.id !== node.id
  )
    return [];
  const pattern = field(declaration, "name");
  if (pattern?.type === "identifier")
    return [{ imported: "*", local: pattern.text }];
  if (pattern?.type !== "object_pattern") return [];
  return pattern.namedChildren.flatMap((part) => {
    const name =
      part.type === "pair_pattern"
        ? field(part, "key")
        : part.type === "object_assignment_pattern"
          ? field(part, "left")
          : part;
    const value = part.type === "pair_pattern" ? field(part, "value") : name;
    const local =
      value?.type === "assignment_pattern" ? field(value, "left") : value;
    const imported =
      name &&
      ["property_identifier", "shorthand_property_identifier_pattern"].includes(
        name.type,
      )
        ? name.text
        : literal(name);
    return imported !== undefined &&
      local &&
      ["identifier", "shorthand_property_identifier_pattern"].includes(
        local.type,
      )
      ? [{ imported, local: local.text }]
      : [];
  });
}

function jsBindings(node: SyntaxNode): Import["bindings"] {
  const result: Import["bindings"] = [];
  const visit = (part: SyntaxNode) => {
    if (["import_specifier", "export_specifier"].includes(part.type)) {
      const name = field(part, "name");
      if (name)
        result.push({
          imported: name.text,
          local: field(part, "alias")?.text ?? name.text,
        });
    } else if (part.type === "namespace_import") {
      result.push({ imported: "*", local: part.namedChildren[0]!.text });
    } else if (
      part.type === "identifier" &&
      part.parent?.type === "import_clause"
    ) {
      result.push({ imported: "default", local: part.text });
    } else {
      for (const child of part.namedChildren) visit(child);
    }
  };
  visit(node);
  return result;
}

/** Keep declaration headers and member structure, without implementation bodies. */
function outlineHeader(
  node: SyntaxNode,
  scope: string,
): SymbolDefinition["outline"] {
  const binding = [
    "variable_declarator",
    "assignment",
    "public_field_definition",
    "field_definition",
    "property_signature",
  ].includes(node.type);
  if (binding) {
    for (let parent = node.parent; parent; parent = parent.parent)
      if (
        [
          "function_declaration",
          "function_definition",
          "method_definition",
          "arrow_function",
          "function_expression",
          "lambda",
        ].includes(parent.type)
      )
        return undefined;
  }
  const value = field(node, "value") ?? field(node, "right");
  const callable =
    value &&
    [
      "arrow_function",
      "function_expression",
      "generator_function",
      "lambda",
    ].includes(value.type);
  const body = field(callable ? value : node, "body");
  const end =
    body?.startIndex ??
    (binding ? value?.startIndex : undefined) ??
    node.endIndex;
  let signature = node.text
    .slice(0, end - node.startIndex)
    .trim()
    .replace(/\s+/g, " ");
  if (binding && !callable) signature = signature.replace(/\s*=\s*$/, "");
  let parent = node.parent;
  if (
    parent &&
    ["lexical_declaration", "variable_declaration"].includes(parent.type)
  ) {
    const keyword = parent.text.match(/^\s*(const|let|var)\b/)?.[1];
    if (keyword) signature = `${keyword} ${signature}`;
    parent = parent.parent;
  }
  if (parent?.type === "export_statement")
    signature =
      parent.text
        .slice(
          0,
          (node.parent?.type === "lexical_declaration" ||
          node.parent?.type === "variable_declaration"
            ? node.parent.startIndex
            : node.startIndex) - parent.startIndex,
        )
        .trim() +
      " " +
      signature;
  if (parent?.type === "decorated_definition")
    signature =
      parent.namedChildren
        .filter((child) => child.type === "decorator")
        .map((child) => child.text)
        .join(" ") +
      " " +
      signature;
  if (body) signature += body.type === "block" ? " …" : " { … }";
  return { signature, depth: scope ? scope.split(".").length : 0 };
}

export async function parseFile(
  file: string,
  source: string,
  language: Language,
  hash: string,
): Promise<FileGraph> {
  runtime ??= require("@vscode/tree-sitter-wasm") as Runtime;
  initialization ??= runtime.Parser.init();
  await initialization;
  let grammar = languages.get(language);
  if (!grammar) {
    grammar = runtime.Language.load(
      require.resolve(
        `@vscode/tree-sitter-wasm/wasm/tree-sitter-${language}.wasm`,
      ),
    );
    languages.set(language, grammar);
  }
  const parser = new runtime.Parser();
  let tree: Tree | null = null;
  try {
    parser.setLanguage(await grammar);
    tree = parser.parse(source);
    if (!tree)
      throw new Error(`Tree-sitter did not produce a tree for ${file}`);
    const graph: FileGraph = {
      file,
      language,
      hash,
      hasErrors: tree.rootNode.hasError,
      symbols: [],
      imports: [],
      calls: [],
      references: [],
    };
    const declarations = new Set<number>();
    const addSymbol = (
      name: SyntaxNode,
      kind: SymbolDefinition["kind"],
      scope: string,
      declaration: SyntaxNode,
    ) => {
      declarations.add(name.id);
      const qualifiedName = scope ? `${scope}.${name.text}` : name.text;
      const outline = outlineHeader(declaration, scope);
      graph.symbols.push({
        ...location(file, name),
        name: name.text,
        qualifiedName,
        kind,
        ...(outline ? { outline } : {}),
      });
      return qualifiedName;
    };
    const addImport = (
      node: SyntaxNode,
      source: string,
      bindings: Import["bindings"],
      kind: Import["kind"],
    ) => {
      graph.imports.push({
        ...location(file, node),
        source,
        bindings,
        kind,
        target: null,
      });
    };
    const walk = (node: SyntaxNode, scope: string, caller: string | null) => {
      const python = language === "python";
      if (python && node.type === "import_statement") {
        for (const child of node.namedChildren) {
          const binding = pythonBinding(child);
          addImport(child, binding.imported, [binding], "import");
        }
        return;
      }
      if (python && node.type === "import_from_statement") {
        const module = field(node, "module_name");
        if (module) {
          const names = node.namedChildren.filter(
            (child) => child.id !== module.id,
          );
          for (const name of names)
            addImport(node, module.text, [pythonBinding(name)], "import");
        }
        return;
      }
      if (
        !python &&
        ["import_statement", "export_statement"].includes(node.type)
      ) {
        const requireClause = node.namedChildren.find(
          (child) => child.type === "import_require_clause",
        );
        if (requireClause) {
          const source = literal(field(requireClause, "source"));
          const name = requireClause.namedChildren.find(
            (child) => child.type === "identifier",
          );
          if (source !== undefined)
            addImport(
              node,
              source,
              name ? [{ imported: "*", local: name.text }] : [],
              "require",
            );
          return;
        }
        const source = literal(field(node, "source"));
        if (source !== undefined) {
          addImport(
            node,
            source,
            jsBindings(node),
            node.type === "export_statement" ? "export" : "import",
          );
          return;
        }
        if (node.type === "import_statement") return;
      }

      let childScope = scope;
      let childCaller = caller;
      const definitionKinds: Record<string, SymbolDefinition["kind"]> = {
        function_declaration: "function",
        function_signature: "function",
        generator_function_declaration: "function",
        function_expression: "function",
        generator_function: "function",
        function_definition: "function",
        class_definition: "class",
        class_declaration: "class",
        abstract_class_declaration: "class",
        method_definition: "method",
        method_signature: "method",
        interface_declaration: "interface",
        type_alias_declaration: "type",
        enum_declaration: "enum",
      };
      const kind = definitionKinds[node.type];
      const name = field(node, "name");
      if (kind && name) {
        const actualKind =
          python &&
          kind === "function" &&
          node.parent?.parent?.type === "class_definition"
            ? "method"
            : kind;
        childScope = addSymbol(name, actualKind, scope, node);
        if (actualKind === "function" || actualKind === "method")
          childCaller = childScope;
      }
      if (
        [
          "variable_declarator",
          "assignment",
          "public_field_definition",
          "field_definition",
          "property_signature",
        ].includes(node.type)
      ) {
        const pattern = field(node, python ? "left" : "name");
        const value = field(node, python ? "right" : "value");
        const callable =
          value &&
          [
            "arrow_function",
            "function_expression",
            "generator_function",
            "lambda",
          ].includes(value.type);
        for (const binding of bindingNames(pattern)) {
          const qualified = addSymbol(
            binding,
            callable ? "function" : "variable",
            scope,
            node,
          );
          if (callable) {
            childScope = qualified;
            childCaller = qualified;
          }
        }
      }
      // Parameter declarations are not references; type annotations still are.
      if (
        [
          "required_parameter",
          "optional_parameter",
          "default_parameter",
          "typed_parameter",
          "typed_default_parameter",
          "type_parameter",
        ].includes(node.type)
      ) {
        for (const binding of bindingNames(
          field(node, "pattern") ??
            field(node, "name") ??
            node.namedChildren[0] ??
            null,
        ))
          declarations.add(binding.id);
      }
      if (
        ["parameters", "formal_parameters", "lambda_parameters"].includes(
          node.type,
        )
      ) {
        for (const child of node.namedChildren)
          for (const binding of bindingNames(child))
            declarations.add(binding.id);
      }
      if (["call", "call_expression", "new_expression"].includes(node.type)) {
        const callee = field(
          node,
          node.type === "new_expression" ? "constructor" : "function",
        );
        if (callee) {
          const args = field(node, "arguments");
          const module = literal(args?.namedChildren[0] ?? null);
          if (
            ["require", "import"].includes(callee.text) &&
            module !== undefined
          ) {
            addImport(
              node,
              module,
              callee.text === "require" ? requireBindings(node) : [],
              callee.text === "require" ? "require" : "dynamic",
            );
          } else {
            const terminal =
              field(callee, "property") ?? field(callee, "attribute") ?? callee;
            graph.calls.push({
              ...location(file, callee),
              name: terminal.text,
              callee: callee.text,
              caller,
              kind: node.type === "new_expression" ? "new" : "call",
            });
          }
        }
      }
      if (
        [
          "identifier",
          "type_identifier",
          "property_identifier",
          "shorthand_property_identifier",
        ].includes(node.type) &&
        !declarations.has(node.id)
      ) {
        // Object literal keys and named Python arguments are labels, not uses.
        const parent = node.parent;
        const label =
          parent &&
          ((["pair", "pair_pattern", "property_signature"].includes(
            parent.type,
          ) &&
            (field(parent, "key") ?? field(parent, "name"))?.id === node.id) ||
            (parent.type === "keyword_argument" &&
              field(parent, "name")?.id === node.id));
        if (!label)
          graph.references.push({ ...location(file, node), name: node.text });
      }
      for (const child of node.namedChildren)
        walk(child, childScope, childCaller);
    };
    walk(tree.rootNode, "", null);
    return graph;
  } finally {
    tree?.delete();
    parser.delete();
  }
}
