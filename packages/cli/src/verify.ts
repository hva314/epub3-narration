// Checks the finished file with the inspector (inspect.mjs), which reads the zip bytes itself
// instead of trusting a zip library: mimetype first and stored, audio stored, CRCs, no ZIP64,
// and the overlays' media:duration values adding up.
import { CliError } from './errors.ts';
import { main as runInspector } from './inspect.mjs';

export interface VerifyResult {
  ran: boolean;
  output: string;
}

/** Verifies `path`; throws a CliError listing every failure the inspector found. */
export function verifyEpub(path: string): VerifyResult {
  const out: string[] = [];
  const err: string[] = [];
  const code = runInspector(
    [path],
    (line: string) => out.push(line),
    (line: string) => err.push(line),
  );
  if (code !== 0) {
    const detail = [...out, ...err].join('\n').trim();
    throw new CliError(`the output did not pass the read-along check${detail ? `:\n${detail}` : ''}`);
  }
  return { ran: true, output: out.join('\n') };
}
