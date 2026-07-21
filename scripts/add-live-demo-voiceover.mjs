import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = process.cwd();
const outputDir = resolve(root, 'artifacts/devpost-ready');
const inputVideo = resolve(outputDir, 'Free2PA-Hello-World-live-demo.mp4');
const outputVideo = resolve(outputDir, 'Free2PA-Hello-World-live-demo-voiceover.mp4');
const audioPath = resolve(outputDir, 'Free2PA-Hello-World-live-demo-voiceover.wav');
const musicPath = process.env.FREE2PA_DEMO_MUSIC || '/Users/karenkilroy/Downloads/Touch Tone Groove-2.mp3';

const segments = [
  {
    at: 0,
    voice: 'en-US-Andrew:DragonHDLatestNeural',
    text: 'This is Free too pee ay in a Hello World agent. It brings C two P A style provenance to agent control files. Codex 5.6 and 5.5 helped build the CLI, demo, tests, packaging, and docs.',
  },
  {
    at: 12.1,
    voice: 'en-US-Andrew:DragonHDLatestNeural',
    text: 'The signed file verifies first, then returns LOAD.',
  },
  {
    at: 17.3,
    voice: 'en-US-Ava:DragonHDLatestNeural',
    text: 'What happens if I edit the agent control file?',
  },
  {
    at: 21.7,
    voice: 'en-US-Ava:DragonHDLatestNeural',
    text: 'Now I changed it, but I did not sign it.',
  },
  {
    at: 25.9,
    voice: 'en-US-Andrew:DragonHDLatestNeural',
    text: 'The verifier restores the last signed file before any agent or model can consume the unsigned edit, and reports the change.',
  },
  {
    at: 36.0,
    voice: 'en-US-Ava:DragonHDLatestNeural',
    text: 'What if I sign the changed file?',
  },
  {
    at: 39.4,
    voice: 'en-US-Andrew:DragonHDLatestNeural',
    text: 'Then it becomes the trusted version until another signed edit is in place. Separately, GPT 5.6 is integrated as a structured behavioral auditor for verified control files.',
  },
  {
    at: 50.8,
    voice: 'en-US-Ava:DragonHDLatestNeural',
    text: 'Who can sign?',
  },
  {
    at: 53.6,
    voice: 'en-US-Andrew:DragonHDLatestNeural',
    text: 'Anyone in your ad hoc trust network. You decide who you trust. GPT 5.6 can explain behavioral risk, but it cannot override the gate. Try the demo yourself at free too pee ay [break] dot org.',
  },
];

function esc(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function textToSsml(value) {
  return esc(value).replaceAll('[break]', '<break time="250ms"/>');
}

function run(command, args, options = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { stdio: options.stdio ?? 'inherit' });
    let stdout = '';
    if (child.stdout) child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.on('error', rejectRun);
    child.on('close', (code) => {
      if (code === 0) resolveRun(stdout.trim());
      else rejectRun(new Error(`${command} exited with ${code}`));
    });
  });
}

async function duration(path) {
  const value = await run('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    path,
  ], { stdio: ['ignore', 'pipe', 'inherit'] });
  return Number.parseFloat(value);
}

async function synthesizeWithAzureSpeech({ text, voice: segmentVoice, outputPath }) {
  const key = process.env.AZURE_SPEECH_KEY;
  const region = process.env.AZURE_SPEECH_REGION || process.env.AZURE_REGION;
  const endpoint = process.env.AZURE_SPEECH_ENDPOINT ||
    (region ? `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1` : null);
  const voice = process.env.AZURE_SPEECH_VOICE || segmentVoice || 'en-US-Ava:DragonHDLatestNeural';
  const style = process.env.AZURE_SPEECH_STYLE || 'friendly';
  if (!key || !endpoint) {
    throw new Error('Azure Speech narration requires AZURE_SPEECH_KEY and AZURE_SPEECH_REGION or AZURE_SPEECH_ENDPOINT.');
  }
  const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="en-US">
  <voice name="${esc(voice)}">
    <mstts:express-as style="${esc(style)}">
      <prosody rate="-5%">
        ${textToSsml(text)}
      </prosody>
    </mstts:express-as>
  </voice>
</speak>`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': key,
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'riff-24khz-16bit-mono-pcm',
      'User-Agent': 'free2pa-live-demo-voiceover',
    },
    body: ssml,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => `${response.status} ${response.statusText}`);
    throw new Error(`Azure Speech synthesis failed: ${response.status} ${response.statusText} ${detail}`.trim());
  }
  await writeFile(outputPath, Buffer.from(await response.arrayBuffer()));
}

const segmentPaths = [];
const segmentDurations = [];
for (const [index, segment] of segments.entries()) {
  const segmentPath = resolve(outputDir, `Free2PA-Hello-World-live-demo-voiceover-${String(index + 1).padStart(2, '0')}.wav`);
  await synthesizeWithAzureSpeech({ text: segment.text, voice: segment.voice, outputPath: segmentPath });
  segmentPaths.push(segmentPath);
  segmentDurations.push(await duration(segmentPath));
}

const scheduledSegments = [];
let previousEnd = 0;
const narrationGapSeconds = 0.45;
for (const [index, segment] of segments.entries()) {
  const scheduledAt = index === 0
    ? segment.at
    : Math.max(segment.at, previousEnd + narrationGapSeconds);
  scheduledSegments.push({ ...segment, at: scheduledAt });
  previousEnd = scheduledAt + segmentDurations[index];
}

const filterInputs = scheduledSegments
  .map((segment, index) => `[${index}:a]loudnorm=I=-16:TP=-2:LRA=9,afade=t=in:st=0:d=0.08,areverse,afade=t=in:st=0:d=0.08,areverse,adelay=${Math.round(segment.at * 1000)}|${Math.round(segment.at * 1000)}[a${index}]`)
  .join(';');
const mixedInputs = segments.map((_, index) => `[a${index}]`).join('');
await run('ffmpeg', [
  '-y',
  ...segmentPaths.flatMap((segmentPath) => ['-i', segmentPath]),
  '-filter_complex', `${filterInputs};${mixedInputs}amix=inputs=${segments.length}:duration=longest:dropout_transition=0,loudnorm=I=-16:TP=-2:LRA=9[aout]`,
  '-map', '[aout]',
  '-ar', '48000',
  audioPath,
]);

const [videoDuration, audioDuration] = await Promise.all([
  duration(inputVideo),
  duration(audioPath),
]);
const extraVideoSeconds = Math.max(audioDuration - videoDuration + 0.8, 0);
const videoFilter = extraVideoSeconds > 0
  ? `tpad=stop_mode=clone:stop_duration=${extraVideoSeconds.toFixed(2)},format=yuv420p`
  : 'format=yuv420p';
const finalVideoDuration = videoDuration + extraVideoSeconds;

const finalFfmpegArgs = existsSync(musicPath)
  ? (() => {
    const musicFadeStart = Math.max(finalVideoDuration - 2, 0);
    return [
      '-y',
      '-i', inputVideo,
      '-i', audioPath,
      '-stream_loop', '-1',
      '-i', musicPath,
      '-filter_complex',
      `[1:a]apad=pad_dur=${extraVideoSeconds.toFixed(3)},atrim=0:${finalVideoDuration.toFixed(3)},volume=0.82[voice];` +
        `[2:a]atrim=0:${finalVideoDuration.toFixed(3)},asetpts=PTS-STARTPTS,volume=0.08,` +
        `afade=t=in:st=0:d=1,afade=t=out:st=${musicFadeStart.toFixed(3)}:d=2[music];` +
        `[voice][music]amix=inputs=2:duration=longest:dropout_transition=0,loudnorm=I=-16:TP=-2:LRA=9[aout]`,
      '-map', '0:v',
      '-map', '[aout]',
      '-vf', videoFilter,
      '-c:v', 'libx264',
      '-preset', 'medium',
      '-crf', '18',
      '-c:a', 'aac',
      '-ar', '48000',
      '-b:a', '160k',
      '-movflags', '+faststart',
      outputVideo,
    ];
  })()
  : [
    '-y',
    '-i', inputVideo,
    '-i', audioPath,
    '-vf', videoFilter,
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '18',
    '-c:a', 'aac',
    '-ar', '48000',
    '-b:a', '160k',
    '-movflags', '+faststart',
    outputVideo,
  ];

await run('ffmpeg', finalFfmpegArgs);

const finalDuration = await duration(outputVideo);
console.log(JSON.stringify({
  inputVideo,
  outputVideo,
  audioPath,
  musicPath: existsSync(musicPath) ? musicPath : null,
  narrationSchedule: scheduledSegments.map((segment, index) => ({
    index: index + 1,
    at: Number(segment.at.toFixed(2)),
    duration: Number(segmentDurations[index].toFixed(2)),
    end: Number((segment.at + segmentDurations[index]).toFixed(2)),
  })),
  videoDuration,
  audioDuration,
  finalDuration,
}, null, 2));
