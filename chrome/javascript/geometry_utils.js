// Rectangle validation and sanitization utilities
// Pure functions with no Chrome API dependencies

// Sanitize rectangle values to be within reasonable bounds
function sanitizeRect(rect) {
  return {
    left: isFinite(rect.left) ? Math.max(0, Math.min(rect.left, 10000)) : 0,
    top: isFinite(rect.top) ? Math.max(0, Math.min(rect.top, 10000)) : 0,
    width: isFinite(rect.width) ? Math.max(1, Math.min(rect.width, 10000)) : 1,
    height: isFinite(rect.height) ? Math.max(1, Math.min(rect.height, 10000)) : 1
  };
}

// Validate rectangle against image bounds for cropping
function validateRect(rect, imgWidth, imgHeight) {
  const validated = {
    left: Math.max(0, Math.min(rect.left, imgWidth)),
    top: Math.max(0, Math.min(rect.top, imgHeight)),
    width: Math.max(1, Math.min(rect.width, imgWidth - Math.max(0, rect.left))),
    height: Math.max(1, Math.min(rect.height, imgHeight - Math.max(0, rect.top)))
  };

  // Ensure cropped rectangle is valid
  if (validated.width <= 0 || validated.height <= 0) {
    validated.width = Math.max(1, validated.width);
    validated.height = Math.max(1, validated.height);
  }

  return validated;
}

function regionPixelBounds(rect, viewport, imageWidth, imageHeight) {
  if (![rect.left, rect.top, rect.width, rect.height, viewport.width, viewport.height].every(Number.isFinite) ||
      viewport.width <= 0 || viewport.height <= 0 || rect.width <= 0 || rect.height <= 0) return null;
  const x = value => Math.round(Math.max(0, Math.min(value, viewport.width)) * imageWidth / viewport.width);
  const y = value => Math.round(Math.max(0, Math.min(value, viewport.height)) * imageHeight / viewport.height);
  const left = x(rect.left);
  const top = y(rect.top);
  const width = x(rect.left + rect.width) - left;
  const height = y(rect.top + rect.height) - top;
  return width > 0 && height > 0 ? {left, top, width, height} : null;
}

function regionVideoBounds(rect, viewport, frameWidth, frameHeight) {
  if (!frameWidth || !frameHeight) return null;
  // Chrome fits the viewport inside the video frame and centers any padding.
  const scale = Math.min(frameWidth / viewport.width, frameHeight / viewport.height);
  const width = Math.round(viewport.width * scale);
  const height = Math.round(viewport.height * scale);
  const pixels = regionPixelBounds(rect, viewport, width, height);
  if (!pixels) return null;
  return {...pixels, left: pixels.left + Math.floor((frameWidth - width) / 2),
    top: pixels.top + Math.floor((frameHeight - height) / 2)};
}

// Export for module usage (ESM)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    sanitizeRect: sanitizeRect,
    validateRect: validateRect,
    regionPixelBounds: regionPixelBounds,
    regionVideoBounds: regionVideoBounds
  };
}

// Export for ES6 modules
if (typeof window === 'undefined' && typeof exports !== 'undefined') {
  exports.sanitizeRect = sanitizeRect;
  exports.validateRect = validateRect;
  exports.regionPixelBounds = regionPixelBounds;
  exports.regionVideoBounds = regionVideoBounds;
}
