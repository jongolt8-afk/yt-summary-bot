// Matches watch?v=, youtu.be/, shorts/, embed/, live/ links, with or without extra query params.
const VIDEO_ID_PATTERNS = [
  /(?:youtube\.com\/watch\?v=|youtube\.com\/shorts\/|youtube\.com\/embed\/|youtube\.com\/live\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/,
];

const SUPADATA_URL = 'https://api.supadata.ai/v1/transcript';
const REQUEST_TIMEOUT_MS = 60000;
// Long videos may be processed asynchronously: the API returns a jobId to poll.
const JOB_POLL_INTERVAL_MS = 2000;
const JOB_MAX_POLLS = 90;

// Thrown when a transcript could not be fetched. `message` is safe to show to the user.
// Keeps "the video has no subtitles" apart from "our service failed".
class TranscriptError extends Error {
  constructor(message, detail) {
    super(message);
    this.name = 'TranscriptError';
    this.detail = detail;
  }
}

const NO_SUBTITLES = 'Для цього відео немає субтитрів, тому зробити підсумок неможливо.';
const SERVICE_FAILED = 'Не вдалося отримати субтитри через сервіс. Спробуй, будь ласка, пізніше.';

function errorForStatus(status) {
  const detail = `Supadata HTTP ${status}`;
  if (status === 206) return new TranscriptError(NO_SUBTITLES, detail);
  if (status === 403 || status === 404) {
    return new TranscriptError('Відео недоступне: воно приватне, видалене або з обмеженим доступом.', detail);
  }
  if (status === 401) {
    return new TranscriptError('Не приймається ключ сервісу субтитрів (SUPADATA_API_KEY). Перевір його в Railway.', detail);
  }
  if (status === 402 || status === 429) {
    return new TranscriptError('Вичерпано ліміт сервісу субтитрів. Спробуй пізніше або перевір тариф на supadata.ai.', detail);
  }
  return new TranscriptError(SERVICE_FAILED, detail);
}

async function requestJson(url, apiKey, fetchFn) {
  let response;
  let body;
  try {
    response = await fetchFn(url, {
      headers: { 'x-api-key': apiKey },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    // 206 ("no captions") is inside the 2xx range, so check statuses explicitly.
    if (response.status !== 200 && response.status !== 202) throw errorForStatus(response.status);
    body = await response.json();
  } catch (error) {
    if (error instanceof TranscriptError) throw error;
    throw new TranscriptError(SERVICE_FAILED, error.message);
  }
  return { status: response.status, body };
}

function extractVideoId(text) {
  for (const pattern of VIDEO_ID_PATTERNS) {
    const match = text.match(pattern);
    if (match) return match[1];
  }
  return null;
}

async function fetchTranscriptText(
  videoId,
  { apiKey = process.env.SUPADATA_API_KEY, fetchFn = fetch, pollIntervalMs = JOB_POLL_INTERVAL_MS } = {}
) {
  if (!apiKey) {
    throw new TranscriptError('Ще не доданий ключ сервісу субтитрів (SUPADATA_API_KEY) у Railway.', 'no api key');
  }

  // mode=native: existing subtitles only. AI transcription costs 2 credits per minute of video.
  const params = new URLSearchParams({
    url: `https://www.youtube.com/watch?v=${videoId}`,
    text: 'true',
    mode: 'native',
  });
  let { status, body } = await requestJson(`${SUPADATA_URL}?${params}`, apiKey, fetchFn);

  if (status === 202) {
    const jobUrl = `${SUPADATA_URL}/${encodeURIComponent(body.jobId)}`;
    for (let poll = 0; poll < JOB_MAX_POLLS && body.status !== 'completed'; poll++) {
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      ({ body } = await requestJson(jobUrl, apiKey, fetchFn));
      if (body.status === 'failed') throw new TranscriptError(SERVICE_FAILED, `job failed: ${JSON.stringify(body.error)}`);
    }
    if (body.status !== 'completed') throw new TranscriptError(SERVICE_FAILED, 'job polling timed out');
  }

  if (typeof body.content !== 'string') throw new TranscriptError(SERVICE_FAILED, 'unexpected response shape');
  return body.content.replace(/\s+/g, ' ').trim();
}

module.exports = { extractVideoId, fetchTranscriptText, TranscriptError };
