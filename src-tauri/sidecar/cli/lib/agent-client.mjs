/**
 * muapi.ai Agent Client -- CRUD + chat for muapi hosted AI agents.
 *
 * This is a STANDALONE client (does NOT extend MuapiBase).
 * Reason: Agent CRUD lives on muapi.ai/api/agents (different host from
 * the model API at api.muapi.ai), but chat result polling uses
 * api.muapi.ai/api/v1/predictions (same as model predictions).
 *
 * Constructor: (apiKey) -- the muapi API key value directly.
 *
 * Public API:
 *   createAgent(name, systemPrompt, opts)  -- POST  /api/agents
 *   getAgent(agentId)                      -- GET   /api/agents/{id}
 *   updateAgent(agentId, opts)             -- PUT   /api/agents/{id}
 *   deleteAgent(agentId)                   -- DELETE /api/agents/{id}
 *   chat(agentId, message)                 -- POST  /api/agents/{id}/chat
 *   pollChatResult(requestId, opts)        -- GET   predictions/{id}/result
 *   chatAndWait(agentId, message, opts)    -- chat + poll combined
 *
 * SECURITY: apiKey is held privately. It MUST NOT appear in return values,
 * logs, error messages, or metadata.
 */

// =============================================================================
// DEFAULTS
// =============================================================================

/** Base URL for agent CRUD and chat endpoints. */
const CRUD_URL = 'https://muapi.ai/api/agents';

/** Base URL for chat result polling (same host as model predictions). */
const POLL_URL = 'https://api.muapi.ai/api/v1/predictions';

/** Default maximum polling attempts before giving up. */
const DEFAULT_MAX_ATTEMPTS = 60;

/** Default interval between poll requests in milliseconds. */
const DEFAULT_POLL_INTERVAL = 2000;

// =============================================================================
// AGENT CLIENT
// =============================================================================

export class AgentClient {
  /**
   * @param {string} apiKey -- muapi API key (sent as x-api-key header)
   */
  constructor(apiKey) {
    if (!apiKey) {
      throw new Error('AgentClient requires an API key');
    }
    /** @private */
    this._headers = {
      'x-api-key': apiKey,
      'Content-Type': 'application/json',
    };
  }

  // ===========================================================================
  // CREATE
  // ===========================================================================

  /**
   * Create a new hosted agent.
   *
   * @param {string} name -- Display name for the agent
   * @param {string} systemPrompt -- System instructions for the agent
   * @param {object} [opts]
   * @param {string} [opts.description] -- Agent description
   * @param {string} [opts.welcomeMessage] -- Greeting shown to users
   * @param {Array<{label: string, prompt: string}>} [opts.initialSuggestions] -- Starter prompts
   * @param {string} [opts.theme] -- Visual theme (e.g. 'cosmic')
   * @param {number} [opts.dailyCreditLimit] -- Daily credit cap (default 100)
   * @returns {Promise<{ id: string, name: string, agent_id: string, system_prompt: string, skills: Array, is_owner: boolean }>}
   */
  async createAgent(name, systemPrompt, opts = {}) {
    if (!name || !name.trim()) {
      throw new Error('Agent name is required');
    }
    if (!systemPrompt || !systemPrompt.trim()) {
      throw new Error('System prompt is required');
    }

    const body = {
      name,
      system_prompt: systemPrompt,
    };

    if (opts.description !== undefined) body.description = opts.description;
    if (opts.welcomeMessage !== undefined) body.welcome_message = opts.welcomeMessage;
    if (opts.initialSuggestions !== undefined) body.initial_suggestions = opts.initialSuggestions;
    if (opts.theme !== undefined) body.theme = opts.theme;
    if (opts.dailyCreditLimit !== undefined) body.daily_credit_limit = opts.dailyCreditLimit;

    return this._request('POST', '', body);
  }

  // ===========================================================================
  // READ
  // ===========================================================================

  /**
   * Get the full definition of a single agent.
   *
   * @param {string} agentId -- Agent UUID
   * @returns {Promise<object>} Full agent object
   */
  async getAgent(agentId) {
    if (!agentId) {
      throw new Error('agentId is required');
    }
    return this._request('GET', `/${agentId}`);
  }

  // ===========================================================================
  // UPDATE
  // ===========================================================================

  /**
   * Update an existing agent's configuration.
   *
   * @param {string} agentId -- Agent UUID
   * @param {object} [opts]
   * @param {string} [opts.name] -- New display name
   * @param {string} [opts.systemPrompt] -- New system instructions
   * @param {string} [opts.description] -- New description
   * @param {string} [opts.welcomeMessage] -- New greeting
   * @param {Array<{label: string, prompt: string}>} [opts.initialSuggestions] -- New starter prompts
   * @param {string} [opts.theme] -- New visual theme
   * @param {number} [opts.dailyCreditLimit] -- New daily credit cap
   * @returns {Promise<object>} Updated agent object
   */
  async updateAgent(agentId, opts = {}) {
    if (!agentId) {
      throw new Error('agentId is required');
    }

    const body = {};

    if (opts.name !== undefined) body.name = opts.name;
    if (opts.systemPrompt !== undefined) body.system_prompt = opts.systemPrompt;
    if (opts.description !== undefined) body.description = opts.description;
    if (opts.welcomeMessage !== undefined) body.welcome_message = opts.welcomeMessage;
    if (opts.initialSuggestions !== undefined) body.initial_suggestions = opts.initialSuggestions;
    if (opts.theme !== undefined) body.theme = opts.theme;
    if (opts.dailyCreditLimit !== undefined) body.daily_credit_limit = opts.dailyCreditLimit;

    return this._request('PUT', `/${agentId}`, body);
  }

  // ===========================================================================
  // DELETE
  // ===========================================================================

  /**
   * Delete an agent.
   *
   * @param {string} agentId -- Agent UUID to delete
   * @returns {Promise<{ status: string, message: string }>}
   */
  async deleteAgent(agentId) {
    if (!agentId) {
      throw new Error('agentId is required');
    }
    return this._request('DELETE', `/${agentId}`);
  }

  // ===========================================================================
  // CHAT (async submit)
  // ===========================================================================

  /**
   * Send a chat message to an agent. Returns immediately with a request ID
   * that must be polled for the actual response.
   *
   * @param {string} agentId -- Agent UUID
   * @param {string} message -- User message text
   * @returns {Promise<{ request_id: string, status: string }>}
   */
  async chat(agentId, message) {
    if (!agentId) {
      throw new Error('agentId is required');
    }
    if (!message || !message.trim()) {
      throw new Error('Message is required');
    }
    return this._request('POST', `/${agentId}/chat`, { message });
  }

  // ===========================================================================
  // POLL CHAT RESULT
  // ===========================================================================

  /**
   * Poll for a chat completion result. Waits until the prediction reaches
   * 'completed' or 'failed' status.
   *
   * @param {string} requestId -- Request ID from chat() response
   * @param {object} [opts]
   * @param {number} [opts.maxAttempts=60] -- Max poll attempts before timeout
   * @param {number} [opts.interval=2000] -- Milliseconds between polls
   * @returns {Promise<{ messages: Array<{role: string, content: string}>, suggestions: Array<{label: string, prompt: string}>, conversation_id: string, status: string }>}
   */
  async pollChatResult(requestId, opts = {}) {
    if (!requestId) {
      throw new Error('requestId is required');
    }

    const maxAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const interval = opts.interval ?? DEFAULT_POLL_INTERVAL;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const result = await this._poll(requestId);

      if (result.status === 'completed') {
        return result;
      }

      if (result.status === 'failed') {
        throw new Error(
          `Chat request ${requestId} failed: ${result.error || result.message || 'unknown error'}`
        );
      }

      // Still processing -- wait before next attempt
      if (attempt < maxAttempts) {
        await _sleep(interval);
      }
    }

    throw new Error(
      `Chat request ${requestId} timed out after ${maxAttempts} attempts`
    );
  }

  // ===========================================================================
  // CHAT AND WAIT (convenience)
  // ===========================================================================

  /**
   * Send a chat message and wait for the full response. Combines chat() and
   * pollChatResult() into a single call.
   *
   * @param {string} agentId -- Agent UUID
   * @param {string} message -- User message text
   * @param {object} [opts]
   * @param {number} [opts.maxAttempts=60] -- Max poll attempts
   * @param {number} [opts.interval=2000] -- Milliseconds between polls
   * @returns {Promise<{ messages: Array<{role: string, content: string}>, suggestions: Array<{label: string, prompt: string}>, conversation_id: string, status: string }>}
   */
  async chatAndWait(agentId, message, opts = {}) {
    const { request_id } = await this.chat(agentId, message);
    return this.pollChatResult(request_id, opts);
  }

  // ===========================================================================
  // PRIVATE TRANSPORT
  // ===========================================================================

  /**
   * Execute an HTTP request against the agent CRUD API.
   *
   * @private
   * @param {string} method -- HTTP method (GET, POST, PUT, DELETE)
   * @param {string} path   -- URL path appended to CRUD_URL
   * @param {object} [body] -- JSON body for POST/PUT requests
   * @returns {Promise<any>} Parsed JSON response
   * @throws {Error} On non-2xx response with status code and detail
   */
  async _request(method, path, body) {
    const url = `${CRUD_URL}${path}`;

    /** @type {RequestInit} */
    const init = {
      method,
      headers: { ...this._headers },
    };

    if (body !== undefined) {
      init.body = JSON.stringify(body);
    }

    const response = await fetch(url, init);

    if (!response.ok) {
      const detail = await _safeParseBody(response);
      throw new Error(
        `Agent API ${method} ${path || '/'} failed (${response.status}): ${detail.message || detail.error || detail.detail || response.statusText}`
      );
    }

    return response.json();
  }

  /**
   * Poll the predictions endpoint for a chat result.
   *
   * @private
   * @param {string} requestId -- Prediction request ID
   * @returns {Promise<object>} Raw poll response
   */
  async _poll(requestId) {
    const url = `${POLL_URL}/${requestId}/result`;

    const response = await fetch(url, {
      method: 'GET',
      headers: { ...this._headers },
    });

    if (!response.ok) {
      const detail = await _safeParseBody(response);
      throw new Error(
        `Poll API GET /predictions/${requestId}/result failed (${response.status}): ${detail.message || detail.error || detail.detail || response.statusText}`
      );
    }

    return response.json();
  }
}

// =============================================================================
// PRIVATE HELPERS (module-scoped)
// =============================================================================

/**
 * Safely parse a response body as JSON, falling back to text.
 * @param {Response} response
 * @returns {Promise<{ message?: string, error?: string, detail?: string }>}
 */
async function _safeParseBody(response) {
  try {
    return await response.json();
  } catch {
    try {
      const text = await response.text();
      return { message: text };
    } catch {
      return { message: 'Unknown error (could not read response body)' };
    }
  }
}

/**
 * Sleep for a given number of milliseconds.
 * @param {number} ms
 * @returns {Promise<void>}
 */
function _sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
