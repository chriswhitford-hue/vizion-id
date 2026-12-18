export type ScanScope = "full" | "back";

export function outcomeAfterBack(scope: ScanScope, military: boolean): {
  step: "front" | "done";
  scope: ScanScope;
  promptFront: boolean;
} {
  if (military || scope === "back") return { step: "done", scope, promptFront: false };
  return { step: "front", scope: "full", promptFront: true };
}
