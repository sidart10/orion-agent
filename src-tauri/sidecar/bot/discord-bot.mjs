/**
 * Discord Bot
 *
 * discord.js-based Discord bot with slash commands, DM handling,
 * pairing flow, rate limiting, typing indicators, progressive streaming,
 * and media handling.
 *
 * Lifecycle: bot-service.mjs creates an instance, calls start()/stop().
 * All user messages flow through the pairing allowlist before reaching Pi.
 *
 * Key differences from Telegram:
 * - Message limit: 2000 chars (not 4096)
 * - Typing indicator: channel.sendTyping() expires in 10s, loop every 9s
 * - Bot must ignore its own messages: message.author.bot
 * - DM-only for free-form messages; slash commands work anywhere
 * - Slash commands: /pair, /new, /sessions, /help registered globally on startup
 */

import { Client, GatewayIntentBits, Events, REST, Routes, SlashCommandBuilder, AttachmentBuilder } from 'discord.js';
import { existsSync, mkdirSync, createWriteStream } from 'fs';
import { join, basename, extname } from 'path';
import { splitMessage } from './message-splitter.mjs';

/** Image extensions we recognise for outbound media */
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm']);

/**
 * Extract media file paths from response text.
 * Matches any absolute path ending in a known media extension.
 * @param {string} text
 * @returns {string[]}
 */
function extractMediaPaths(text) {
  const pathPattern = /\/[^\s"'<>]+?\.(png|jpg|jpeg|gif|webp|mp4|mov|webm|pdf)\b/gi;
  const matches = [...text.matchAll(pathPattern)].map(m => m[0]);
  return [...new Set(matches)].filter(p => existsSync(p));
}

export class DiscordBot {
  /**
   * @param {Object} config
   * @param {string} config.token - Discord bot token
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
    this._client = null;
  }

  async start() {
    this._client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.MessageContent,
      ],
    });

    this._client.on(Events.ClientReady, async (client) => {
      this._log(`Discord bot logged in as ${client.user.tag}`);
      this._emit({ type: 'botStatus', platform: 'discord', status: 'connected' });

      // Register slash commands globally
      await this._registerSlashCommands(client);
    });

    // Slash command interactions
    this._client.on(Events.InteractionCreate, async (interaction) => {
      if (!interaction.isChatInputCommand()) return;
      await this._handleSlashCommand(interaction);
    });

    // DM text messages
    this._client.on(Events.MessageCreate, async (message) => {
      await this._handleMessage(message);
    });

    this._client.on(Events.Error, (err) => {
      this._log(`Discord client error: ${err.message}`);
      this._emit({ type: 'botStatus', platform: 'discord', status: 'error', error: err.message });
    });

    await this._client.login(this._token);
  }

  async stop() {
    if (this._client) {
      this._client.destroy();
      this._client = null;
      this._log('Discord bot stopped');
      this._emit({ type: 'botStatus', platform: 'discord', status: 'disconnected' });
    }
  }

  // ─── Slash Command Registration ────────────────────────────────

  /**
   * Register global slash commands with Discord API.
   * @param {import('discord.js').Client} client
   */
  async _registerSlashCommands(client) {
    const commands = [
      new SlashCommandBuilder()
        .setName('pair')
        .setDescription('Pair this Discord account with Orion Desktop'),
      new SlashCommandBuilder()
        .setName('new')
        .setDescription('Start a new conversation'),
      new SlashCommandBuilder()
        .setName('sessions')
        .setDescription('List recent conversations'),
      new SlashCommandBuilder()
        .setName('help')
        .setDescription('Show available commands'),
    ];

    const rest = new REST({ version: '10' }).setToken(this._token);
    try {
      await rest.put(
        Routes.applicationCommands(client.user.id),
        { body: commands.map((c) => c.toJSON()) },
      );
      this._log('Discord slash commands registered');
    } catch (err) {
      this._log(`Failed to register slash commands: ${err.message}`);
    }
  }

  // ─── Slash Command Handlers ────────────────────────────────────

  /**
   * Route slash command interactions to the appropriate handler.
   * @param {import('discord.js').ChatInputCommandInteraction} interaction
   */
  async _handleSlashCommand(interaction) {
    const userId = interaction.user.id;
    const channelId = interaction.channelId;
    const username = interaction.user.tag;

    switch (interaction.commandName) {
      case 'pair':
        await this._handlePair(interaction, userId, channelId, username);
        break;
      case 'new':
        await this._handleNew(interaction, userId, channelId);
        break;
      case 'sessions':
        await this._handleSessions(interaction, userId);
        break;
      case 'help':
        await this._handleHelp(interaction);
        break;
    }
  }

  /** /pair -- generate pairing code or confirm already paired */
  async _handlePair(interaction, userId, channelId, username) {
    if (this._pairingManager.isAllowed('discord', userId)) {
      await interaction.reply({
        content:
          'You are already paired with Orion Desktop. Send me a DM to chat with your AI assistant.\n\n' +
          'Commands:\n/new -- Start a new conversation\n/sessions -- List recent conversations\n/help -- Show help',
        ephemeral: true,
      });
      return;
    }

    const code = this._pairingManager.generateCode('discord', userId, username, channelId);

    this._emit({
      type: 'pairingRequest',
      platform: 'discord',
      code,
      platformUserId: userId,
      chatId: channelId,
      username,
    });

    await interaction.reply({
      content:
        `Welcome to Orion Agent!\n\n` +
        `Your pairing code is: **${code}**\n\n` +
        `Enter this code in Orion Desktop Settings > Messaging to complete pairing.\n\n` +
        `This code expires in 5 minutes.`,
      ephemeral: true,
    });
  }

  /** /new -- Reset session for a fresh conversation */
  async _handleNew(interaction, userId, channelId) {
    if (!this._pairingManager.isAllowed('discord', userId)) {
      await interaction.reply({ content: 'Please pair first. Use /pair', ephemeral: true });
      return;
    }

    this._sessionManager.reset('discord', channelId, userId);
    await interaction.reply({ content: 'New conversation started. Send me a DM with your message.', ephemeral: true });
  }

  /** /sessions -- List recent conversations */
  async _handleSessions(interaction, userId) {
    if (!this._pairingManager.isAllowed('discord', userId)) {
      await interaction.reply({ content: 'Please pair first. Use /pair', ephemeral: true });
      return;
    }

    const sessions = this._sessionManager.listRecent('discord', userId);
    if (sessions.length === 0) {
      await interaction.reply({ content: 'No recent conversations. Send a DM to start one.', ephemeral: true });
      return;
    }

    const lines = sessions.map((s, i) => {
      const ago = _formatRelativeTime(s.lastMessageAt);
      return `${i + 1}. ${s.messageCount} messages -- ${ago}`;
    });
    await interaction.reply({ content: `Recent conversations:\n${lines.join('\n')}`, ephemeral: true });
  }

  /** /help -- Show available commands */
  async _handleHelp(interaction) {
    await interaction.reply({
      content:
        'Orion Agent Commands:\n\n' +
        '/pair -- Pair with Orion Desktop\n' +
        '/new -- Start a new conversation\n' +
        '/sessions -- List recent conversations\n' +
        '/help -- Show this help\n\n' +
        'Send me a DM to chat with your AI assistant.\n' +
        'You can also attach files — I\'ll save them and include them in the conversation.',
      ephemeral: true,
    });
  }

  // ─── Message Handler ───────────────────────────────────────────

  /** Handle regular DM text messages -- the core flow */
  async _handleMessage(message) {
    // Ignore bot messages (including our own)
    if (message.author.bot) return;

    // Only respond in DMs (not guild channels)
    if (message.guild !== null) return;

    // Ignore empty messages with no content and no attachments
    if (!message.content && message.attachments.size === 0) return;

    const userId = message.author.id;
    const channelId = message.channelId;

    // 1. Stale message filter — MUST be before allowlist to avoid
    //    replying to old messages from unpaired users on restart
    if (this._messageQueue.isStale(message.createdTimestamp)) {
      this._log(`Ignoring stale Discord message from ${userId}`);
      return;
    }

    // 2. Allowlist gate
    if (!this._pairingManager.isAllowed('discord', userId)) {
      await message.reply(
        'Please pair this bot with your Orion Desktop first. Use /pair in any server where the bot is present.',
      );
      return;
    }

    // 3. Rate limit check
    const rateCheck = this._messageQueue.canAccept(userId);
    if (!rateCheck.allowed) {
      await message.reply('You\'re sending messages too fast. Please wait a moment.');
      return;
    }

    this._messageQueue.recordMessage(userId);

    // 4. Handle inbound attachments — download and include in prompt
    let prompt = message.content || '';
    if (message.attachments.size > 0) {
      const attachmentContext = await this._downloadAttachments(message);
      if (attachmentContext) {
        prompt = attachmentContext + (prompt ? `\n${prompt}` : '');
      }
    }

    if (!prompt) {
      this._messageQueue.messageProcessed(userId);
      return;
    }

    await this._processPrompt(message, userId, channelId, prompt);
  }

  // ─── Inbound Attachment Download ──────────────────────────────

  /**
   * Download Discord attachments into the vault and return context string.
   * @param {import('discord.js').Message} message
   * @returns {Promise<string|null>}
   */
  async _downloadAttachments(message) {
    const vaultRoot = process.env.ORION_VAULT_ROOT;
    if (!vaultRoot) {
      await message.reply('Cannot save attachments — no vault configured.').catch(() => {});
      return null;
    }

    const parts = [];

    for (const [, attachment] of message.attachments) {
      try {
        const ext = extname(attachment.name || '').toLowerCase() || '.bin';
        const isImage = IMAGE_EXTENSIONS.has(ext) || (attachment.contentType && attachment.contentType.startsWith('image/'));
        const subDir = isImage ? 'images' : 'documents';
        const mediaDir = join(vaultRoot, 'Resources', 'media', subDir);
        if (!existsSync(mediaDir)) mkdirSync(mediaDir, { recursive: true });

        const filename = `dc-${Date.now()}${ext}`;
        const savedPath = join(mediaDir, filename);

        // Download via fetch
        const resp = await fetch(attachment.url);
        if (!resp.ok) continue;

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

        const mediaLabel = isImage ? 'an image' : 'a file';
        parts.push(`The user sent ${mediaLabel}: ${savedPath}`);
      } catch (err) {
        this._log(`Discord attachment download error: ${err.message}`);
      }
    }

    return parts.length > 0 ? parts.join('\n') : null;
  }

  // ─── Core Query Processing (shared by text and media) ─────────

  /**
   * Execute an SDK query with progressive streaming and send the response.
   * @param {import('discord.js').Message} message
   * @param {string} userId
   * @param {string} channelId
   * @param {string} prompt
   */
  async _processPrompt(message, userId, channelId, prompt) {
    this._emit({
      type: 'messageReceived',
      platform: 'discord',
      chatId: channelId,
      userId,
    });

    // Typing indicator loop (Discord typing expires in 10s, loop every 9s)
    message.channel.sendTyping().catch(() => {});
    const typingInterval = setInterval(() => {
      message.channel.sendTyping().catch(() => {});
    }, 9000);

    const startTime = Date.now();

    // ── Progressive streaming state ──
    let accumulatedText = '';
    let sentMessage = null;
    let lastEditTime = 0;
    const EDIT_INTERVAL_MS = 2000;

    const onTextChunk = async (chunk) => {
      accumulatedText += chunk;
      const now = Date.now();

      if (now - lastEditTime >= EDIT_INTERVAL_MS) {
        const displayText = accumulatedText.slice(0, 1997) + '...';
        try {
          if (!sentMessage) {
            sentMessage = await message.reply(displayText);
          } else {
            await sentMessage.edit(displayText);
          }
          lastEditTime = now;
        } catch (err) {
          // Discord rate limit handled by discord.js internally; log other errors
          this._log(`Discord stream edit error: ${err.message}`);
        }
      }
    };

    try {
      // Acquire global concurrency slot (may wait if at capacity)
      await this._messageQueue.acquireSlot();

      try {
        // Get or create session
        const session = this._sessionManager.getOrCreate('discord', channelId, userId);

        // Execute Pi query with streaming
        const result = await this._executeQuery({
          prompt,
          conversationId: session.conversationId,
          sessionId: session.runtimeSessionId || session.legacySdkSessionId || null,
          runtimeKind: session.runtimeKind,
          legacySdkSessionId: session.legacySdkSessionId,
          platform: 'discord',
          onTextChunk,
        });

        // Store Pi runtime session ID for subsequent turns
        if (result.sessionId) {
          this._sessionManager.updateRuntimeSessionId('discord', channelId, userId, result.sessionId);
        }

        clearInterval(typingInterval);

        // Final response
        const finalText = result.text || accumulatedText || 'No response received.';
        const chunks = splitMessage(finalText, 2000);

        if (sentMessage) {
          // Edit the streaming message with final first chunk
          await sentMessage.edit(chunks[0]).catch((err) => {
            this._log(`Discord final edit error: ${err.message}`);
          });

          // Send remaining chunks as new messages
          for (let i = 1; i < chunks.length; i++) {
            await message.channel.send(chunks[i]);
          }
        } else {
          // No streaming happened (very short/fast response) — send all chunks normally
          for (let i = 0; i < chunks.length; i++) {
            if (i === 0) {
              await message.reply(chunks[i]);
            } else {
              await message.channel.send(chunks[i]);
            }
          }
        }

        // Send outbound media attachments if response contains vault media paths
        await this._sendOutboundMedia(message, finalText);

        this._emit({
          type: 'queryComplete',
          platform: 'discord',
          chatId: channelId,
          durationMs: Date.now() - startTime,
        });
      } finally {
        this._messageQueue.releaseSlot();
      }
    } catch (err) {
      clearInterval(typingInterval);
      this._log(`Discord message error for ${userId}: ${err.message}`);
      await message.reply('Sorry, something went wrong. Please try again.').catch(() => {});
    } finally {
      this._messageQueue.messageProcessed(userId);
    }
  }

  // ─── Outbound Media ───────────────────────────────────────────

  /**
   * If the response text references vault media files, send them as attachments.
   * @param {import('discord.js').Message} message
   * @param {string} text - full response text
   */
  async _sendOutboundMedia(message, text) {
    const mediaPaths = extractMediaPaths(text);
    if (mediaPaths.length === 0) return;

    const files = mediaPaths.map(filePath => new AttachmentBuilder(filePath, { name: basename(filePath) }));
    try {
      await message.channel.send({ files });
    } catch (err) {
      this._log(`Failed to send media attachments: ${err.message}`);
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
