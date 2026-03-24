import { createLogger } from "../utils/logger";
import { getVideoDuration, runFfmpeg } from "../utils/ffmpeg";
import { ensureDir } from "../utils/fs";
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";
import { dirname, resolve, join } from "path";
import type { Config } from "../config";
import type { CaptionWord, CaptionGroup, CaptionOverlayProps } from "../remotion/types";
import type { Transcript, TranscriptSegment } from "../pipeline/types";

const log = createLogger("captions");
const FPS = 30;
const WORDS_PER_GROUP = 6;
const WHISPER_CLI = "whisper-cli";
const MODELS_DIR = resolve(__dirname, "../../models");

let bundlePromise: Promise<string> | null = null;

interface WhisperWord {
  word: string;
  start: number;
  end: number;
}

export class CaptionGenerator {
  async warmup(): Promise<void> {
    await this.ensureBundle();
  }

  private async ensureBundle(): Promise<string> {
    if (!bundlePromise) {
      log.info("Bundling Remotion project...");
      bundlePromise = bundle({
        entryPoint: resolve(__dirname, "../remotion/index.tsx"),
        webpackOverride: (config) => config,
      });
      const location = await bundlePromise;
      log.info(`Remotion bundle ready: ${location}`);
    }
    return bundlePromise;
  }

  async generate(desilencedClipPath: string, outputPath: string, config: Config, transcript?: Transcript, clipStart?: number, clipEnd?: number): Promise<string> {
    const serveUrl = await this.ensureBundle();
    const clipDuration = await getVideoDuration(desilencedClipPath);
    const speed = config.clipSpeed;

    const workDir = dirname(outputPath);

    let whisperWords: WhisperWord[];
    if (transcript && transcript.segments.length > 0) {
      // Use SRT transcript to estimate word timestamps
      whisperWords = this.estimateWordTimestamps(transcript.segments, clipDuration, clipStart ?? 0, clipEnd ?? clipDuration);
      log.info(`Estimated ${whisperWords.length} words from SRT transcript`);
    } else {
      // Fall back to whisper-cli
      whisperWords = await this.whisperWordTimestamps(desilencedClipPath, config, workDir);
      log.info(`Whisper extracted ${whisperWords.length} words`);
    }

    const scaled = whisperWords.map((w) => ({
      text: w.word,
      start: w.start / speed,
      end: w.end / speed,
    }));

    const framed: CaptionWord[] = scaled.map((w) => ({
      text: w.text,
      startFrame: Math.round(w.start * FPS),
      endFrame: Math.round(w.end * FPS),
    }));

    const groups = this.groupWords(framed);
    const postSpeedDuration = clipDuration / speed;
    const durationInFrames = Math.ceil(postSpeedDuration * FPS);
    const width = config.outputWidth;
    const height = config.outputHeight;

    const inputProps: CaptionOverlayProps = {
      groups,
      width,
      height,
      fps: FPS,
      durationInFrames,
    };

    ensureDir(dirname(outputPath));

    log.info(`Rendering caption overlay (${groups.length} groups, ${durationInFrames} frames)...`);

    const composition = await selectComposition({
      serveUrl,
      id: "CaptionOverlay",
      inputProps,
    });

    let lastLoggedPct = -1;
    await renderMedia({
      composition,
      serveUrl,
      codec: "vp9",
      imageFormat: "png",
      pixelFormat: "yuva420p",
      outputLocation: outputPath,
      inputProps,
      onProgress: ({ progress }) => {
        const pct = Math.floor(progress * 100);
        if (pct >= lastLoggedPct + 10) {
          lastLoggedPct = pct;
          log.info(`Caption render: ${pct}%`);
        }
      },
    });

    log.info(`Caption overlay rendered: ${outputPath}`);
    return outputPath;
  }

  private async whisperWordTimestamps(
    videoPath: string,
    config: Config,
    workDir: string,
  ): Promise<WhisperWord[]> {
    const modelPath = join(MODELS_DIR, `ggml-${config.whisperModel}.bin`);
    log.info(`Running whisper-cli word-level transcription (model: ${config.whisperModel})...`);

    const wavPath = join(workDir, "caption_audio.wav");
    await runFfmpeg(["-i", videoPath, "-ar", "16000", "-ac", "1", "-f", "wav", "-y", wavPath]);

    const jsonBase = join(workDir, "caption_words");
    const proc = Bun.spawn(
      [
        WHISPER_CLI,
        "-m",
        modelPath,
        "-f",
        wavPath,
        "-l",
        "en",
        "-oj",
        "--output-json-full",
        "-of",
        jsonBase,
        "-np",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const stderr = await new Response(proc.stderr).text();
    const exitCode = await proc.exited;

    if (exitCode !== 0) {
      throw new Error(`whisper-cli failed: ${stderr}`);
    }

    const jsonPath = `${jsonBase}.json`;
    const json = await Bun.file(jsonPath).json();
    const words: WhisperWord[] = [];

    for (const segment of json.transcription) {
      for (const token of segment.tokens) {
        const text = token.text.trim();
        if (!text || text.startsWith("[")) continue;
        if ((/^[,.\?!;:]$/.test(text) || text.startsWith("'")) && words.length > 0) {
          words[words.length - 1].word += text;
          words[words.length - 1].end = token.offsets.to / 1000;
        } else {
          words.push({
            word: text,
            start: token.offsets.from / 1000,
            end: token.offsets.to / 1000,
          });
        }
      }
    }

    return words;
  }

  /**
   * Estimate word timestamps from SRT transcript segments.
   * Divides each segment's duration equally among its words.
   * Filters segments to only those within the clip's time range and
   * adjusts timestamps to be relative to the clip start.
   */
  private estimateWordTimestamps(segments: TranscriptSegment[], _clipDuration: number, clipStart: number, clipEnd: number): WhisperWord[] {
    const words: WhisperWord[] = [];

    for (const segment of segments) {
      const text = segment.text.trim();
      if (!text) continue;

      // Skip segments that don't overlap with the clip time range
      if (segment.end < clipStart || segment.start > clipEnd) continue;

      // Split by whitespace but keep punctuation attached
      const wordTexts = text.split(/\s+/).filter(w => w.length > 0);
      if (wordTexts.length === 0) continue;

      // Clamp segment times to clip boundaries and make relative to clip start
      const segmentStart = Math.max(segment.start, clipStart) - clipStart;
      const segmentEnd = Math.min(segment.end, clipEnd) - clipStart;
      const segmentDur = segmentEnd - segmentStart;

      if (segmentDur <= 0) continue;

      // Estimate time per word (equal distribution)
      const timePerWord = segmentDur / wordTexts.length;

      for (let i = 0; i < wordTexts.length; i++) {
        words.push({
          word: wordTexts[i],
          start: segmentStart + i * timePerWord,
          end: segmentStart + (i + 1) * timePerWord,
        });
      }
    }

    return words;
  }

  private groupWords(words: CaptionWord[]): CaptionGroup[] {
    const groups: CaptionGroup[] = [];

    for (let i = 0; i < words.length; i += WORDS_PER_GROUP) {
      const chunk = words.slice(i, i + WORDS_PER_GROUP);
      groups.push({
        words: chunk,
        startFrame: chunk[0].startFrame,
        endFrame: chunk[chunk.length - 1].endFrame,
      });
    }

    return groups;
  }
}
