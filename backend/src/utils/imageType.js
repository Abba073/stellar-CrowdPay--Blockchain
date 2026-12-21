/**
 * Image type checks for uploads.
 *
 * multer's fileFilter only sees the Content-Type the client declared, so a
 * renamed HTML or SVG file can claim to be `image/png`. `sniffImageType`
 * reads the file's leading bytes instead, and `extensionForImageType` gives
 * the storage key an extension derived from the verified type rather than
 * from the client-supplied filename.
 */

const EXTENSIONS = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The image MIME type the bytes actually contain, or null if not JPEG/PNG/WEBP. */
function sniffImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

function extensionForImageType(mimeType) {
  return EXTENSIONS[mimeType] || '';
}

module.exports = { sniffImageType, extensionForImageType, IMAGE_EXTENSIONS: EXTENSIONS };
