export type Operator = "equals" | "in" | "startsWith" | "semverAtLeast";

export interface Rule {
  attribute: string;
  op: Operator;
  values: string[];
  serve: boolean;
}

export interface Flag {
  key: string;
  enabled: boolean;
  /** Percentage of users, 0 to 100, who get the flag when no rule matches. */
  rollout: number;
  allowUsers?: string[];
  denyUsers?: string[];
  rules?: Rule[];
}

export interface Context {
  userId: string;
  attributes?: Record<string, string>;
}
