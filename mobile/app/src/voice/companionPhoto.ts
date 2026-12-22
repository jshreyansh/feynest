import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { isCompanionPhoto } from "./companion";

const SIDE = 256;
const QUALITY = [0.76, 0.6, 0.42];

/**
 * Picks a photo and makes it a small square the phone's settings can hold.
 * Null when the person cancels. A tall photo is cut nearer its top, where the
 * face usually is.
 */
export async function pickCompanionPhoto(): Promise<string | null> {
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: "images", quality: 1 });
  const photo = result.canceled ? null : result.assets[0];
  if (!photo) return null;
  const small = await ImageManipulator.manipulate(photo.uri)
    .resize(photo.width >= photo.height ? { height: SIDE } : { width: SIDE })
    .renderAsync();
  const side = Math.min(small.width, small.height);
  const square = await ImageManipulator.manipulate(small)
    .crop({ originX: Math.round((small.width - side) / 2), originY: Math.round((small.height - side) * 0.3), width: side, height: side })
    .renderAsync();
  for (const compress of QUALITY) {
    const out = await square.saveAsync({ format: SaveFormat.JPEG, compress, base64: true });
    const uri = `data:image/jpeg;base64,${out.base64 ?? ""}`;
    if (isCompanionPhoto(uri)) return uri;
  }
  throw new Error("Couldn't save that photo. Try another one.");
}
