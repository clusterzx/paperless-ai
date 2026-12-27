/**
 * Every size of the logo from its two sources, src/web/public/logo.svg and favicon.svg (the logo
 * without the folded corner, for browser tabs). Run after a change of one of them:
 *
 *   node scripts/icons.mjs
 */
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import sharp from 'sharp';

const PUBLIC = 'src/web/public';
/** The violet of the dark theme: the one of the logo is too dark on black (contrast 3:1). */
const DARK = '#8f7dff';
const logo = fs.readFileSync(`${PUBLIC}/logo.svg`, 'utf8');
const favicon = fs.readFileSync(`${PUBLIC}/favicon.svg`, 'utf8');
/** Without the margin around it. */
const tight = logo.replace(/viewBox="[^"]*"/, 'viewBox="237 236 781 781"');

const png = (svg, size) => sharp(Buffer.from(svg), { density: 300 }).resize(size, size).png({ compressionLevel: 9 });
/** On white, for places that show no transparency; `inner`: the size of the logo in it. */
const onWhite = async (size, inner) =>
  sharp({ create: { width: size, height: size, channels: 4, background: '#ffffff' } })
    .composite([{ input: await png(tight, inner).toBuffer() }])
    .png({ compressionLevel: 9 });

/** An .ico file holding PNG images. */
async function ico(sizes) {
  const images = await Promise.all(sizes.map((s) => png(favicon, s).toBuffer()));
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  images.forEach((image, i) => {
    const at = 6 + 16 * i;
    head.writeUInt8(sizes[i], at);
    head.writeUInt8(sizes[i], at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(image.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += image.length;
  });
  return Buffer.concat([head, ...images]);
}

await png(tight, 256).toFile(`${PUBLIC}/logo.png`);
await png(logo, 192).toFile(`${PUBLIC}/icon-192.png`);
await png(logo, 512).toFile(`${PUBLIC}/icon-512.png`);
// Android cuts these to a circle or another shape: the logo within the middle 80 %.
await (await onWhite(512, 300)).toFile(`${PUBLIC}/icon-maskable-512.png`);
await (await onWhite(180, 132)).toFile(`${PUBLIC}/apple-touch-icon.png`);
await png(tight, 128).toFile('icon.png');
await sharp(await png(tight, 128).toBuffer())
  .webp({ lossless: true })
  .toFile('icon.webp');
fs.writeFileSync(`${PUBLIC}/favicon.ico`, await ico([16, 32, 48]));
// The project page follows the colours of the system.
fs.copyFileSync(`${PUBLIC}/logo.png`, 'docs/logo.png');
fs.copyFileSync(`${PUBLIC}/favicon.ico`, 'docs/favicon.ico');
fs.copyFileSync(`${PUBLIC}/favicon.svg`, 'docs/favicon.svg');
fs.writeFileSync(
  'docs/logo.svg',
  tight.replace(
    '<g fill="#6035ed">',
    `<style>g { fill: #6035ed } @media (prefers-color-scheme: dark) { g { fill: ${DARK} } }</style>\n  <g>`,
  ),
);
