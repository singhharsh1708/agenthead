export interface Value {
  amount: number;
}
export const base = 2;
export function double(value: number) {
  return value * base;
}
export class Counter {
  run() {
    return double(base);
  }
}
