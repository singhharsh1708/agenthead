export type ColumnType = "string" | "number" | "integer" | "boolean" | "date";

export type Schema = Readonly<Record<string, ColumnType>>;

export const schemas: Readonly<Record<string, Schema>> = {
  customer: {
    id: "integer",
    name: "string",
    email: "string",
    active: "boolean",
    since: "date",
  },
  order: {
    order_id: "integer",
    customer_id: "integer",
    total: "number",
    placed_on: "date",
    note: "string",
  },
};

export function schemaFor(name: string): Schema {
  const schema = schemas[name];
  if (!schema)
    throw new Error(
      `Unknown schema ${name}; known: ${Object.keys(schemas).join(", ")}`,
    );
  return schema;
}
