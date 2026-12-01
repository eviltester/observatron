// Parse note text to determine type and extract text content
// Pure function with no Chrome API dependencies

const standardNoteTypes = ['note', 'question', 'todo', 'bug', 'checkpoint'];

function isClosableNoteType(type) {
  return ['question', 'todo', 'bug'].includes(type) || type.endsWith('[]');
}

// Determine note type from text and extract clean note text
function getSpecialNoteTypeFromString(theString){
  var specialNote = 'note';

  if(theString==null){
    return {type: "note", text: ""};
  }

  var noteText = theString;

  var firstChar = noteText.substring(0, 1);

  switch(firstChar) {
    case '?':
      specialNote = 'question';
      noteText = noteText.substring(1);
      break;
    case '!':
      specialNote = 'bug';
      noteText = noteText.substring(1);
      break;
    case '-':
      specialNote = 'todo';
      noteText = noteText.substring(1);
      break;
    case '*':
      if (/^\*(?:\s|$)/.test(noteText)) {
        specialNote = 'checkpoint';
        noteText = noteText.substring(1);
      }
      break;
    case '@':
      var words = noteText.split(" ");
      var specialConfig = words[0].substring(1);
      if(specialConfig.length>0){
        // Check if it ends with [] for closable custom types
        var isClosable = specialConfig.endsWith('[]');
        if(isClosable){
          specialConfig = specialConfig.slice(0, -2); // Remove []
        }
        // Truncate custom type names to 15 characters maximum
        specialConfig = specialConfig.substring(0, 15);

        // Check if it's actually a standard type name
        if(standardNoteTypes.includes(specialConfig)){
          specialNote = specialConfig; // Treat as standard type
        } else {
          // It's a custom type
          specialNote = specialConfig;
          if(isClosable){
            specialNote += '[]'; // Add [] back for custom closable types
          }
        }
      }
      noteText = noteText.substring(words[0].length);
      break;
  }

  noteText = noteText.trim();

  return {type: specialNote, text: noteText};
}

const noteLocatorPrefix = 'Element locator: ';

function noteUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:', 'file:', 'chrome:', 'edge:', 'about:'].includes(url.protocol) &&
      url.href !== 'about:blank' ? url.href : null;
  } catch {
    return null;
  }
}

function storedNotePageUrl(note) {
  if (Object.hasOwn(note, 'pageUrl')) return noteUrl(note.pageUrl);
  // Recover a page from explicit legacy evidence only when it is unambiguous.
  const locators = Array.isArray(note.locators) ? note.locators : [];
  const urls = new Set(locators.map(locator => noteUrl(locator?.pageUrl)).filter(Boolean));
  for (const line of (typeof note.text === 'string' ? note.text : '').split(/\r?\n/)) {
    const match = /^Page:\s+(\S+)\s*$/.exec(line);
    if (match) {
      const url = noteUrl(match[1]);
      if (url) urls.add(url);
    }
  }
  return urls.size === 1 ? urls.values().next().value : null;
}

const findingSourceLabels = {
    axe: 'Axe', 'html-comments': 'HTML Comments', 'broken-links': 'Broken Links', 'broken-images': 'Broken Images',
    traffic: 'Traffic', 'network-errors': 'Network Errors', console: 'Console', performance: 'Performance',
    'html-validation': 'HTML Validation', compatibility: 'Browser Compatibility'
};

function noteMetadata({findingSource, observedAt, viewport, zoom} = {}) {
    const metadata = {};
    if (Object.hasOwn(findingSourceLabels, findingSource)) metadata.findingSource = findingSource;
    if (typeof observedAt === 'string' && Number.isFinite(Date.parse(observedAt))) {
        metadata.observedAt = new Date(observedAt).toISOString();
    }
    if (Number.isInteger(viewport?.width) && viewport.width > 0) {
        metadata.viewport = {width: viewport.width};
        if (Number.isInteger(viewport.height) && viewport.height > 0) metadata.viewport.height = viewport.height;
    }
    if (Number.isFinite(zoom) && zoom > 0) metadata.zoom = zoom;
    return metadata;
}

function formatNoteLocator({pageUrl, selectors}) {
  return noteLocatorPrefix + JSON.stringify({pageUrl, selectors});
}

function readNoteLocators(noteText) {
  const locators = new Map();
  for (const line of getSpecialNoteTypeFromString(noteText).text.split(/\r?\n/)) {
    const text = line.trim();
    if (!text.startsWith(noteLocatorPrefix)) continue;
    try {
      const {pageUrl, selectors} = JSON.parse(text.slice(noteLocatorPrefix.length));
      if (typeof pageUrl !== 'string' ||
          !Array.isArray(selectors) || !selectors.length ||
          !selectors.every(selector => typeof selector === 'string' && selector.trim())) continue;
      const url = new URL(pageUrl);
      if (!['http:', 'https:'].includes(url.protocol)) continue;
      const locator = {pageUrl: url.href, selectors};
      locators.set(formatNoteLocator(locator), locator);
    } catch {
      // A locator line may still be incomplete while the note is being edited.
    }
  }
  return [...locators.values()];
}

// Export for module usage (ESM)
// This allows: import { getSpecialNoteTypeFromString } from './note_parser.js'
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    getSpecialNoteTypeFromString,
    formatNoteLocator,
    readNoteLocators,
    noteUrl,
    storedNotePageUrl,
    noteMetadata
  };
}

// Export for ES6 modules
// This allows: import { getSpecialNoteTypeFromString } from './note_parser.js'
if (typeof window === 'undefined' && typeof exports !== 'undefined') {
  exports.getSpecialNoteTypeFromString = getSpecialNoteTypeFromString;
}
