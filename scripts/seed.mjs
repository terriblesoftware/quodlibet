#!/usr/bin/env node
// Fills a vault with example ideas, through the normal HTTP API.
//
//   just seed <username>            # ~150 ideas into a running server (asks for the password)
//   just seed-remove <username>     # moves every idea tagged `example` to the trash
//
// Options: --url http://127.0.0.1:7878  --count 150  --seed 1  --remove
// The password comes from QL_PASSWORD, or is asked for on the terminal (input hidden).
//
// Everything is generated locally and deterministically (same --seed, same ideas): text from
// phrase banks, abstract images encoded as PNG here, short synthesized audio as WAV (with the
// waveform peaks the web client would compute), and a few video clips via ffmpeg if present.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { crc32, deflateSync } from "node:zlib";

// ── Arguments ───────────────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const username = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
const BASE = flag("url", "http://127.0.0.1:7878").replace(/\/$/, "");
const COUNT = Number(flag("count", "150"));
const SEED = Number(flag("seed", "1"));
const REMOVE = args.includes("--remove");
const MARKER_TAG = "example";

if (!username) {
  console.error("usage: seed.mjs <username> [--url URL] [--count N] [--seed N] [--remove]");
  process.exit(2);
}

// ── Deterministic randomness ─────────────────────────────────────────────────────────────

function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(SEED);
const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
const chance = (p) => rand() < p;
const sample = (xs, n) => {
  const pool = [...xs];
  const out = [];
  while (out.length < n && pool.length) out.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
  return out;
};

// ── Text ─────────────────────────────────────────────────────────────────────────────────

const ONE_LINERS = [
  "hm.",
  "what if the chorus came first",
  "everything at half speed",
  "too busy. strip it back.",
  "that chord from the elevator",
  "the bridge needs a reason to exist",
  "kick only on 1 and the and of 3",
  "write it in 6/8 instead",
  "remember the reverb tail on the snare from the demo",
  "steal the drum fill from track 4",
  "a song that never resolves",
  "tape stop into silence",
  "less snare",
  "minor 9ths everywhere",
  "record the radiator",
  "sounds like a lighthouse",
  "slower. sadder. louder.",
  "pedal tone under everything",
  "call and response with the backing vocals",
  "the second verse should be a whisper",
];

const LYRICS = [
  "streetlights hum in a key I can't sing",
  "we left the windows open for the rain",
  "you count the stairs like they owe you something",
  "half a city asleep in my coat pocket",
  "the radio knows a version of us",
  "salt on the glass, salt on the tongue",
  "every train is late in the right direction",
  "paper birds on the fire escape",
  "I keep your voice in the answering machine",
  "the tide pulls the same old letters home",
  "neon in the puddles, nothing in the forecast",
  "say it slower so I can hear the weather",
];

const CHORDS = [
  "Am – F – C – G",
  "Dm7 – G7 – Cmaj7 – A7",
  "Em – C – G – D",
  "Fmaj7 – Em7 – Dm7 – Cmaj7",
  "Bbmaj7 – Am7 – Gm7 – C7sus4",
  "C – E7 – Am – F – Fm",
  "Ebmaj9 – Dm7b5 – G7alt – Cm9",
  "F#m – D – A – E",
];

const NOTES = [
  "Keep the hi-hats dry and let the room mic do the work.",
  "The bass should follow the kick in the verse and break free in the chorus.",
  "Try a tape saturation on the master bus, but gently. It sounded thin yesterday.",
  "Pan the two guitars hard and leave the middle for the voice.",
  "The intro is too long by about eight bars.",
  "Sidechain the pad to the kick so it breathes.",
  "Re-record the vocal with the mic further away, it's too close and too polite.",
  "The synth lead fights the vocal around 2 kHz. Cut one of them.",
  "Field recording from the train station could sit under the bridge.",
  "Double the melody an octave down on the piano for the last chorus.",
  "Make the drop smaller, not bigger. Surprise by subtraction.",
  "There's a nice accident at 1:42 where the delay feeds back. Keep it.",
];

const VISUAL = [
  "Cover idea: a single orange square on off-white paper.",
  "Poster with the lyrics set very small in the bottom corner.",
  "Photograph the rehearsal room at night, long exposure.",
  "Colors for the album: rust, slate, a little bit of pink.",
  "Hand-drawn tracklist, scanned at a slight angle.",
  "Video: one take, the camera slowly drifting away from the band.",
];

const TODOS = [
  "bounce stems",
  "ask about the bass amp",
  "fix the click in the vocal take at 0:37",
  "tune the snare",
  "send rough mix",
  "rewrite verse 2",
  "find a better kick sample",
  "label the tapes",
  "book the room for Thursday",
  "try the capo on 3",
];

const HEADINGS = ["Bridge idea", "Live set", "Next session", "Album order", "Sound palette", "Arrangement", "Story", "Rough mix notes"];

function paragraph() {
  return sample(pick([NOTES, NOTES, VISUAL]), int(1, 3)).join(" ");
}

function textBlock() {
  switch (int(0, 8)) {
    case 0:
      return pick(ONE_LINERS);
    case 1:
      return sample(LYRICS, int(2, 4)).join("\n");
    case 2:
      return `**${pick(CHORDS)}**${chance(0.5) ? `\n\nthen ${pick(CHORDS)} for the chorus` : ""}`;
    case 3:
      return paragraph();
    case 4:
      return sample(TODOS, int(2, 5))
        .map((t) => `- ${t}`)
        .join("\n");
    case 5:
      return `## ${pick(HEADINGS)}\n\n${paragraph()}`;
    case 6:
      return `> ${pick(LYRICS)}\n\n${pick(ONE_LINERS)}`;
    case 7:
      return `# ${pick(HEADINGS)}\n\n${paragraph()}\n\n${sample(TODOS, int(2, 4))
        .map((t, i) => `${i + 1}. ${t}`)
        .join("\n")}\n\n${paragraph()}`;
    default:
      return `${pick(ONE_LINERS)}. ${paragraph()}`;
  }
}

// ── Images: procedural abstract pictures, encoded as PNG ────────────────────────────────

function png(width, height, rgb) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    rgb.copy(raw, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const PALETTES = [
  [[232, 93, 4], [250, 240, 228], [33, 37, 41]],
  [[38, 70, 83], [42, 157, 143], [233, 196, 106], [244, 162, 97]],
  [[20, 20, 20], [240, 240, 235]],
  [[94, 80, 63], [234, 224, 213], [198, 172, 143], [34, 51, 59]],
  [[255, 190, 11], [251, 86, 7], [255, 0, 110], [131, 56, 236], [58, 134, 255]],
  [[13, 27, 42], [27, 38, 59], [65, 90, 119], [119, 141, 169], [224, 225, 221]],
  [[204, 213, 174], [233, 237, 201], [254, 250, 224], [212, 163, 115]],
];

function image() {
  const [aw, ah] = pick([[4, 3], [3, 4], [1, 1], [16, 9], [2, 3], [3, 2]]);
  const width = 480;
  const height = Math.round((width * ah) / aw);
  const pal = pick(PALETTES);
  const rgb = Buffer.alloc(width * height * 3);
  const set = (x, y, c) => {
    const i = (y * width + x) * 3;
    rgb[i] = c[0];
    rgb[i + 1] = c[1];
    rgb[i + 2] = c[2];
  };
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
  const style = int(0, 4);
  const circles = Array.from({ length: int(3, 9) }, () => ({
    x: rand() * width,
    y: rand() * height,
    r: 20 + rand() * width * 0.35,
    c: pick(pal),
  }));
  const freq = 2 + rand() * 10;
  const angle = rand() * Math.PI;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let c;
      if (style === 0) {
        // Gradient with soft circles.
        c = mix(pal[0], pal[pal.length - 1], (x / width + y / height) / 2);
        for (const k of circles) if ((x - k.x) ** 2 + (y - k.y) ** 2 < k.r ** 2) c = mix(c, k.c, 0.75);
      } else if (style === 1) {
        // Stripes at an angle.
        const t = (x * Math.cos(angle) + y * Math.sin(angle)) / width;
        c = pal[Math.floor(((t * freq) % 1 + 1) % 1 * pal.length)];
      } else if (style === 2) {
        // Interference rings.
        const d = Math.hypot(x - width / 2, y - height / 2) / width;
        const v = (Math.sin(d * freq * 12) + Math.sin((x / width) * freq * 3)) / 4 + 0.5;
        c = mix(pal[0], pal[1 % pal.length], v);
      } else if (style === 3) {
        // Big flat shapes on paper.
        c = pal[pal.length - 1];
        for (const k of circles.slice(0, 3)) {
          if (Math.abs(x - k.x) < k.r * 0.8 && Math.abs(y - k.y) < k.r * 0.5) c = k.c;
        }
      } else {
        // Grainy horizon.
        const horizon = height * (0.45 + 0.1 * Math.sin(x / 60));
        const base = y < horizon ? mix(pal[0], pal[1 % pal.length], y / horizon) : mix(pal[2 % pal.length], pal[0], (y - horizon) / (height - horizon));
        const n = (rand() - 0.5) * 24;
        c = base.map((v) => Math.max(0, Math.min(255, v + n)));
      }
      set(x, y, c);
    }
  }
  return { bytes: png(width, height, rgb), mime: "image/png", width, height };
}

// ── Audio: short synthesized clips as WAV, with waveform peaks ──────────────────────────

const RATE = 22050;
const SCALES = [
  [0, 2, 3, 5, 7, 8, 10],
  [0, 2, 4, 7, 9],
  [0, 3, 5, 7, 10],
  [0, 2, 4, 5, 7, 9, 11],
];

function audio() {
  const seconds = int(3, 14);
  const n = seconds * RATE;
  const samples = new Float32Array(n);
  const root = 110 * 2 ** (int(0, 11) / 12);
  const scale = pick(SCALES);
  const bpm = int(70, 140);
  const step = (60 / bpm / 2) * RATE;
  const kind = int(0, 2);
  for (let s = 0; s * step < n; s++) {
    const start = Math.floor(s * step);
    if (kind !== 1 || chance(0.8)) {
      const degree = pick(scale) + 12 * int(0, 1);
      const f = root * 2 ** (degree / 12) * (kind === 2 ? 0.5 : 1);
      const len = Math.min(n - start, Math.floor(step * int(1, 3)));
      for (let i = 0; i < len; i++) {
        const t = i / RATE;
        const env = Math.min(1, i / 200) * Math.exp(-t * (kind === 2 ? 2 : 4));
        samples[start + i] += 0.35 * env * (Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(4 * Math.PI * f * t));
      }
    }
    if (kind === 1 || (kind === 0 && s % 4 === 0)) {
      // Kick-ish thump and noisy hat.
      for (let i = 0; i < Math.min(n - start, 4000); i++) {
        const t = i / RATE;
        samples[start + i] += 0.6 * Math.exp(-t * 30) * Math.sin(2 * Math.PI * (50 + 80 * Math.exp(-t * 40)) * t);
      }
    }
    if (kind === 1 && s % 2 === 1) {
      for (let i = 0; i < Math.min(n - start, 1500); i++) samples[start + i] += 0.12 * (rand() * 2 - 1) * Math.exp(-i / 300);
    }
  }
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  const gain = peak > 0 ? 0.9 / peak : 1;

  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i] * gain)) * 32767), i * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);

  // Same format as web/src/media/peaks.ts: max |sample| per bucket, scaled to 0..=255.
  const buckets = 1200;
  const peaks = Buffer.alloc(buckets);
  const per = n / buckets;
  for (let b = 0; b < buckets; b++) {
    let m = 0;
    for (let i = Math.floor(b * per); i < Math.floor((b + 1) * per); i++) m = Math.max(m, Math.abs(samples[i] * gain));
    peaks[b] = Math.min(255, Math.round(m * 255));
  }
  return { bytes: Buffer.concat([header, data]), mime: "audio/wav", durationMs: seconds * 1000, peaks };
}

// ── Video: a few clips from ffmpeg's built-in sources, if ffmpeg is available ───────────

function videos() {
  const dir = mkdtempSync(join(tmpdir(), "ql-seed-"));
  const sources = [
    ["mandelbrot=size=320x240:rate=25", 320, 240],
    ["life=size=320x320:mold=10:rate=12:ratio=0.3:death_color=#1b263b:life_color=#e0e1dd", 320, 320],
    ["testsrc2=size=360x240:rate=25", 360, 240],
    ["cellauto=size=240x320:rule=110:rate=25", 240, 320],
  ];
  const out = [];
  try {
    for (const [i, [src, w, h]] of sources.entries()) {
      const file = join(dir, `v${i}.webm`);
      const poster = join(dir, `v${i}.png`);
      const seconds = 4;
      execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", src, "-t", String(seconds), "-pix_fmt", "yuv420p", "-c:v", "libvpx-vp9", "-b:v", "300k", file]);
      execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", file, "-frames:v", "1", poster]);
      out.push({ bytes: readFileSync(file), poster: readFileSync(poster), mime: "video/webm", width: w, height: h, durationMs: seconds * 1000 });
    }
  } catch (e) {
    console.warn(`(skipping video: ${e instanceof Error ? e.message.split("\n")[0] : e})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return out;
}

// ── Files: a few attachments, previewable text and one binary ──────────────────────────

function files() {
  const lyricSheet = [
    "VERSE 1",
    ...sample(LYRICS, 4),
    "",
    "CHORUS",
    ...sample(LYRICS, 2),
    ...sample(LYRICS, 2),
    "",
    "VERSE 2",
    ...sample(LYRICS, 4),
  ].join("\n");
  const setlist = ["#,title,key,bpm", ...Array.from({ length: 9 }, (_, i) => `${i + 1},${pick(LYRICS).split(" ").slice(0, 3).join(" ")},${pick(["Am", "C", "F#m", "Eb", "Dm"])},${int(70, 140)}`)].join("\n");
  const patch = JSON.stringify(
    { name: "glass pad", oscillators: [{ wave: "saw", detune: 7 }, { wave: "sine", octave: -1 }], filter: { cutoff: 1800, resonance: 0.3 }, envelope: { attack: 1.2, decay: 0.4, sustain: 0.8, release: 3.5 } },
    null,
    2,
  );
  // A tiny standard MIDI file: header plus one track with a few notes. Not text, so no preview.
  const notes = [60, 63, 67, 70].flatMap((n) => [0x00, 0x90, n, 0x60, 0x60, 0x80, n, 0x00]);
  const track = Buffer.from([...notes, 0x00, 0xff, 0x2f, 0x00]);
  const midi = Buffer.concat([
    Buffer.from("MThd"), Buffer.from([0, 0, 0, 6, 0, 0, 0, 1, 0, 96]),
    Buffer.from("MTrk"), Buffer.from([0, 0, 0, track.length]), track,
  ]);
  return [
    { name: "lyrics (draft 3).txt", mime: "text/plain", bytes: Buffer.from(lyricSheet) },
    { name: "setlist.csv", mime: "text/csv", bytes: Buffer.from(setlist) },
    { name: "glass-pad.json", mime: "application/json", bytes: Buffer.from(patch) },
    { name: "hook idea.mid", mime: "audio/midi", bytes: midi },
  ];
}

// ── HTTP ─────────────────────────────────────────────────────────────────────────────────

let cookie = "";
let vault = "";

async function api(method, path, body, contentType = "application/json") {
  const res = await fetch(`${BASE}/api/v1${path}`, {
    method,
    headers: { cookie, ...(body !== undefined ? { "content-type": contentType } : {}) },
    body: body === undefined ? undefined : contentType === "application/json" ? JSON.stringify(body) : body,
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

const upload = async (bytes, mime) => (await api("POST", `/vaults/${vault}/blobs`, bytes, mime)).hash;

async function askPassword() {
  if (process.env.QL_PASSWORD) return process.env.QL_PASSWORD;
  if (!process.stdin.isTTY) {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    return Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = (s) => {
    if (s.includes("Password")) process.stdout.write(s);
  };
  const answer = await new Promise((r) => rl.question(`Password for ${username}: `, r));
  rl.close();
  process.stdout.write("\n");
  return answer;
}

async function login() {
  const res = await fetch(`${BASE}/api/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password: await askPassword() }),
  });
  if (!res.ok) throw new Error(`login failed (${res.status}): is the server running at ${BASE}, and the password right?`);
  cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  vault = (await res.json()).vaults[0].id;
}

// ── Main ─────────────────────────────────────────────────────────────────────────────────

const TAGS = ["melody", "chords", "lyrics", "drums", "bass", "synth", "texture", "sample", "mix", "arrangement", "visual", "cover-art", "video", "live", "field-recording", "wip", "done", "someday", "favorite"];

async function remove() {
  let removed = 0;
  for (;;) {
    const page = await api("GET", `/vaults/${vault}/ideas?q=${MARKER_TAG}&limit=200`);
    if (page.items.length === 0) break;
    for (const idea of page.items) {
      await api("DELETE", `/vaults/${vault}/ideas/${idea.id}`);
      removed++;
    }
  }
  console.log(`moved ${removed} example ideas to the trash`);
}

async function seed() {
  process.stdout.write("generating and uploading media… ");
  const images = [];
  for (let i = 0; i < 36; i++) {
    const img = image();
    images.push({ kind: "image", blob: await upload(img.bytes, img.mime), width: img.width, height: img.height });
  }
  const clips = [];
  for (let i = 0; i < 18; i++) {
    const a = audio();
    clips.push({ kind: "audio", blob: await upload(a.bytes, a.mime), duration_ms: a.durationMs, peaks: await upload(a.peaks, "application/octet-stream") });
  }
  const films = [];
  for (const v of videos()) {
    films.push({ kind: "video", blob: await upload(v.bytes, v.mime), duration_ms: v.durationMs, width: v.width, height: v.height, poster: await upload(v.poster, "image/png") });
  }
  const attachments = [];
  for (const f of files()) {
    // Like the web client: files are stored as opaque bytes, their type lives in the block.
    const blob = await upload(f.bytes, "application/octet-stream");
    attachments.push({ kind: "file", blob, name: f.name, mime: f.mime, size: f.bytes.length });
  }
  console.log(`${images.length} images, ${clips.length} audio clips, ${films.length} videos, ${attachments.length} files`);

  const text = (markdown) => ({ kind: "text", markdown });
  for (let i = 0; i < COUNT; i++) {
    const blocks = [];
    const shape = int(0, 10);
    if (shape <= 2) blocks.push(text(textBlock())); // text only
    else if (shape === 3) blocks.push(pick(images)); // a lone image
    else if (shape === 4) blocks.push(pick(clips)); // a lone voice memo
    else if (shape === 5) blocks.push(text(pick(ONE_LINERS)), pick(clips));
    else if (shape === 6) blocks.push(pick(images), text(pick([...VISUAL, ...ONE_LINERS])));
    else if (shape === 7 && films.length) blocks.push(text(pick(VISUAL)), pick(films));
    else if (shape === 10) blocks.push(text(pick([...ONE_LINERS, ...NOTES])), pick(attachments));
    else if (shape === 8) blocks.push(text(textBlock()), ...sample(clips, int(1, 3)), text(pick(NOTES)));
    else blocks.push(text(textBlock()), pick(images), text(textBlock()), ...(chance(0.5) ? [pick(clips)] : []));
    const tags = [MARKER_TAG, ...sample(TAGS, int(0, 3))];
    await api("POST", `/vaults/${vault}/ideas`, { tags, blocks });
    if ((i + 1) % 25 === 0) console.log(`  ${i + 1}/${COUNT} ideas`);
  }
  console.log(`done: ${COUNT} example ideas, all tagged "${MARKER_TAG}" (remove them with: just seed-remove ${username})`);
}

try {
  await login();
  await (REMOVE ? remove() : seed());
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
