import {arch} from 'node:process';

/** Windows x64 spelling of the current Node architecture, as the wasmtime wheel expects it. */
const ARCHITECTURE: Record<string, string> = { x64: 'AMD64', arm64: 'ARM64', ia32: 'x86' };

/**
 * The sandbox drivers run with an empty environment so no user variable reaches
 * the guest. One variable must survive: `wasmtime` (≥50) selects its native
 * library through `platform.machine()`, which on Windows reads
 * `PROCESSOR_ARCHITECTURE` and otherwise aborts with "unsupported architecture".
 * It is a fixed fact about the CPU, never a user secret or configuration knob.
 */
export function driverEnvironment(): Record<string, string> {
  const machine = ARCHITECTURE[arch];
  return machine ? { PROCESSOR_ARCHITECTURE: machine } : {};
}

const TAIL = 240;
/** Bounded last diagnostic line of a failed driver; guest code cannot write here. */
export function driverFailureTail(stderr: string): string {
  const last = stderr.trim().split(/\r?\n/).filter(line => line.trim()).at(-1) ?? '';
  return last.replace(/\s+/g, ' ').slice(-TAIL);
}
