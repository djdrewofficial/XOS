import { coverageTools } from "./coverage";
import { officeTools } from "./office";
import { parityTools } from "./parity";
import { remainingTools } from "./remaining";
import { timeClockTools } from "./timeClock";

export const mcpTools = [
  ...officeTools,
  ...coverageTools,
  ...timeClockTools,
  ...parityTools,
  ...remainingTools,
];
