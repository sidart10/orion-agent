/**
 * muapi.ai Workflow Client -- CRUD operations for muapi workflow definitions.
 *
 * This is a STANDALONE client (does NOT extend MuapiBase).
 * Reason: Workflows live on muapi.ai/api/workflow (different host from
 * the model API at api.muapi.ai), and use a simple request/response pattern
 * (no poll/submit).
 *
 * Constructor: (apiKey) -- the muapi API key value directly.
 * All requests go to https://muapi.ai/api/workflow/* with x-api-key auth.
 *
 * Public API:
 *   listTemplates()          -- GET  /get-template-workflows
 *   listPublished()          -- GET  /get-published-workflows
 *   listUserWorkflows()      -- GET  /get-workflow-defs
 *   getWorkflow(workflowId)  -- GET  /get-workflow-def/{id}
 *   createWorkflow(name)     -- POST /create
 *   deleteWorkflow(workflowId) -- DELETE /delete-workflow-def/{id}
 *
 * SECURITY: apiKey is held privately. It MUST NOT appear in return values,
 * logs, error messages, or metadata.
 */

// =============================================================================
// DEFAULTS
// =============================================================================

/** Base URL for all workflow endpoints. */
const BASE_URL = 'https://muapi.ai/api/workflow';

// =============================================================================
// WORKFLOW CLIENT
// =============================================================================

export class WorkflowClient {
  /**
   * @param {string} apiKey -- muapi API key (sent as x-api-key header)
   */
  constructor(apiKey) {
    if (!apiKey) {
      throw new Error('WorkflowClient requires an API key');
    }
    /** @private */
    this._headers = {
      'x-api-key': apiKey,
      'Content-Type': 'application/json',
    };
  }

  // ===========================================================================
  // TEMPLATE WORKFLOWS
  // ===========================================================================

  /**
   * List all available template workflows.
   *
   * @returns {Promise<Array<{ id: string, name: string, category: string, thumbnail: string }>>}
   */
  async listTemplates() {
    return this._get('/get-template-workflows');
  }

  // ===========================================================================
  // PUBLISHED WORKFLOWS
  // ===========================================================================

  /**
   * List all publicly published workflows.
   *
   * @returns {Promise<Array<{ id: string, name: string, category: string, user_name: string }>>}
   */
  async listPublished() {
    return this._get('/get-published-workflows');
  }

  // ===========================================================================
  // USER WORKFLOWS
  // ===========================================================================

  /**
   * List the authenticated user's own workflow definitions.
   *
   * @returns {Promise<Array<{ id: string, name: string, created_at: string }>>}
   */
  async listUserWorkflows() {
    return this._get('/get-workflow-defs');
  }

  /**
   * Get the full definition of a single workflow (nodes, edges, metadata).
   *
   * @param {string} workflowId -- Workflow UUID
   * @returns {Promise<object>} Full workflow object with nodes, edges, metadata
   */
  async getWorkflow(workflowId) {
    if (!workflowId) {
      throw new Error('workflowId is required');
    }
    return this._get(`/get-workflow-def/${workflowId}`);
  }

  // ===========================================================================
  // CREATE / DELETE
  // ===========================================================================

  /**
   * Create a new empty workflow definition.
   *
   * @param {string} name -- Display name for the new workflow
   * @returns {Promise<{ workflow_id: string, status: string }>}
   */
  async createWorkflow(name) {
    if (!name || !name.trim()) {
      throw new Error('Workflow name is required');
    }
    return this._request('POST', '/create', { name });
  }

  /**
   * Delete a workflow definition.
   *
   * @param {string} workflowId -- Workflow UUID to delete
   * @returns {Promise<{ status: string, workflow_id: string }>}
   */
  async deleteWorkflow(workflowId) {
    if (!workflowId) {
      throw new Error('workflowId is required');
    }
    return this._request('DELETE', `/delete-workflow-def/${workflowId}`);
  }

  // ===========================================================================
  // PRIVATE TRANSPORT
  // ===========================================================================

  /**
   * Execute a GET request against the workflow API.
   *
   * @private
   * @param {string} path -- URL path appended to BASE_URL
   * @returns {Promise<any>} Parsed JSON response
   */
  async _get(path) {
    return this._request('GET', path);
  }

  /**
   * Execute an HTTP request against the workflow API.
   *
   * @private
   * @param {string} method -- HTTP method (GET, POST, DELETE)
   * @param {string} path   -- URL path appended to BASE_URL
   * @param {object} [body] -- JSON body for POST requests
   * @returns {Promise<any>} Parsed JSON response
   * @throws {Error} On non-2xx response with status code and detail
   */
  async _request(method, path, body) {
    const url = `${BASE_URL}${path}`;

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
        `Workflow API ${method} ${path} failed (${response.status}): ${detail.message || detail.error || detail.detail || response.statusText}`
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
