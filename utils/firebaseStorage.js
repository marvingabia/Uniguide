/**
 * File Upload Handler for Vercel
 * 
 * On Vercel, local disk is read-only. This module converts uploaded
 * image files to base64 data URIs so they can be stored in Firestore.
 */

/**
 * Convert a multer file buffer to a base64 data URI.
 * The result can be stored directly in Firestore as a string
 * and used as an <img src="..."> value.
 *
 * @param {Express.Multer.File} file - Multer file object (has .buffer and .mimetype)
 * @returns {string} data URI, e.g. "data:image/jpeg;base64,/9j/4AAQ..."
 */
export function fileToDataUri(file) {
  if (!file || !file.buffer) {
    throw new Error('No file buffer provided');
  }

  const mimeType = file.mimetype || 'image/jpeg';
  const base64   = file.buffer.toString('base64');
  return `data:${mimeType};base64,${base64}`;
}
