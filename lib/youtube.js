const { YoutubeTranscript } = require('youtube-transcript');

// Matches watch?v=, youtu.be/, shorts/, embed/, live/ links, with or without extra query params.
const VIDEO_ID_PATTERNS = [
  /(?:youtube\.com\/watch\?v=|youtube\.com\/shorts\/|youtube\.com\/embed\/|youtube\.com\/live\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/,
];

function extractVideoId(text) {
  for (const pattern of VIDEO_ID_PATTERNS) {
    const match = text.match(pattern);
    if (match) return match[1];
  }
  return null;
}

// Concatenates transcript segments into one plain-text block for the LLM prompt.
async function fetchTranscriptText(videoId) {
  const segments = await YoutubeTranscript.fetchTranscript(videoId);
  return segments.map((segment) => segment.text).join(' ').replace(/\s+/g, ' ').trim();
}

module.exports = { extractVideoId, fetchTranscriptText };
