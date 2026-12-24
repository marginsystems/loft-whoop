#!/usr/bin/env node
/**
 * Makes the phone copies of the loft: public/models/loft.phone.glb and public/textures/lm_*.phone.webp.
 *
 *   npm install --no-save ktx2-encoder@0.6.0 sharp@0.35.6
 *   node scripts/pack_phone_copies.mjs
 *
 * Every picture in the room keeps its size and becomes KTX2 (ETC1S), which stays packed in graphics memory at
 * 4 bits a pixel instead of 32. The baked light keeps its format and gets half the width and height, because
 * packing leaves visible blocks in its soft gradients. The shapes are copied byte for byte. The originals are
 * only read.
 */
import fs from 'node:fs';
import { encodeToKTX2 } from 'ktx2-encoder';
import sharp from 'sharp';

const ROOM = 'public/models/loft.glb';
const LIGHT = ['arch', 'furniture', 'props', 'foliage'];
const QUALITY = Number(process.env.QUALITY ?? 120);

const glb = fs.readFileSync(ROOM);
const jsonLength = glb.readUInt32LE(12);
const gltf = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8'));
const bin = glb.subarray(28 + jsonLength);
const viewBytes = (view) => bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);

// Colours are stored as sRGB. Bumps, roughness and metal are plain numbers.
const role = new Map();
const use = (info, as) => {
  if (!info) return;
  const image = gltf.textures[info.index].source;
  if (role.has(image) && role.get(image) !== as) throw new Error(`Image ${image} is both ${role.get(image)} and ${as}`);
  role.set(image, as);
};
for (const m of gltf.materials) {
  use(m.pbrMetallicRoughness?.baseColorTexture, 'colour');
  use(m.emissiveTexture, 'colour');
  use(m.normalTexture, 'bumps');
  use(m.pbrMetallicRoughness?.metallicRoughnessTexture, 'numbers');
  use(m.occlusionTexture, 'numbers');
}

/** Packed pictures are made of 4 x 4 blocks, so each side is rounded up to a multiple of four. */
const decode = async (file) => {
  const { width, height } = await sharp(file).metadata();
  const up = (n) => Math.ceil(n / 4) * 4;
  const { data, info } = await sharp(file)
    .resize(up(width), up(height), { fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width, height: info.height };
};

// The encoder reports every mipmap on the console.
const say = console.log;
console.log = () => {};
const packed = new Map();
for (const [i, image] of gltf.images.entries()) {
  const as = role.get(i) ?? 'numbers';
  packed.set(
    image.bufferView,
    await encodeToKTX2(viewBytes(gltf.bufferViews[image.bufferView]), {
      isUASTC: false,
      qualityLevel: QUALITY,
      compressionLevel: 2,
      generateMipmap: true,
      isNormalMap: as === 'bumps',
      isPerceptual: as === 'colour',
      isSetKTX2SRGBTransferFunc: as === 'colour',
      imageDecoder: decode,
    }),
  );
  image.mimeType = 'image/ktx2';
}
console.log = say;

const parts = [];
let length = 0;
gltf.bufferViews.forEach((view, i) => {
  const bytes = packed.get(i) ?? viewBytes(view);
  view.byteOffset = length;
  view.byteLength = bytes.length;
  const padded = Buffer.alloc(Math.ceil(bytes.length / 4) * 4);
  padded.set(bytes);
  parts.push(padded);
  length += padded.length;
});
gltf.buffers[0].byteLength = length;
for (const t of gltf.textures) {
  t.extensions = { ...t.extensions, KHR_texture_basisu: { source: t.source } };
  delete t.source;
}
for (const list of ['extensionsUsed', 'extensionsRequired']) gltf[list] = [...(gltf[list] ?? []), 'KHR_texture_basisu'];

const text = Buffer.from(JSON.stringify(gltf), 'utf8');
const json = Buffer.alloc(Math.ceil(text.length / 4) * 4, ' ');
text.copy(json);
const chunk = (type, size) => {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(size, 0);
  head.writeUInt32LE(type, 4);
  return head;
};
const header = Buffer.from(glb.subarray(0, 12));
header.writeUInt32LE(12 + 8 + json.length + 8 + length, 8);
const out = Buffer.concat([header, chunk(0x4e4f534a, json.length), json, chunk(0x004e4942, length), ...parts]);
fs.writeFileSync(ROOM.replace('.glb', '.phone.glb'), out);
console.log(`${ROOM} ${glb.length} -> ${out.length} bytes. Put this number in LOFT_PHONE_BYTES in src/main.ts.`);

// Light adds up as light, not as stored numbers, so the four pixels that become one are averaged in linear light.
// That is what the graphics card does for its own half-size copy, and it keeps the room as bright.
const toLight = Float64Array.from({ length: 256 }, (_, v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
const toStored = (l) => Math.round(255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055));
for (const name of LIGHT) {
  const from = `public/textures/lm_${name}.webp`;
  const { data, info } = await sharp(from).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const row = info.width * 3;
  const half = { width: info.width / 2, height: info.height / 2, channels: 3 };
  const small = Buffer.alloc(half.width * half.height * 3);
  for (let y = 0, o = 0; y < half.height; y++) {
    for (let x = 0; x < half.width; x++) {
      for (let c = 0; c < 3; c++, o++) {
        const i = 2 * y * row + 6 * x + c;
        small[o] = toStored((toLight[data[i]] + toLight[data[i + 3]] + toLight[data[i + row]] + toLight[data[i + row + 3]]) / 4);
      }
    }
  }
  const to = from.replace('.webp', '.phone.webp');
  await sharp(small, { raw: half }).webp({ quality: 95, smartSubsample: true }).toFile(to);
  console.log(`${from} ${info.width} x ${info.height} -> ${half.width} x ${half.height}, ${fs.statSync(to).size} bytes`);
}
