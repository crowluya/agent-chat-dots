import type { Outcome } from "../contracts/management/index.ts";
export class ManagementError extends Error {
  code: string;
  outcome: Outcome;
  status: number;
  constructor(
    message: string,
    code: string,
    outcome: Outcome = "not_submitted",
    status = 0,
  ) {
    super(message);
    this.code = code;
    this.outcome = outcome;
    this.status = status;
  }
}
