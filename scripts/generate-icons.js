const sharp = require('sharp');
const { default: pngToIco } = require('png-to-ico');
const fs = require('fs');
const path = require('path');

const buildDir = path.join(__dirname, '..', 'build');
const svgPath = path.join(buildDir, 'icon.svg');
const svgBuffer = fs.readFileSync(svgPath);

const sizes = [16, 32, 48, 64, 128, 256, 512];

async function main() {
  const pngBuffers = {};

  for (const size of sizes) {
    const outPath = path.join(buildDir, `icon-${size}.png`);
    const buf = await sharp(svgBuffer).resize(size, size).png().toBuffer();
    fs.writeFileSync(outPath, buf);
    pngBuffers[size] = buf;
    console.log(`✓ icon-${size}.png`);
  }

  // 512x512 main PNG (Linux / electron-builder)
  fs.copyFileSync(path.join(buildDir, 'icon-512.png'), path.join(buildDir, 'icon.png'));
  console.log('✓ icon.png (512x512)');

  // ICO with multiple sizes embedded (Windows)
  const icoBuffer = await pngToIco([16, 32, 48, 256].map(s => pngBuffers[s]));
  fs.writeFileSync(path.join(buildDir, 'icon.ico'), icoBuffer);
  console.log('✓ icon.ico (16/32/48/256)');

  // Cleanup individual size files
  for (const size of sizes) {
    fs.unlinkSync(path.join(buildDir, `icon-${size}.png`));
  }

  console.log('\nDone — build/ contains icon.svg, icon.png, icon.ico');
}

main().catch(err => { console.error(err); process.exit(1); });
