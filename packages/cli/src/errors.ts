// Errors the CLI distinguishes: a usage problem (exit 2) and a failure with a plain,
// user-facing message (exit 1). Anything else is a bug and gets a stack with --verbose.
export class UsageError extends Error {
  override name = 'UsageError';
}

export class CliError extends Error {
  override name = 'CliError';
  constructor(
    message: string,
    readonly hint?: string,
  ) {
    super(message);
  }
}
