/** Normalize Interview.AI profile photo for <img src>. */
export function profilePhotoSrc(photo) {
  const raw = photo?.trim();
  if (!raw) return "";
  if (
    raw.startsWith("data:") ||
    raw.startsWith("http://") ||
    raw.startsWith("https://") ||
    raw.startsWith("blob:") ||
    raw.startsWith("/")
  ) {
    return raw;
  }
  const base64 = raw.replace(/\s/g, "");
  if (/^[A-Za-z0-9+/=]+$/.test(base64) && base64.length > 32) {
    return `data:image/jpeg;base64,${base64}`;
  }
  return raw;
}
