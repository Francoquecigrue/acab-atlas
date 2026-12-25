// Lit la position GPS dans l'EXIF d'un JPEG ou d'un HEIC. Renvoie { lat, lng } ou null.
export function readGps(buffer) {
  try {
    const v = new DataView(buffer);
    if (v.getUint16(0) !== 0xffd8) return scan(v);
    let i = 2;
    while (i + 4 < v.byteLength) {
      const marker = v.getUint16(i);
      if (marker === 0xffda || marker < 0xff00) return null;
      if (marker === 0xffe1 && v.getUint32(i + 4) === 0x45786966) return parseTiff(v, i + 10);
      i += 2 + v.getUint16(i + 2);
    }
  } catch { /* EXIF abîmé : on fait sans */ }
  return null;
}

// HEIC et autres conteneurs : cherche « Exif\0\0 » suivi d'un en-tête TIFF.
function scan(v) {
  const bytes = new Uint8Array(v.buffer);
  for (let i = bytes.indexOf(0x45); i >= 0 && i + 14 < bytes.length; i = bytes.indexOf(0x45, i + 1)) {
    if (v.getUint32(i) !== 0x45786966 || v.getUint16(i + 4) !== 0) continue;
    const tiff = v.getUint32(i + 6);
    if (tiff === 0x49492a00 || tiff === 0x4d4d002a) return parseTiff(v, i + 6);
  }
  return null;
}

function parseTiff(v, base) {
  const le = v.getUint16(base) === 0x4949;
  const u16 = (o) => v.getUint16(base + o, le);
  const u32 = (o) => v.getUint32(base + o, le);
  const entries = (ifd) => {
    const map = new Map();
    for (let n = u16(ifd), k = 0; k < n; k++) map.set(u16(ifd + 2 + k * 12), ifd + 2 + k * 12 + 8);
    return map;
  };
  const gpsPointer = entries(u32(4)).get(0x8825);
  if (gpsPointer === undefined) return null;
  const gps = entries(u32(gpsPointer));
  if (![1, 2, 3, 4].every((t) => gps.has(t))) return null;
  const degrees = (tag, refTag, negative) => {
    const o = u32(gps.get(tag));
    const [d, m, s] = [0, 8, 16].map((k) => u32(o + k) / (u32(o + k + 4) || 1));
    const ref = String.fromCharCode(v.getUint8(base + gps.get(refTag)));
    return (d + m / 60 + s / 3600) * (ref === negative ? -1 : 1);
  };
  const lat = degrees(2, 1, 'S');
  const lng = degrees(4, 3, 'W');
  const valid = Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng);
  return valid ? { lat, lng } : null;
}
