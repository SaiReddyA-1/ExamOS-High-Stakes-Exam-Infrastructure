/** A business rule refused the input. Routes map `code` to an HTTP status; consumers and jobs treat it as permanent. */
export class RuleError extends Error {
  override name = "RuleError";
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}
