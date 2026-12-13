#!/usr/bin/env node
/**
 * Generates bespoke ElevenLabs Sound Effects for BUZZ OUT (Fly vs. Lizard).
 * Reads ELEVENLABS_API_KEY from environment (never hardcoded or committed).
 * Writes lightweight MP3s into public/audio/.
 */
import fs from 'node:fs';
import path from 'node:path';

const API_KEY = process.env.ELEVENLABS_API_KEY;
if (!API_KEY) {
  console.error('Missing ELEVENLABS_API_KEY environment variable.');
  process.exit(1);
}

const OUT_DIR = path.resolve('public/audio');
fs.mkdirSync(OUT_DIR, { recursive: true });

const SOUNDS = [
  {
    file: 'lizard_hiss.mp3',
    duration_seconds: 1.3,
    prompt_influence: 0.6,
    text: 'Sharp menacing giant gecko lizard warning hiss and dry throat rattle right before striking, crisp predatory reptile sound effect, no music',
  },
  {
    file: 'lizard_crawl.mp3',
    duration_seconds: 1.5,
    prompt_influence: 0.55,
    text: 'Quick light scaly claws of a large house lizard scurrying rapidly across hardwood floor and wooden table, crisp foley, no music',
  },
  {
    file: 'tongue_whip.mp3',
    duration_seconds: 0.8,
    prompt_influence: 0.6,
    text: 'Lightning-fast wet elastic whip snap of a giant chameleon lizard sticky tongue shooting through the air and snapping back, punchy playful cartoon-realistic sound effect',
  },
  {
    file: 'lizard_chomp.mp3',
    duration_seconds: 1.1,
    prompt_influence: 0.55,
    text: 'Big dramatic wet reptile jaw snap and gulp chomp of a lizard swallowing a bug, crisp impactful arcade sound effect, no music',
  },
  {
    file: 'fly_dash.mp3',
    duration_seconds: 0.7,
    prompt_influence: 0.55,
    text: 'Zippy agile tiny housefly high-speed burst buzz whoosh dodging quickly through the air, energetic crisp insect sound effect',
  },
  {
    file: 'snack_eat.mp3',
    duration_seconds: 0.9,
    prompt_influence: 0.5,
    text: 'Satisfying bright tiny crunchy nibble and cheerful juicy sparkle pickup chime, rewarding arcade collectible sound effect',
  },
  {
    file: 'close_call.mp3',
    duration_seconds: 1.0,
    prompt_influence: 0.55,
    text: 'Exciting tight air dodge whoosh followed by a crisp shimmering triumphant arcade ding bonus sting',
  },
  {
    file: 'window_unlock.mp3',
    duration_seconds: 1.8,
    prompt_influence: 0.55,
    text: 'Brass window latch clicking open smoothly followed by a warm rush of fresh sunlit afternoon outdoor air and distant chirping birds',
  },
  {
    file: 'escape_win.mp3',
    duration_seconds: 2.5,
    prompt_influence: 0.5,
    text: 'Joyful triumphant sunlit escape fanfare blended with cheerful outdoor summer afternoon birdsong and gentle breeze, uplifting game victory sound',
  },
  {
    file: 'ambience_loft.mp3',
    duration_seconds: 10.0,
    prompt_influence: 0.45,
    text: 'Warm quiet sunlit afternoon apartment living room ambience with very soft muffled distant songbirds outside the window, cozy natural room tone, no music',
  },
];

async function generateOne(item) {
  const outPath = path.join(OUT_DIR, item.file);
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 2000 && !process.env.FORCE_REGEN) {
    console.log(`[Skip] ${item.file} already exists`);
    return;
  }
  const res = await fetch('https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_22050_32', {
    method: 'POST',
    headers: {
      'xi-api-key': API_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      text: item.text,
      duration_seconds: item.duration_seconds,
      prompt_influence: item.prompt_influence,
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Failed ${item.file} (${res.status}): ${errText}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(outPath, buf);
  console.log(`[ElevenLabs] Generated ${item.file} (${(buf.length / 1024).toFixed(1)} KB)`);
}

async function main() {
  for (const s of SOUNDS) {
    await generateOne(s);
  }
  const totalBytes = SOUNDS.reduce((sum, s) => sum + fs.statSync(path.join(OUT_DIR, s.file)).size, 0);
  console.log(`[ElevenLabs] Done! ${SOUNDS.length} files, ${(totalBytes / 1024).toFixed(1)} KB total.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
