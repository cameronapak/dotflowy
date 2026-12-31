// Render the same loops as the browser at build time. No audio fetch or JS runtime on iOS.
import { writeFileSync } from "node:fs";
globalThis.location = { search: "" };
const { sounds } = await import("../web/modes.js");
const sampleRate = 44100;
for (const [name, sound] of Object.entries(sounds)) {
  const loop = sound.generate({
    sampleRate,
    createBuffer(count, length) {
      const channels = Array.from(
        { length: count },
        () => new Float32Array(length),
      );
      return { length, getChannelData: (i) => channels[i] };
    },
  });
  const pcm = Buffer.alloc(44 + 4 * loop.length);
  pcm.write("RIFF");
  pcm.writeUInt32LE(pcm.length - 8, 4);
  pcm.write("WAVEfmt ", 8);
  pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20);
  pcm.writeUInt16LE(2, 22);
  pcm.writeUInt32LE(sampleRate, 24);
  pcm.writeUInt32LE(4 * sampleRate, 28);
  pcm.writeUInt16LE(4, 32);
  pcm.writeUInt16LE(16, 34);
  pcm.write("data", 36);
  pcm.writeUInt32LE(pcm.length - 44, 40);
  for (let ch = 0; ch < 2; ch++) {
    const data = loop.getChannelData(ch);
    for (let i = 0; i < loop.length; i++)
      pcm.writeInt16LE(
        Math.round(data[i] * sound.level * 32767),
        44 + i * 4 + 2 * ch,
      );
  }
  writeFileSync(`Note.app/${name}.wav`, pcm);
}
