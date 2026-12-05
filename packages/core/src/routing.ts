// stub until #91/#92 lands
export interface RouteStep {
  role: "plan" | "implement" | "verify";
  agent: string;
  model: string;
  effort?: string;
  reason: string;
}

export declare function routeTask(input: {
  task: string;
  available: string[];
}): {
  steps: RouteStep[];
  fallbacks: RouteStep[];
};
