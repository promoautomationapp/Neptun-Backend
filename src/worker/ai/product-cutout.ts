import sharp, { type Sharp } from "sharp";
import { withImageConversion } from "../../security/image-work";

export class ProductCutoutValidationError extends Error {
  constructor() {
    super(
      "The photo background could not be removed completely. Your original photo is unchanged. Try again or describe what needs fixing.",
    );
  }
}

type PixelBox = { left: number; top: number; width: number; height: number };

async function containsFramedStudioBackdrop(image: Sharp, frame: PixelBox) {
  if (frame.width < 24 || frame.height < 24) return false;
  const {
    data,
    info: { width, height },
  } = await image
    .clone()
    .extract(frame)
    .resize(112, 112, { fit: "inside", withoutEnlargement: true })
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const [red, green, blue] = data.subarray(0, 3);
  const channels = [red!, green!, blue!];
  if (
    Math.min(...channels) < 175 ||
    Math.max(...channels) - Math.min(...channels) > 15
  )
    return false;
  const edgeX = Math.max(2, Math.round(width * 0.085));
  const edgeY = Math.max(2, Math.round(height * 0.085));
  let edgePixels = 0;
  let mattePixels = 0;
  let clearPixels = 0;
  let offMatte = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const opaque = data[offset + 3]! >= 248;
      const matches =
        opaque &&
        Math.abs(data[offset]! - red!) <= 10 &&
        Math.abs(data[offset + 1]! - green!) <= 10 &&
        Math.abs(data[offset + 2]! - blue!) <= 10;
      if (!opaque) clearPixels++;
      if (opaque && !matches) offMatte++;
      if (x < edgeX || y < edgeY || x >= width - edgeX || y >= height - edgeY) {
        edgePixels++;
        if (matches) mattePixels++;
      }
    }
  }
  const pixels = width * height;
  return (
    mattePixels >= edgePixels * 0.90 &&
    clearPixels < pixels * 0.015 &&
    offMatte >= pixels * 0.12
  );
}

/** Pixels in a closed cabinet must stay visible through the opening. Keep
 * exterior transparency and preserve the RGB the cutout already contains. */
export async function preserveCutoutInterior(bytes: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(bytes, { limitInputPixels: 4_000_000 })
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const size = width * height;
  const exterior = new Uint8Array(size);
  const pending = new Int32Array(size);
  let length = 0;
  const visit = (index: number) => {
    if (exterior[index] || data[index * 4 + 3]! >= 96) return;
    exterior[index] = 1;
    pending[length++] = index;
  };
  for (let x = 0; x < width; x++) {
    visit(x);
    visit(size - width + x);
  }
  for (let y = 0; y < height; y++) {
    visit(y * width);
    visit(y * width + width - 1);
  }
  for (let i = 0; i < length; i++) {
    const index = pending[i]!;
    const x = index % width;
    if (x > 0) visit(index - 1);
    if (x < width - 1) visit(index + 1);
    if (index >= width) visit(index - width);
    if (index < size - width) visit(index + width);
  }
  let changed = false;
  for (let index = 0; index < size; index++) {
    const offset = index * 4 + 3;
    if (exterior[index] || data[offset]! >= 96) continue;
    data[offset] = 255;
    changed = true;
  }
  return changed ? sharp(data, { raw: info }).png().toBuffer() : bytes;
}

/** Validate the cutout and trim wholly transparent padding. Rejected images
 * retain the original photo through the existing review workflow. */
export async function validateProductCutout(
  bytes: Buffer,
  { preserveInterior = false } = {},
): Promise<Buffer> {
  return withImageConversion(async () => {
    try {
      if (preserveInterior) bytes = await preserveCutoutInterior(bytes);
      const image = sharp(bytes, { limitInputPixels: 40_000_000 });
      const metadata = await image.metadata();
      const { width, height } = metadata;
      if (
        metadata.format !== "png" ||
        !width ||
        !height ||
        !metadata.hasAlpha ||
        (metadata.pages ?? 1) !== 1
      )
        throw new ProductCutoutValidationError();
      const alpha = await image
        .clone()
        .extractChannel("alpha")
        .raw()
        .toBuffer();
      let transparent = 0;
      let opaque = 0;
      let translucent = 0;
      let clearBorder = 0;
      let borderPixels = 0;
      let left = width;
      let top = height;
      let right = -1;
      let bottom = -1;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const value = alpha[y * width + x]!;
          if (value === 0) transparent++;
          if (value >= 230) opaque++;
          else if (value > 0) translucent++;
          if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
            borderPixels++;
            if (value === 0) clearBorder++;
          }
          if (value > 0) {
            left = Math.min(left, x);
            top = Math.min(top, y);
            right = Math.max(right, x);
            bottom = Math.max(bottom, y);
          }
        }
      }
      const pixels = width * height;
      // A token transparent corner is not a cutout. Require a meaningful clear
      // exterior rather than accepting an otherwise opaque white rectangle.
      if (
        transparent <
          Math.max(4, Math.min(pixels * 0.005, borderPixels * 0.5)) ||
        opaque < Math.max(4, pixels * 0.0001) ||
        // Wide soft-alpha glows/backdrops can have transparent borders while
        // still covering the page. Reject them; never erase uncertain pixels
        // from the product or silently mark the original as a finished cutout.
        translucent > Math.max(pixels * 0.02, opaque * 0.15) ||
        clearBorder < borderPixels * 0.25 ||
        right < left ||
        bottom < top
      )
        throw new ProductCutoutValidationError();

      if (preserveInterior) {
        // A flood through a gap in a white door can be connected to the
        // exterior, so filling enclosed holes alone cannot protect it.
        let missing = 0;
        let sampled = 0;
        for (let y = Math.ceil(top + (bottom-top)*.25); y < top + (bottom-top)*.75; y++) {
          for (let x = Math.ceil(left + (right-left)*.3); x < left + (right-left)*.7; x++) {
            sampled++;
            if (alpha[y*width+x]! < 128) missing++;
          }
        }
        if (sampled && missing > sampled * .02) throw new ProductCutoutValidationError();
      }

      // A flat rectangle with a transparent border still has a studio matte.
      if (
        await containsFramedStudioBackdrop(image, {
          left,
          top,
          width: right - left + 1,
          height: bottom - top + 1,
        })
      )
        throw new ProductCutoutValidationError();

      const padding = Math.max(
        2,
        Math.ceil(Math.max(right - left + 1, bottom - top + 1) * 0.01),
      );
      left = Math.max(0, left - padding);
      top = Math.max(0, top - padding);
      right = Math.min(width - 1, right + padding);
      bottom = Math.min(height - 1, bottom + padding);
      if (
        left === 0 &&
        top === 0 &&
        right === width - 1 &&
        bottom === height - 1
      )
        return bytes;
      return await image
        .extract({
          left,
          top,
          width: right - left + 1,
          height: bottom - top + 1,
        })
        .png()
        .toBuffer();
    } catch {
      throw new ProductCutoutValidationError();
    }
  });
}
