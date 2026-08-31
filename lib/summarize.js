const Anthropic = require('@anthropic-ai/sdk');

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const MODEL = 'claude-opus-5';

// Transcripts up to this size go through a single request, as before.
// Longer transcripts are split into chunks and processed map-reduce style.
const SINGLE_PASS_MAX_CHARS = 60000;
const CHUNK_SIZE = 45000;
const CHUNK_OVERLAP = 2000;

const SYSTEM_PROMPT = [
  'Ти отримуєш транскрипт YouTube-відео та маєш зробити стислий підсумок українською мовою.',
  'Формат відповіді: 5-10 пунктів-тез (буліти), кожен пункт — одне-два речення, без вступу та висновку.',
  'Пиши лише сам список тез, без заголовків на кшталт "Підсумок:" і без зайвих коментарів.',
].join(' ');

const CHUNK_SYSTEM_PROMPT = [
  'Ти отримуєш ОДНУ частину транскрипту довгого YouTube-відео (транскрипт поділено на кілька послідовних частин).',
  'Зроби стислий проміжний підсумок саме цієї частини українською мовою: перерахуй ключові тези, факти та ідеї, які в ній згадуються.',
  'Пиши лише список тез (буліти), без вступу і висновку.',
  'Не намагайся підсумувати все відео цілком — лише зміст цього фрагмента.',
].join(' ');

const REDUCE_SYSTEM_PROMPT = [
  'Ти отримуєш кілька проміжних підсумків послідовних частин одного довгого відео, у порядку їх появи у відео.',
  'Об\'єднай їх в єдиний фінальний підсумок усього відео українською мовою.',
  'Формат відповіді: 5-10 пунктів-тез (буліти), кожен пункт — одне-два речення, без вступу та висновку.',
  'Прибери дублікати та повтори між частинами, залиш лише найважливіші тези, що охоплюють усе відео.',
  'Пиши лише сам список тез, без заголовків на кшталт "Підсумок:" і без зайвих коментарів.',
].join(' ');

async function callClaude(system, userContent, maxTokens) {
  const response = await client.messages.create({
    model: MODEL,
    max_tokens: maxTokens,
    output_config: { effort: 'low' },
    system,
    messages: [{ role: 'user', content: userContent }],
  });

  const textBlock = response.content.find((block) => block.type === 'text');
  return textBlock ? textBlock.text : '';
}

// Splits text into overlapping chunks, breaking on whitespace so words aren't cut mid-token.
// Overlap keeps context across chunk boundaries so the model doesn't lose the thread there.
function splitIntoChunks(text, chunkSize = CHUNK_SIZE, overlap = CHUNK_OVERLAP) {
  const chunks = [];
  let start = 0;

  while (start < text.length) {
    let end = Math.min(start + chunkSize, text.length);

    if (end < text.length) {
      const lastSpace = text.lastIndexOf(' ', end);
      if (lastSpace > start) end = lastSpace;
    }

    chunks.push(text.slice(start, end).trim());

    if (end >= text.length) break;
    start = end - overlap;
  }

  return chunks;
}

async function summarizeTranscript(transcriptText, { onProgress, onReduceStart } = {}) {
  if (transcriptText.length <= SINGLE_PASS_MAX_CHARS) {
    const summary = await callClaude(
      SYSTEM_PROMPT,
      `Ось транскрипт відео:\n\n${transcriptText}`,
      2048
    );
    return { summary, chunked: false };
  }

  const chunks = splitIntoChunks(transcriptText);
  const intermediateSummaries = [];

  for (let i = 0; i < chunks.length; i++) {
    if (onProgress) await onProgress(i + 1, chunks.length);

    const partial = await callClaude(
      CHUNK_SYSTEM_PROMPT,
      `Це частина ${i + 1} з ${chunks.length} транскрипту відео:\n\n${chunks[i]}`,
      1024
    );
    intermediateSummaries.push(partial);
  }

  if (onReduceStart) await onReduceStart(chunks.length);

  const combinedInput = intermediateSummaries
    .map((summary, i) => `Проміжний підсумок частини ${i + 1} з ${chunks.length}:\n${summary}`)
    .join('\n\n');

  const summary = await callClaude(
    REDUCE_SYSTEM_PROMPT,
    `Ось проміжні підсумки всіх частин відео, у порядку їх появи:\n\n${combinedInput}`,
    2048
  );

  return { summary, chunked: true, chunkCount: chunks.length };
}

module.exports = { summarizeTranscript, splitIntoChunks };
