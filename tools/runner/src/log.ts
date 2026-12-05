// The runner is a command-line tool: the scoreboard goes to stdout, progress lines to
// stderr (only with --verbose) so `--json` output and the table stay clean.
export type Log = (message: string, fields?: Record<string, unknown>) => void;

export function createLog(verbose: boolean, write: (line: string) => void = (l) => process.stderr.write(l)): Log {
  if (!verbose) return () => undefined;
  return (message, fields) => {
    const extra = fields && Object.keys(fields).length > 0 ? ` ${JSON.stringify(fields)}` : "";
    write(`  . ${message}${extra}\n`);
  };
}

export function out(text: string): void {
  process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}
