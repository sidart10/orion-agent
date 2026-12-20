/**
 * Telegram Bot
 *
 * grammY-based Telegram bot with pairing flow, message handling,
 * rate limiting, typing indicators, progressive streaming, and media handling.
 *
 * Lifecycle: bot-service.mjs creates an instance, calls start()/stop().
 * All user messages flow through the pairing allowlist before reaching Pi.
 */

import { Bot, InputFile } from 'grammy';
import { existsSync, mkdirSync, createWriteStream } from 'fs';
import { join, basename, extname } from 'path';
import { splitMessage } from './message-splitter.mjs';

/** Image extensions we can send back as photos */
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
/** Video extensions we can send back as video */
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm']);

/**
 * Extract media file paths from response text.
 * Matches any absolute path containing Resources/media/ that ends with a known extension.
 * Falls back to any absolute path ending in an image/video extension.
 * @param {string} text
 * @returns {string[]}
 */
function extractMediaPaths(text) {
  // Match absolute paths with media extensions (png, jpg, mp4, etc.)
  const MEDIA_EXTS = /\.(png|jpg|jpeg|gif|webp|mp4|mov|webm|pdf)$/i;
  // Broad: any absolute path (starts with /) ending in a media extension
  const pathPattern = /\/[^\s"'<>]+?\.(png|jpg|jpeg|gif|webp|mp4|mov|webm|pdf)\b/gi;
  const matches = [...text.matchAll(pathPattern)].map(m => m[0]);
  const unique = [...new Set(matches)];
  const existing = unique.filter(p => existsSync(p));
  for (const p of unique) {
    if (!existsSync(p)) console.warn(`[TelegramBot] Media path in response but file missing: ${p}`);
  }
  return existing;
}

export class TelegramBot {
  /**
   * @param {Object} config
   * @param {string} config.token - Telegram bot token
   * @param {import('./pairing.mjs').PairingManager} config.pairingManager
   * @param {import('./session-manager.mjs').SessionManager} config.sessionManager
   * @param {import('./message-queue.mjs').MessageQueue} config.messageQueue
   * @param {Function} config.executeQuery - async ({ prompt, conversationId, sessionId, runtimeKind, legacySdkSessionId, platform, onTextChunk }) => { text, sessionId, costUsd }
   * @param {Function} config.emit - (event) => void - writes JSON to stdout for Rust
   * @param {Function} config.log - (msg) => void - writes to stderr
   */
  constructor({ token, pairingManager, sessionManager, messageQueue, executeQuery, emit, log }) {
    this._token = token;
    this._pairingManager = pairingManager;
    this._sessionManager = sessionManager;
    this._messageQueue = messageQueue;
    this._executeQuery = executeQuery;
    this._emit = emit;
    this._log = log;
    this._bot = null;
  }

  async start() {
    this._bot = new Bot(this._token);

    // Stale message filter: ignore messages older than 60s (bot restart scenario)
    this._bot.use(async (ctx, next) => {
      if (ctx.message?.date && (Date.now() / 1000 - ctx.message.date > 60)) return;
      await next();
    });

    // Commands
    this._bot.command('start', (ctx) => this._handleStart(ctx));
    this._bot.command('pair', (ctx) => this._handleStart(ctx)); // alias
    this._bot.command('new', (ctx) => this._handleNewSession(ctx));
    this._bot.command('sessions', (ctx) => this._handleListSessions(ctx));
    this._bot.command('help', (ctx) => this._handleHelp(ctx));

    // Text message handling
    this._bot.on('message:text', (ctx) => this._handleMessage(ctx));

    // Media message handling (photos and documents)
    this._bot.on('message:photo', (ctx) => this._handleMediaMessage(ctx, 'photo'));
    this._bot.on('message:document', (ctx) => this._handleMediaMessage(ctx, 'document'));

    // Error handling
    this._bot.catch((err) => {
      this._log(`Telegram bot error: ${err.message}`);
      this._emit({ type: 'botStatus', platform: 'telegram', status: 'error', error: err.message });
    });

    // Clear any stale polling session from a previous instance.
    // Step 1: deleteWebhook clears webhooks (not getUpdates sessions, but good hygiene).
    // Step 2: Short-poll getUpdates with timeout:0 — forces Telegram to terminate
    //         any existing long-poll for this token (the actual 409 fix).
    try {
      await this._bot.api.deleteWebhook({ drop_pending_updates: true });
    } catch (err) {
      this._log(`deleteWebhook warning: ${err.message}`);
    }
    try {
      await this._bot.api.getUpdates({ offset: -1, limit: 1, timeout: 0 });
    } catch (err) {
      // 409 here is expected if a stale session exists — the short-poll terminates it
      this._log(`Pre-flight getUpdates: ${err.message}`);
    }

    // Start long polling. grammY treats 409 as fatal (re-throws from handlePollingError),
    // so catch the promise to prevent unhandled rejection crashing the process.
    this._bot.start({
      onStart: () => {
        this._log('Telegram bot connected');
        this._emit({ type: 'botStatus', platform: 'telegram', status: 'connected' });
      },
      allowed_updates: ['message'],
      drop_pending_updates: true,
    }).catch((err) => {
      this._log(`Telegram polling fatal: ${err.message}`);
      this._emit({ type: 'botStatus', platform: 'telegram', status: 'error', error: err.message });
      process.exit(1);
    });
  }

  async stop() {
    if (this._bot) {
      await this._bot.stop();
      this._bot = null;
      this._log('Telegram bot stopped');
      this._emit({ type: 'botStatus', platform: 'telegram', status: 'disconnected' });
    }
  }

  // ─── Command Handlers ──────────────────────────────────────────

  /** /start and /pair — generate pairing code or confirm already paired */
  async _handleStart(ctx) {
    const userId = String(ctx.from.id);
    const chatId = String(ctx.chat.id);
    const username = ctx.from.username || ctx.from.first_name || null;

    // Already paired — show quick help
    if (this._pairingManager.isAllowed('telegram', userId)) {
      await ctx.reply(
        'You are already paired with Orion Desktop. Send any message to chat with your AI assistant.\n\n' +
        'Commands:\n/new — Start a new conversation\n/sessions — List recent conversations\n/help — Show help'
      );
      return;
    }

    // Generate pairing code
    const code = this._pairingManager.generateCode('telegram', userId, username, chatId);

    this._emit({
      type: 'pairingRequest',
      platform: 'telegram',
      code,
      platformUserId: userId,
      chatId,
      username,
    });

    await ctx.reply(
      `Welcome to Orion Agent!\n\n` +
      `Your pairing code is: *${code}*\n\n` +
      `Enter this code in Orion Desktop Settings > Messaging to complete pairing.\n\n` +
      `This code expires in 5 minutes.`,
      { parse_mode: 'Markdown' }
    );
  }

  /** /new — Reset session for a fresh conversation */
  async _handleNewSession(ctx) {
    const userId = String(ctx.from.id);
    const chatId = String(ctx.chat.id);

    if (!this._pairingManager.isAllowed('telegram', userId)) {
      await ctx.reply('Please pair first. Send /start');
      return;
    }

    this._sessionManager.reset('telegram', chatId, userId);
    await ctx.reply('New conversation started. Send your message.');
  }

  /** /sessions — List recent conversations */
  async _handleListSessions(ctx) {
    const userId = String(ctx.from.id);

    if (!this._pairingManager.isAllowed('telegram', userId)) {
      await ctx.reply('Please pair first. Send /start');
      return;
    }

    const sessions = this._sessionManager.listRecent('telegram', userId);
    if (sessions.length === 0) {
      await ctx.reply('No recent conversations. Send a message to start one.');
      return;
    }

    const lines = sessions.map((s, i) => {
      const ago = _formatRelativeTime(s.lastMessageAt);
      return `${i + 1}. ${s.messageCount} messages — ${ago}`;
    });
    await ctx.reply(`Recent conversations:\n${lines.join('\n')}`);
  }

  /** /help — Show available commands */
  async _handleHelp(ctx) {
    await ctx.reply(
      'Orion Agent Commands:\n\n' +
      '/start — Pair with Orion Desktop\n' +
      '/new — Start a new conversation\n' +
      '/sessions — List recent conversations\n' +
      '/help — Show this help\n\n' +
      'Just send any message to chat with your AI assistant.\n' +
      'You can also send photos — I\'ll save them and include them in the conversation.'
    );
  }

  // ─── Media Message Handler ────────────────────────────────────

  /**
   * Handle inbound photo/document messages — download, save to vault, and
   * feed the file path into the SDK query as context.
   */
  async _handleMediaMessage(ctx, type) {
    const userId = String(ctx.from.id);
    const chatId = String(ctx.chat.id);

    // Allowlist gate
    if (!this._pairingManager.isAllowed('telegram', userId)) {
      await ctx.reply('Please pair this bot with your Orion Desktop first. Send /start');
      return;
    }

    // Rate limit
    const rateCheck = this._messageQueue.canAccept(userId);
    if (!rateCheck.allowed) {
      await ctx.reply('You\'re sending messages too fast. Please wait a moment.');
      return;
    }

    this._messageQueue.recordMessage(userId);

    const vaultRoot = process.env.ORION_VAULT_ROOT;
    if (!vaultRoot) {
      await ctx.reply('Cannot save media — no vault configured.');
      this._messageQueue.messageProcessed(userId);
      return;
    }

    try {
      // Get file info from Telegram
      const file = await ctx.getFile();
      const remotePath = file.file_path;
      if (!remotePath) {
        await ctx.reply('Could not retrieve file. Please try again.');
        this._messageQueue.messageProcessed(userId);
        return;
      }

      // Determine save directory and filename
      const ext = extname(remotePath).toLowerCase() || '.bin';
      const isImage = IMAGE_EXTENSIONS.has(ext) || type === 'photo';
      const subDir = isImage ? 'images' : 'documents';
      const mediaDir = join(vaultRoot, 'Resources', 'media', subDir);
      if (!existsSync(mediaDir)) mkdirSync(mediaDir, { recursive: true });

      const filename = `tg-${Date.now()}${ext}`;
      const savedPath = join(mediaDir, filename);

      // Download via fetch
      const fileUrl = `https://api.telegram.org/file/bot${this._token}/${remotePath}`;
      const resp = await fetch(fileUrl);
      if (!resp.ok) {
        await ctx.reply('Failed to download file from Telegram.');
        this._messageQueue.messageProcessed(userId);
        return;
      }

      // Stream to disk
      const ws = createWriteStream(savedPath);
      const reader = resp.body.getReader();
      await new Promise((resolve, reject) => {
        ws.on('finish', resolve);
        ws.on('error', reject);
        (async () => {
          // eslint-disable-next-line no-constant-condition
          while (true) {
            const { done, value } = await reader.read();
            if (done) { ws.end(); break; }
            ws.write(Buffer.from(value));
          }
        })().catch(reject);
      });

      // Build prompt with file reference
      const caption = ctx.message.caption || '';
      const mediaLabel = isImage ? 'an image' : 'a file';
      const prompt = `The user sent ${mediaLabel}: ${savedPath}${caption ? `\nCaption: ${caption}` : ''}`;

      // Proceed as a normal message with this prompt
      await this._processPrompt(ctx, userId, chatId, prompt);
    } catch (err) {
      this._log(`Telegram media error for ${userId}: ${err.message}`);
      await ctx.reply('Sorry, something went wrong processing your file.');
      this._messageQueue.messageProcessed(userId);
    }
  }

  // ─── Message Handler ───────────────────────────────────────────

  /** Handle regular text messages — the core flow */
  async _handleMessage(ctx) {
    const userId = String(ctx.from.id);
    const chatId = String(ctx.chat.id);

    // 1. Allowlist gate
    if (!this._pairingManager.isAllowed('telegram', userId)) {
      await ctx.reply('Please pair this bot with your Orion Desktop first. Send /start');
      return;
    }

    // 2. Stale message check (redundant with middleware but guards edge cases)
    if (ctx.message?.date && this._messageQueue.isStale(ctx.message.date * 1000)) {
      this._log(`Ignoring stale message from ${userId}`);
      return;
    }

    // 3. Rate limit check — canAccept returns { allowed, reason }
    const rateCheck = this._messageQueue.canAccept(userId);
    if (!rateCheck.allowed) {
      await ctx.reply('You\'re sending messages too fast. Please wait a moment.');
      return;
    }

    this._messageQueue.recordMessage(userId);

    await this._processPrompt(ctx, userId, chatId, ctx.message.text);
  }

  // ─── Core Query Processing (shared by text and media) ─────────

  /**
   * Execute an SDK query with progressive streaming and send the response.
   * @param {object} ctx - grammY context
   * @param {string} userId
   * @param {string} chatId
   * @param {string} prompt
   */
  async _processPrompt(ctx, userId, chatId, prompt) {
    this._emit({
      type: 'messageReceived',
      platform: 'telegram',
      chatId,
      userId,
    });

    // Typing indicator loop (Telegram "typing" action expires after ~5s)
    const typingInterval = setInterval(() => {
      ctx.replyWithChatAction('typing').catch(() => {});
    }, 4000);

    const startTime = Date.now();

    // ── Progressive streaming state ──
    let accumulatedText = '';
    let sentMessage = null;
    let lastEditTime = 0;
    const EDIT_INTERVAL_MS = 1500;

    const onTextChunk = async (chunk) => {
      accumulatedText += chunk;
      const now = Date.now();

      if (now - lastEditTime >= EDIT_INTERVAL_MS) {
        try {
          const displayText = accumulatedText.slice(0, 4090) + ' ...';
          if (!sentMessage) {
            sentMessage = await ctx.reply(displayText);
          } else {
            await ctx.api.editMessageText(ctx.chat.id, sentMessage.message_id, displayText);
          }
          lastEditTime = now;
        } catch (err) {
          // Telegram 429 rate limit — skip this edit, next one will catch up
          if (err?.error_code !== 429) {
            this._log(`Telegram stream edit error: ${err.message}`);
          }
        }
      }
    };

    try {
      // Acquire global concurrency slot (may wait if at capacity)
      await this._messageQueue.acquireSlot();

      try {
        // Get or create session
        const session = this._sessionManager.getOrCreate('telegram', chatId, userId);

        // Execute Pi query with streaming
        const result = await this._executeQuery({
          prompt,
          conversationId: session.conversationId,
          sessionId: session.runtimeSessionId || session.legacySdkSessionId || null,
          runtimeKind: session.runtimeKind,
          legacySdkSessionId: session.legacySdkSessionId,
          platform: 'telegram',
          onTextChunk,
        });

        // Store Pi runtime session ID for subsequent turns
        if (result.sessionId) {
          this._sessionManager.updateRuntimeSessionId('telegram', chatId, userId, result.sessionId);
        }

        clearInterval(typingInterval);

        // Final response — use result.text which is the complete accumulated response
        const finalText = result.text || accumulatedText || 'No response received.';
        const chunks = splitMessage(finalText, 4096);

        if (sentMessage) {
          // Edit the streaming message with final first chunk (try Markdown, fallback plain)
          await ctx.api.editMessageText(ctx.chat.id, sentMessage.message_id, chunks[0], { parse_mode: 'Markdown' })
            .catch(() => ctx.api.editMessageText(ctx.chat.id, sentMessage.message_id, chunks[0]));

          // Send remaining chunks as new messages
          for (let i = 1; i < chunks.length; i++) {
            await ctx.reply(chunks[i], { parse_mode: 'Markdown' }).catch(() => ctx.reply(chunks[i]));
          }
        } else {
          // No streaming happened (very short/fast response) — send all chunks normally
          for (const chunk of chunks) {
            await ctx.reply(chunk, { parse_mode: 'Markdown' }).catch(() => ctx.reply(chunk));
          }
        }

        // Send outbound media attachments if response contains vault media paths
        await this._sendOutboundMedia(ctx, finalText);

        this._emit({
          type: 'queryComplete',
          platform: 'telegram',
          chatId,
          durationMs: Date.now() - startTime,
        });
      } finally {
        this._messageQueue.releaseSlot();
      }
    } catch (err) {
      clearInterval(typingInterval);
      this._log(`Telegram message error for ${userId}: ${err.message}`);
      await ctx.reply('Sorry, something went wrong. Please try again.');
    } finally {
      this._messageQueue.messageProcessed(userId);
    }
  }

  // ─── Outbound Media ───────────────────────────────────────────

  /**
   * If the response text references vault media files, send them as attachments.
   * @param {object} ctx - grammY context
   * @param {string} text - full response text
   */
  async _sendOutboundMedia(ctx, text) {
    const mediaPaths = extractMediaPaths(text);
    for (const filePath of mediaPaths) {
      try {
        const ext = extname(filePath).toLowerCase();
        if (IMAGE_EXTENSIONS.has(ext)) {
          await ctx.replyWithPhoto(new InputFile(filePath));
        } else if (VIDEO_EXTENSIONS.has(ext)) {
          await ctx.replyWithVideo(new InputFile(filePath));
        } else {
          await ctx.replyWithDocument(new InputFile(filePath));
        }
      } catch (err) {
        this._log(`Failed to send media ${basename(filePath)}: ${err.message}`);
        try { await ctx.reply(`⚠️ Failed to send ${basename(filePath)}: ${err.message}`); } catch { /* best effort */ }
      }
    }
  }
}

// ─── Helpers ─────────────────────────────────────────────────────

/**
 * Format a timestamp as a human-readable relative time string.
 * @param {number} timestamp - Unix timestamp in ms
 * @returns {string}
 */
function _formatRelativeTime(timestamp) {
  const delta = Date.now() - timestamp;
  const mins = Math.floor(delta / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
