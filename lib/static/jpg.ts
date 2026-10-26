import sharp from 'sharp';

/**
 * A rendered PNG as a JPEG for upload: a fraction of the size (Meta takes
 * either), quality high enough that type and photos stay clean.
 */
export function toJpeg(png: Buffer): Promise<Buffer> {
  return sharp(png).flatten({ background: '#ffffff' }).jpeg({ quality: 90, mozjpeg: true, chromaSubsampling: '4:4:4' }).toBuffer();
}
