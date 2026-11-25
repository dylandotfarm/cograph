/**
 * `cograph transcribe`: the words of the sound of a video or a sound file,
 * with a time for each line.
 *
 * ffmpeg makes a 16 kHz mono WAV, and whisper.cpp reads it. The agent of a
 * thread uses it to make a skill from a video that a person dropped. It runs
 * on the machine of the command, which for an agent is the server.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { die } from "./api.js";

/** The names of the whisper.cpp program. The newer builds call it whisper-cli. */
const PROGRAMS = ["whisper-cli", "whisper-cpp", "whisper.cpp"];

const INSTALL = "Install whisper.cpp (https://github.com/ggml-org/whisper.cpp) and download a model, for example ggml-base.en.bin, into ~/.cograph/whisper/. Or set COGRAPH_WHISPER to the program and COGRAPH_WHISPER_MODEL to the model.";

function onPath(name: string): boolean {
  return spawnSync(name, ["--help"], { stdio: "ignore" }).error === undefined;
}

/** The whisper.cpp program: COGRAPH_WHISPER, or the first of PROGRAMS on the PATH. */
export function whisperProgram(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.COGRAPH_WHISPER) return env.COGRAPH_WHISPER;
  return PROGRAMS.find(onPath) ?? null;
}

/** The model: --model, COGRAPH_WHISPER_MODEL, or the first .bin file in ~/.cograph/whisper/. */
export function whisperModel(flag: string | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  if (flag) return flag;
  if (env.COGRAPH_WHISPER_MODEL) return env.COGRAPH_WHISPER_MODEL;
  const dir = join(env.COGRAPH_HOME ?? join(env.HOME ?? "", ".cograph"), "whisper");
  const bin = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".bin")).sort()[0] : undefined;
  return bin ? join(dir, bin) : null;
}

export function cmdTranscribe(file: string | undefined, out: string | undefined, model: string | undefined): number {
  if (!file) die("usage: cograph transcribe <video or sound file> [-o out.txt] [--model <ggml model>]");
  if (!existsSync(file)) die(`no file ${file}`);
  const program = whisperProgram();
  if (!program) die(`this machine has no speech-to-text program. ${INSTALL}`);
  const m = whisperModel(model);
  if (!m || !existsSync(m)) die(`no whisper model${m ? ` at ${m}` : ""}. ${INSTALL}`);
  const tmp = mkdtempSync(join(tmpdir(), "cograph-transcribe-"));
  try {
    const wav = join(tmp, "sound.wav");
    const ff = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", file, "-vn", "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav], { encoding: "utf8" });
    if (ff.error) die("transcribe needs ffmpeg on the PATH");
    if (ff.status !== 0) die(`ffmpeg could not read the sound of ${file}: ${ff.stderr.trim().slice(0, 500)}`);
    const w = spawnSync(program, ["-m", m, "-f", wav, "-np"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (w.error) die(`cannot start ${program}: ${w.error.message}`);
    if (w.status !== 0) die(`${program} failed: ${(w.stderr || w.stdout).trim().slice(0, 500)}`);
    const text = w.stdout.trim();
    if (out) {
      writeFileSync(out, text + "\n");
      console.log(out);
    } else console.log(text || "(no words in the sound)");
    return 0;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
