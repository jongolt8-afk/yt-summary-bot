require('dotenv').config();

const { Telegraf, TelegramError } = require('telegraf');
const { extractVideoId, fetchTranscriptText, TranscriptError } = require('./lib/youtube');
const { summarizeTranscript, adviseForProjects, SummarizeError } = require('./lib/summarize');

const { BOT_TOKEN, ANTHROPIC_API_KEY, PROJECTS_CONTEXT } = process.env;

if (!BOT_TOKEN) {
  console.error('Помилка: змінна середовища BOT_TOKEN не задана.');
  process.exit(1);
}
if (!ANTHROPIC_API_KEY) {
  console.error('Помилка: змінна середовища ANTHROPIC_API_KEY не задана.');
  process.exit(1);
}

// Long videos can legitimately take several minutes to process (many chunks,
// hierarchical reduce). Telegraf's own default handlerTimeout (90s) would abort
// the whole update — and its default error handler rethrows, crashing the process.
// We bound individual Claude calls ourselves (see lib/summarize.js), so disable
// Telegraf's outer timeout and rely on our own error handling instead.
const bot = new Telegraf(BOT_TOKEN, { handlerTimeout: Infinity });

// Safety net: never let an error from processing one update crash the whole bot.
bot.catch((error, ctx) => {
  console.error(`Необроблена помилка під час обробки апдейту ${ctx.update.update_id}:`, error.message || error);
});

const TELEGRAM_MESSAGE_LIMIT = 4096;

async function sendLongMessage(ctx, text) {
  for (let i = 0; i < text.length; i += TELEGRAM_MESSAGE_LIMIT) {
    await ctx.reply(text.slice(i, i + TELEGRAM_MESSAGE_LIMIT));
  }
}

// The summary is already delivered at this point, so a failure here is only logged.
async function sendAdvice(ctx, summary) {
  try {
    const advice = await adviseForProjects(summary, PROJECTS_CONTEXT);
    if (advice) await sendLongMessage(ctx, `Що взяти:\n\n${advice}`);
  } catch (error) {
    console.error('Не вдалося скласти поради:', error.message || error);
  }
}

bot.start((ctx) =>
  ctx.reply(
    'Привіт! Надішли мені посилання на YouTube-відео, і я спробую зробити стислий підсумок його змісту українською мовою.\n\n' +
      'Це працює лише для відео, у яких є субтитри (додані автором або згенеровані автоматично).'
  )
);

bot.on('text', async (ctx) => {
  const videoId = extractVideoId(ctx.message.text);

  if (!videoId) {
    await ctx.reply('Це не схоже на посилання на YouTube-відео. Надішли, будь ласка, коректне посилання.');
    return;
  }

  const statusMessage = await ctx.reply('Отримую субтитри відео...');
  await ctx.sendChatAction('typing');

  let transcriptText;
  try {
    transcriptText = await fetchTranscriptText(videoId);
  } catch (error) {
    console.error(`Не вдалося отримати транскрипт для ${videoId}:`, error.detail || error.message || error);
    const reason =
      error instanceof TranscriptError
        ? error.message
        : 'Не вдалося отримати субтитри через непередбачену помилку. Спробуй, будь ласка, пізніше.';
    await ctx.telegram.editMessageText(ctx.chat.id, statusMessage.message_id, undefined, reason);
    return;
  }

  if (!transcriptText) {
    await ctx.telegram.editMessageText(
      ctx.chat.id,
      statusMessage.message_id,
      undefined,
      'На жаль, для цього відео немає доступного тексту субтитрів, тому зробити підсумок неможливо.'
    );
    return;
  }

  try {
    await ctx.telegram.editMessageText(ctx.chat.id, statusMessage.message_id, undefined, 'Генерую підсумок...');
    await ctx.sendChatAction('typing');

    const onProgress = async (current, total) => {
      await ctx.telegram.editMessageText(
        ctx.chat.id,
        statusMessage.message_id,
        undefined,
        `Відео довге, тому обробляю його частинами: частина ${current} з ${total}...`
      );
      await ctx.sendChatAction('typing');
    };

    const onReduceStart = async (chunkCount) => {
      await ctx.telegram.editMessageText(
        ctx.chat.id,
        statusMessage.message_id,
        undefined,
        `Об'єдную ${chunkCount} проміжних підсумків у фінальний...`
      );
      await ctx.sendChatAction('typing');
    };

    const onReduceProgress = async (level, current, total) => {
      await ctx.telegram.editMessageText(
        ctx.chat.id,
        statusMessage.message_id,
        undefined,
        `Об'єдную підсумки: рівень ${level + 1}, група ${current} з ${total}...`
      );
      await ctx.sendChatAction('typing');
    };

    const onLargeVideo = async (chunkCount, estimatedMinutes) => {
      await ctx.reply(
        `Це дуже довге відео (${chunkCount} частин транскрипту), обробка займе приблизно ${estimatedMinutes} хв. Продовжую...`
      );
    };

    const { summary } = await summarizeTranscript(transcriptText, {
      onProgress,
      onReduceStart,
      onReduceProgress,
      onLargeVideo,
    });

    await ctx.telegram.editMessageText(ctx.chat.id, statusMessage.message_id, undefined, 'Готово! Ось підсумок:');
    await sendLongMessage(ctx, summary);
    await sendAdvice(ctx, summary);
  } catch (error) {
    console.error('Помилка під час генерації підсумку:', error.message || error);
    const details =
      error instanceof SummarizeError
        ? error.message
        : 'Сталася непередбачена помилка. Спробуй, будь ласка, ще раз трохи пізніше.';
    await ctx.reply(`Не вдалося завершити підсумок цього відео. ${details}`);
  }
});

// bot.launch() rejects (rather than retrying) on a 409 Conflict — Telegram still
// treats the previous long-poll connection as active for a short while after a
// redeploy kills the old process. Left unhandled, that rejection would crash the
// whole container, which Railway then restarts into the same conflict again.
// Retry with a short backoff instead; the stale connection clears within ~50s.
const LAUNCH_RETRY_DELAY_MS = 5000;
const MAX_LAUNCH_RETRIES = 15;

async function launchBot(attempt = 1) {
  try {
    await bot.launch({}, () => console.log('Бот запущено.'));
  } catch (error) {
    const isConflict = error instanceof TelegramError && error.response?.error_code === 409;
    if (isConflict && attempt <= MAX_LAUNCH_RETRIES) {
      console.error(
        `Конфлікт із попереднім інстансом бота під час запуску (спроба ${attempt}/${MAX_LAUNCH_RETRIES}), повтор через ${LAUNCH_RETRY_DELAY_MS / 1000}с...`
      );
      await new Promise((resolve) => setTimeout(resolve, LAUNCH_RETRY_DELAY_MS));
      return launchBot(attempt + 1);
    }
    console.error('Не вдалося запустити бота:', error.message || error);
    process.exit(1);
  }
}

launchBot();

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
