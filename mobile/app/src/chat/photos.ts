import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { MOBILE_LIMITS } from "../../../../shared/mobile-protocol";
import type { OutPicture } from "../link/macLink";

/**
 * Photos going to the Mac: picked or taken, then shrunk to a JPEG that fits
 * the relay. All the photos on one message share MOBILE_LIMITS.attachmentChars,
 * so each is made smaller until its share fits.
 */

const STEPS = [
  { side: MOBILE_LIMITS.imageMaxPx, compress: 0.72 },
  { side: 1280, compress: 0.62 },
  { side: 960, compress: 0.55 },
  { side: 720, compress: 0.5 },
];

let named = 0;

/**
 * Shrink one photo (picked, or taken in the in-app camera) to a JPEG whose base64 fits
 * `budget` characters, stepping down in size and quality. `null` when even the smallest
 * step is too big. Shared by `pickPhotos` and the camera drawer so both follow one budget.
 */
export async function shrinkPhoto(uri: string, width: number, height: number, budget: number): Promise<OutPicture | null> {
  if (budget <= 0) return null;
  const n = named++;
  for (const step of STEPS) {
    const longest = Math.max(width, height);
    const scale = longest > step.side ? step.side / longest : 1;
    const ctx = ImageManipulator.manipulate(uri);
    if (scale < 1) ctx.resize(width >= height ? { width: Math.round(width * scale) } : { height: Math.round(height * scale) });
    const ref = await ctx.renderAsync();
    const out = await ref.saveAsync({ format: SaveFormat.JPEG, compress: step.compress, base64: true });
    if (out.base64 && out.base64.length <= budget) {
      return { uri: out.uri, width: out.width, height: out.height, attachment: { name: `photo-${Date.now()}-${n}.jpg`, mime: "image/jpeg", data: out.base64 } };
    }
  }
  return null;
}

export type PickResult = { pictures: OutPicture[]; skipped: number } | { denied: true };

/** Choose photos from the library, or take one, and get them ready to send. */
/** `charsLeft` is what the photos already on the message leave of the shared budget. */
export async function pickPhotos(from: "library" | "camera", room: number, charsLeft: number = MOBILE_LIMITS.attachmentChars): Promise<PickResult> {
  const max = Math.max(0, Math.min(room, MOBILE_LIMITS.attachmentsPerMessage));
  if (max === 0) return { pictures: [], skipped: 0 };
  let result: ImagePicker.ImagePickerResult;
  if (from === "camera") {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return { denied: true };
    result = await ImagePicker.launchCameraAsync({ mediaTypes: "images", quality: 1 });
  } else {
    result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: "images", allowsMultipleSelection: max > 1, selectionLimit: max, quality: 1, orderedSelection: true });
  }
  if (result.canceled) return { pictures: [], skipped: 0 };
  const assets = result.assets.slice(0, max);
  const budget = Math.floor(Math.max(0, charsLeft) / Math.max(1, assets.length));
  const pictures: OutPicture[] = [];
  let skipped = result.assets.length - assets.length;
  for (const a of assets) {
    try {
      const p = await shrinkPhoto(a.uri, a.width, a.height, budget);
      if (p) pictures.push(p);
      else skipped++;
    } catch {
      skipped++;
    }
  }
  return { pictures, skipped };
}
