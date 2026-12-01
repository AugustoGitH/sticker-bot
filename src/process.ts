/** Run an external program without a shell and enforce a timeout. */
import { execFile } from 'node:child_process';

const INSTALL_COMMANDS: Record<string, string> = { 'yt-dlp': 'pipx install yt-dlp', ffmpeg: 'sudo apt install -y ffmpeg', ffprobe: 'sudo apt install -y ffmpeg' };

export function run(program: string, args: string[], timeoutMs: number, env?: NodeJS.ProcessEnv): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(program, args, { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024, env }, (error, stdout, stderr) => {
      if (!error) return resolve({ stdout, stderr });
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return reject(new Error(`${program} is not installed. Run: ${INSTALL_COMMANDS[program]}`));
      if (error.killed) return reject(new Error(`${program} timed out after (${timeoutMs / 1000} s).`));
      reject(new Error(`${program} failed: ${(stderr || error.message).trim().slice(-400)}`));
    });
  });
}
