# jiang-clips

Automated short-form clip extraction pipeline for YouTube videos and local video files using AI.

## Prerequisites

- **Runtime**: Bun
- **FFmpeg**: Required for video processing
- **Google Gemini API Key**: Required for AI content generation

## Setup

```bash
# Install dependencies
bun install

# Set environment variables (copy from .env.example)
cp .env.example .env
# Edit .env and add your GEMINI_API_KEY
```

## Usage

### YouTube Videos

```bash
# Run the pipeline on a single video
bun run src/index.ts pipeline <youtube-url>

# Batch process a channel
bun run src/index.ts batch <channel-url>

# Resume a previous run
bun run src/index.ts resume <run-id>

# Check status
bun run src/index.ts status [run-id]

# Clean up a run
bun run src/index.ts clean <run-id>
```

### Local Video Files

```bash
# Process a local video file (auto-generates transcript via Whisper)
bun run src/index.ts local path/to/video.mp4

# Process with a pre-provided SRT file (faster, no transcription needed)
bun run src/index.ts local path/to/video.mp4 --srt path/to/subtitles.srt
```

## Configuration

Environment variables (all optional with defaults):

| Variable | Default | Description |
|----------|---------|-------------|
| `GEMINI_API_KEY` | (required) | Google Gemini API key |
| `WHISPER_MODEL` | `base` | Whisper model size (tiny\|base\|small\|medium\|large) |
| `MAX_PARALLEL_CLIPS` | `3` | Max parallel clip processing (1-10) |
| `MAX_CLIPS` | `0` | Maximum number of clips to generate (0 = unlimited) |
| `SILENCE_THRESHOLD_DB` | `-35` | Silence detection threshold |
| `OUTPUT_WIDTH` | `1080` | Output video width |
| `OUTPUT_HEIGHT` | `1920` | Output video height |
| `CLIP_SPEED` | `1.2` | Playback speed of clips (1.0-2.0) |
| `PREFER_YOUTUBE_TRANScripts` | `true` | Prefer YouTube transcripts over Whisper |

Example to limit to 2 clips:
```bash
MAX_CLIPS=2 bun run src/index.ts local video.mp4 --srt subtitles.srt
```

## Testing

```bash
bun test                     # All tests
bun test tests/utils         # Single test directory
bun test tests/utils/fs.test.ts  # Single test file
```

## Linting & Formatting

```bash
oxlint                       # Lint src/ and tests/
oxfmt --write src tests      # Format and write changes
oxfmt --check src tests      # Check formatting without writing
```

## Project Structure

```
src/
├── index.ts          # CLI entry point
├── config.ts         # Configuration schema
├── pipeline/         # Pipeline orchestration
├── modules/          # Processing modules
├── utils/            # Utilities
└── remotion/         # Video rendering

tests/
├── pipeline/
├── modules/
└── utils/
```

## Features

- **AI-Powered Clip Detection**: Uses Gemini to identify viral-worthy segments from transcripts
- **Silence Removal**: Automatically removes silent sections from clips
- **Animated Captions**: Renders beautiful animated caption overlays using Remotion
- **Vertical Format**: Outputs 1080x1920 vertical videos optimized for TikTok/Shorts
- **Checkpoint System**: Resume interrupted pipelines from any stage
- **Local File Support**: Process local video files with optional SRT subtitles