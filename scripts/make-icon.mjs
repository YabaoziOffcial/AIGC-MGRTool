import sharp from "sharp";
import fs from "node:fs";

const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#7c5cff"/>
      <stop offset="100%" stop-color="#3ddc97"/>
    </linearGradient>
  </defs>
  <rect x="16" y="16" width="480" height="480" rx="112" fill="#0b0b10"/>
  <rect x="16" y="16" width="480" height="480" rx="112" fill="url(#g)" opacity="0.92"/>
  <rect x="88" y="88" width="336" height="336" rx="72" fill="#0b0b10" opacity="0.55"/>
  <path d="M214 186 L214 326 L338 256 Z" fill="#ffffff"/>
  <rect x="88" y="88" width="336" height="12" rx="6" fill="#ffffff" opacity="0.55"/>
</svg>`;

await sharp(Buffer.from(svg, "utf8"))
  .png({ compressionLevel: 9 })
  .toFile("desktop/icon.png");
const meta = await sharp("desktop/icon.png").metadata();
console.log("icon:", meta.width + "x" + meta.height, fs.statSync("desktop/icon.png").size + " bytes");
