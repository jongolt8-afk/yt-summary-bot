require('dotenv').config();

const { Telegraf } = require('telegraf');
const { extractVideoId, fetchTranscriptText } = require('./lib/youtube');
const { summarizeTranscript } = require('./lib/summarize');

const { BOT_TOKEN, ANTHROPIC_API_KEY } = process.env;

if (!BOT_TOKEN) {
  console.error('Помилка: змінна середовища BOT_TOKEN не задана.');
  process.exit(1);
}
if (!ANTHROPIC_API_KEY) {
  console.error('Помилка: змінна середовища ANTHROPIC_API_KEY не задана.');
  process.exit(1);
}

const bot = new Telegraf(BOT_TOKEN);

const TELEGRAM_MESSAGE_LIMIT = 4096;

async function sendLongMessage(ctx, text) {
  for (let i = 0; i < text.length; i += TELEGRAM_MESSAGE_LIMIT) {
    await ctx.reply(text.slice(i, i + TELEGRAM_MESSAGE_LIMIT));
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
    console.error(`Не вдалося отримати транскрипт для ${videoId}:`, error.message || error);
    await ctx.telegram.editMessageText(
      ctx.chat.id,
      statusMessage.message_id,
      undefined,
      'На жаль, для цього відео немає доступних субтитрів (ні авторських, ні автоматично згенерованих), тому зробити підсумок неможливо.'
    );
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

    const { summary } = await summarizeTranscript(transcriptText, { onProgress, onReduceStart });

    await ctx.telegram.editMessageText(ctx.chat.id, statusMessage.message_id, undefined, 'Готово! Ось підсумок:');
    await sendLongMessage(ctx, summary);
  } catch (error) {
    console.error('Помилка під час звернення до Claude API:', error.message || error);
    await ctx.reply('Сталася помилка під час генерації підсумку. Спробуй, будь ласка, ще раз трохи пізніше.');
  }
});

bot.launch();
console.log('Бот запущено.');

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
