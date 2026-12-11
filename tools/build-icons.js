'use strict';
// Makes ModRewind's icon and README logo files from the logo SVGs (the design side's source files), which stay the
// source of truth: nothing here is redrawn. Run again only when those SVGs change.
//
//   npm i --no-save @resvg/resvg-js opentype.js     (one time, in this folder or any folder Node can find them from)
//   node tools/build-icons.js
//
// Writes:
//   web/public/icons/   modrewind.svg, modrewind.ico (16 24 32 48 64 256), modrewind-16/32/192/512.png,
//                       apple-touch-icon.png (180)
//   docs/images/        modrewind-logo.svg (words turned into outlines), modrewind-logo.png (1200 px, transparent)
//
// The logo's words use Segoe UI Semibold (C:\Windows\Fonts\seguisb.ttf), the font the design SVG names.

const fs = require('fs');
const path = require('path');
const { Resvg } = require('@resvg/resvg-js');
const opentype = require('opentype.js');

const root = path.join(__dirname, '..');
const src = path.join(root, 'design', 'logo', 'modrewind');
const iconsOut = path.join(root, 'web', 'public', 'icons');
const imagesOut = path.join(root, 'docs', 'images');
fs.mkdirSync(iconsOut, { recursive: true });
fs.mkdirSync(imagesOut, { recursive: true });

const iconSvg = fs.readFileSync(path.join(src, 'modrewind-icon.svg'), 'utf8');
const png = (svg, width) => new Resvg(svg, { fitTo: { mode: 'width', value: width }, background: 'rgba(0,0,0,0)' })
    .render().asPng();

// Icon PNGs and the SVG itself.
fs.writeFileSync(path.join(iconsOut, 'modrewind.svg'), iconSvg);
for (const s of [16, 32, 192, 512]) fs.writeFileSync(path.join(iconsOut, `modrewind-${s}.png`), png(iconSvg, s));
fs.writeFileSync(path.join(iconsOut, 'apple-touch-icon.png'), png(iconSvg, 180));

// The .ico: one PNG image per size (Windows Vista and later read PNG entries).
const sizes = [16, 24, 32, 48, 64, 256];
const images = sizes.map((s) => png(iconSvg, s));
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
sizes.forEach((s, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(s >= 256 ? 0 : s, e); header.writeUInt8(s >= 256 ? 0 : s, e + 1);
    header.writeUInt8(0, e + 2); header.writeUInt8(0, e + 3);
    header.writeUInt16LE(1, e + 4); header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(images[i].length, e + 8); header.writeUInt32LE(offset, e + 12);
    offset += images[i].length;
});
fs.writeFileSync(path.join(iconsOut, 'modrewind.ico'), Buffer.concat([header, ...images]));

// The README logo: the same SVG with its <text> swapped for outlined paths, so it looks the same on any PC.
const logoSvg = fs.readFileSync(path.join(src, 'modrewind-logo.svg'), 'utf8');
const fontFile = fs.readFileSync('C:\\Windows\\Fonts\\seguisb.ttf');
const font = opentype.parse(fontFile.buffer.slice(fontFile.byteOffset, fontFile.byteOffset + fontFile.length));
const m = logoSvg.match(/<text x="([\d.]+)" y="([\d.]+)"[^>]*font-size="([\d.]+)"[^>]*>([\s\S]*?)<\/text>/);
if (!m) throw new Error('The logo SVG has no <text> element in the expected shape.');
let x = Number(m[1]);
const y = Number(m[2]);
const size = Number(m[3]);
const parts = [...m[4].matchAll(/<tspan fill="([^"]+)">([^<]*)<\/tspan>/g)];
const paths = parts.map(([, fill, words]) => {
    const d = font.getPath(words, x, y, size).toPathData(2);
    x += font.getAdvanceWidth(words, size);
    return `<path fill="${fill}" d="${d}"/>`;
}).join('\n  ');
const outlined = logoSvg.replace(m[0], paths);
fs.writeFileSync(path.join(imagesOut, 'modrewind-logo.svg'), outlined);
fs.writeFileSync(path.join(imagesOut, 'modrewind-logo.png'), png(outlined, 1200));

console.log('Icons written to', iconsOut, 'and logo to', imagesOut);
