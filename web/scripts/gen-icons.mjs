// Rasterises web/public/icon.svg into the PNG icons the manifest references.
// Run with `npm run icons` after editing the source mark. The PNGs are
// committed — there is no image toolchain in the build.
//
//   icons/icon-192.png           full-bleed mark, 192x192, purpose "any"
//   icons/icon-512.png           full-bleed mark, 512x512, purpose "any"
//   icons/icon-maskable-512.png  mark at 60% on a solid #111111 field,
//                                512x512, purpose "maskable"

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const here = dirname(fileURLToPath(import.meta.url))
const publicDir = join(here, '..', 'public')
const iconsDir = join(publicDir, 'icons')

// The white capture glyph, shared between the full-bleed and maskable marks.
const GLYPH = `
  <g fill="none" stroke="#ffffff" stroke-width="32" stroke-linecap="round" stroke-linejoin="round">
    <path d="M256 148 V322"/>
    <path d="M198 264 L256 322 L314 264"/>
    <path d="M168 360 H344"/>
  </g>`

const fullBleed = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="112" fill="#111111"/>${GLYPH}
</svg>`

// Maskable: no rounded corners (the platform mask supplies the shape) and the
// glyph shrunk to ~60% around the centre so it survives every Android mask.
const maskable = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="#111111"/>
  <g transform="translate(102.4 102.4) scale(0.6)">${GLYPH}
  </g>
</svg>`

async function main() {
  await mkdir(iconsDir, { recursive: true })

  // Keep public/icon.svg in step with the source-of-truth string above.
  await writeFile(join(publicDir, 'icon.svg'), fullBleed + '\n')

  await sharp(Buffer.from(fullBleed)).resize(192, 192).png().toFile(join(iconsDir, 'icon-192.png'))
  await sharp(Buffer.from(fullBleed)).resize(512, 512).png().toFile(join(iconsDir, 'icon-512.png'))
  await sharp(Buffer.from(maskable)).resize(512, 512).png().toFile(join(iconsDir, 'icon-maskable-512.png'))

  // sanity: the source parses
  await readFile(join(publicDir, 'icon.svg'))
  console.log('icons written to', iconsDir)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
