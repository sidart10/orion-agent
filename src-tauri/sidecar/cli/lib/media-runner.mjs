/**
 * Media command runner -- in-process JS module orchestrator.
 * Replaces the old subprocess spawner that ran Python scripts via `uv run`.
 *
 * Credentials flow via temp file (ORION_MEDIA_CREDS); the workflow and agent
 * types read MUAPI_API_KEY from env.
 * Usage is reported to CF Worker (fire-and-forget).
 */
import { readFileSync } from "fs";
import { ImageClient } from "./image-client.mjs";
import { VideoClient } from "./video-client.mjs";
import { MusicClient } from "./music-client.mjs";
import { EnhanceClient } from "./enhance-client.mjs";
import { EffectsClient } from "./effects-client.mjs";
import { AvatarClient } from "./avatar-client.mjs";
import { MuapiImageClient } from "./muapi-image-client.mjs";
import { MuapiVideoClient } from "./muapi-video-client.mjs";
import { WorkflowClient } from "./workflow-client.mjs";
import { AgentClient } from "./agent-client.mjs";

/**
 * Run a media command in-process (no subprocess).
 * Reads credentials from ORION_MEDIA_CREDS temp file (written by
 * query/build-query-context.mjs).
 *
 * @param {string} mediaType - 'image' | 'video' | 'music' | 'enhance' | 'effects' | 'avatar' | 'workflow' | 'agent'
 * @param {string} command - e.g. 'generate', 'edit', 'animate', 'add', 'clips'
 * @param {object} flags - Parsed CLI flags object
 * @returns {Promise<{ success: boolean, [key: string]: unknown }>}
 */
export async function runMediaCommand(mediaType, command, flags) {
  // Read credentials from dedicated cred file (written by query/build-query-context.mjs)
  const mediaCredsPath = process.env.ORION_MEDIA_CREDS;
  if (!mediaCredsPath) {
    throw new Error(
      "ORION_MEDIA_CREDS not set -- media commands require Orion runtime",
    );
  }
  let proxyUrl, deviceId, firebaseUid, geminiApiKey;
  try {
    const creds = JSON.parse(readFileSync(mediaCredsPath, "utf-8"));
    proxyUrl = creds.proxyUrl;
    deviceId = creds.deviceId;
    firebaseUid = creds.firebaseUid || null;
    // BYOK: the sidecar computes isGeminiByok() (env vars are stripped from the
    // CLI subprocess) and passes the user's key here via the 0o600 creds file.
    geminiApiKey = creds.geminiByok ? creds.geminiApiKey || null : null;
  } catch (err) {
    throw new Error(`Failed to read media credentials: ${err.message}`);
  }
  if (!proxyUrl || !deviceId) {
    throw new Error(
      "Media proxy not configured -- proxyUrl or deviceId missing",
    );
  }

  // Dispatch to the appropriate client method
  const result = await dispatch(mediaType, command, flags, proxyUrl, deviceId, geminiApiKey);

  // Usage reporting (fire-and-forget). Skip when this was a BYOK Gemini
  // generation: it went DIRECTLY to Google on the user's own key (never through
  // the Orion proxy), so Orion neither paid for it nor should bill it. muapi and
  // non-BYOK Gemini still report as before.
  const usedGeminiByok = !!geminiApiKey && isGeminiRoutedMedia(mediaType, flags);
  if (result.success && !usedGeminiByok) {
    const report = extractUsageReport(result, mediaType);
    if (report) {
      reportMediaUsageDirect(proxyUrl, deviceId, firebaseUid, report).catch(
        () => {},
      );
    }
  }

  return result;
}

/**
 * Whether a media command routes through the Gemini/Veo clients (vs muapi).
 * Mirrors the provider-routing predicates in dispatch() — keep in sync.
 * Gemini-routed generations are the only ones eligible for BYOK.
 *
 * @param {string} mediaType
 * @param {object} flags
 * @returns {boolean}
 */
function isGeminiRoutedMedia(mediaType, flags) {
  if (mediaType === "image") {
    return (
      !flags.provider ||
      flags.provider === "gemini" ||
      flags.provider === "nano-banana" ||
      flags.provider === "nano-banana-pro"
    );
  }
  if (mediaType === "video") {
    return !flags.provider || flags.provider === "veo";
  }
  // music / enhance / effects / avatar are muapi-only — never BYOK-Gemini.
  return false;
}

// =============================================================================
// DISPATCH — routes mediaType/command to the correct client method
// =============================================================================

/**
 * Dispatch a media command to the appropriate client method.
 *
 * @param {string} mediaType - 'image' | 'video' | 'music' | 'enhance' | 'effects' | 'avatar'
 * @param {string} command - Subcommand name
 * @param {object} flags - Parsed CLI flags
 * @param {string} proxyUrl - CF Worker proxy URL (NEVER logged)
 * @param {string} deviceId - Device identifier (NEVER logged)
 * @returns {Promise<{ success: boolean, [key: string]: unknown }>}
 */
async function dispatch(mediaType, command, flags, proxyUrl, deviceId, geminiApiKey = null) {
  if (mediaType === "image") {
    // Provider routing: non-Gemini providers go through MuapiImageClient
    if (
      flags.provider &&
      flags.provider !== "gemini" &&
      flags.provider !== "nano-banana" &&
      flags.provider !== "nano-banana-pro"
    ) {
      const muapiClient = new MuapiImageClient(proxyUrl, deviceId);
      if (command === "edit") {
        return muapiClient.edit(flags.input, flags.prompt, {
          model: flags.provider,
          outputDir: flags["output-dir"],
        });
      }
      return muapiClient.generate(flags.prompt, {
        model: flags.provider,
        aspectRatio: flags["aspect-ratio"],
        outputDir: flags["output-dir"],
      });
    }

    const client = new ImageClient(proxyUrl, deviceId, { geminiApiKey });
    switch (command) {
      case "generate": {
        const count = flags.count ? Number(flags.count) : 1;
        if (count > 1) {
          return client.generateImages(flags.prompt, {
            count,
            model: flags.model,
            size: flags.size,
            aspectRatio: flags["aspect-ratio"],
            platform: flags.platform,
            search: flags.search,
            outputDir: flags["output-dir"],
          });
        }
        return client.generateImage(flags.prompt, {
          model: flags.model,
          size: flags.size,
          aspectRatio: flags["aspect-ratio"],
          platform: flags.platform,
          search: flags.search,
          outputDir: flags["output-dir"],
        });
      }
      case "edit":
        return client.editImage(flags.input, flags.instruction, {
          model: flags.model,
          size: flags.size,
          aspectRatio: flags["aspect-ratio"],
          outputDir: flags["output-dir"],
        });
      case "blend":
        return client.blendImages(
          Array.isArray(flags.inputs) ? flags.inputs : [flags.inputs],
          flags.instruction,
          {
            model: flags.model,
            outputDir: flags["output-dir"],
          },
        );
      case "describe":
        return client.describeImage(flags.input, {
          question: flags.question,
          model: flags.model,
        });
      default:
        throw new Error(`Unknown image command: ${command}`);
    }
  }

  if (mediaType === "video") {
    // Provider routing: non-Veo providers go through MuapiVideoClient
    if (flags.provider && flags.provider !== "veo") {
      const muapiClient = new MuapiVideoClient(proxyUrl, deviceId);
      if (command === "generate") {
        return muapiClient.generate(flags.prompt, {
          model: flags.provider,
          duration: flags.duration ? Number(flags.duration) : undefined,
          aspectRatio: flags["aspect-ratio"],
          outputDir: flags["output-dir"],
        });
      }
      if (command === "animate") {
        return muapiClient.animate(flags.image, flags.prompt, {
          model: flags.provider,
          duration: flags.duration ? Number(flags.duration) : undefined,
          aspectRatio: flags["aspect-ratio"],
          outputDir: flags["output-dir"],
        });
      }
      if (command === "translate") {
        return muapiClient.translate(flags.input || flags.video, {
          targetLanguage: flags["target-language"] || flags.language,
          outputDir: flags["output-dir"],
        });
      }
      // Fall through to Veo client for unrecognized commands
    }

    const client = new VideoClient(proxyUrl, deviceId, { geminiApiKey });
    switch (command) {
      case "generate":
        return client.generateVideo(flags.prompt, {
          model: flags.model,
          duration: flags.duration ? Number(flags.duration) : undefined,
          resolution: flags.resolution,
          aspectRatio: flags["aspect-ratio"],
          negativePrompt: flags["negative-prompt"],
          platform: flags.platform,
          outputDir: flags["output-dir"],
        });
      case "animate":
        return client.animateImage(flags.image, flags.prompt, {
          model: flags.model,
          duration: flags.duration ? Number(flags.duration) : undefined,
          aspectRatio: flags["aspect-ratio"],
          negativePrompt: flags["negative-prompt"],
          outputDir: flags["output-dir"],
        });
      case "extend":
        return client.extendVideo(flags.input, flags.prompt, {
          model: flags.model,
          outputDir: flags["output-dir"],
        });
      case "interpolate":
        return client.interpolateVideo(flags.start, flags.end, flags.prompt, {
          model: flags.model,
          aspectRatio: flags["aspect-ratio"],
          outputDir: flags["output-dir"],
        });
      case "reference":
        return client.generateWithReferences(
          flags.prompt,
          Array.isArray(flags.refs) ? flags.refs : [flags.refs],
          {
            model: flags.model,
            outputDir: flags["output-dir"],
          },
        );
      default:
        throw new Error(`Unknown video command: ${command}`);
    }
  }

  if (mediaType === "music") {
    const client = new MusicClient(proxyUrl, deviceId);
    switch (command) {
      case "generate":
        return client.createSong(flags.prompt, {
          style: flags.style,
          vocalGender: flags["vocal-gender"],
          instrumental: flags.instrumental,
          outputDir: flags["output-dir"],
        });
      case "remix":
        return client.remix(flags["audio-url"] || flags.input, flags.prompt, {
          style: flags.style,
          audioWeight: flags["audio-weight"]
            ? Number(flags["audio-weight"])
            : undefined,
          weirdness: flags.weirdness ? Number(flags.weirdness) : undefined,
          negativeTags: flags["negative-tags"],
          outputDir: flags["output-dir"],
        });
      case "extend":
        return client.extend(flags["audio-url"] || flags.input, flags.prompt, {
          style: flags.style,
          continueAt: flags["continue-at"]
            ? Number(flags["continue-at"])
            : undefined,
          instrumental: flags.instrumental,
          negativeTags: flags["negative-tags"],
          outputDir: flags["output-dir"],
        });
      case "sfx":
        return client.generateSFX(flags.prompt, {
          duration: flags.duration ? Number(flags.duration) : undefined,
          outputDir: flags["output-dir"],
        });
      default:
        throw new Error(`Unknown music command: ${command}`);
    }
  }

  if (mediaType === "enhance") {
    const client = new EnhanceClient(proxyUrl, deviceId);
    switch (command) {
      case "remove-bg":
        return client.removeBackground(flags["image-url"] || flags.input, {
          outputDir: flags["output-dir"],
        });
      case "face-swap":
        return client.faceSwap(
          flags["image-url"] || flags.input,
          flags["face-url"] || flags.face,
          { outputDir: flags["output-dir"] },
        );
      case "colorize":
        return client.colorize(flags["image-url"] || flags.input, {
          outputDir: flags["output-dir"],
        });
      case "product-shot":
        return client.productShot(
          flags["person-image"] || flags.person,
          flags["product-image"] || flags.product || flags.input,
          { prompt: flags.prompt, outputDir: flags["output-dir"] },
        );
      case "upscale":
        return client.upscale(flags["image-url"] || flags.input, {
          outputDir: flags["output-dir"],
        });
      default:
        throw new Error(`Unknown enhance command: ${command}`);
    }
  }

  if (mediaType === "effects") {
    const client = new EffectsClient(proxyUrl, deviceId);
    switch (command) {
      case "video-effect":
        return client.videoEffect(flags["image-url"] || flags.input, {
          effect: flags.effect,
          aspectRatio: flags["aspect-ratio"],
          duration: flags.duration ? Number(flags.duration) : undefined,
          quality: flags.quality,
          outputDir: flags["output-dir"],
        });
      case "style":
        return client.styleTransfer(flags["image-url"] || flags.input, {
          effect: flags.effect,
          outputDir: flags["output-dir"],
        });
      default:
        throw new Error(`Unknown effects command: ${command}`);
    }
  }

  if (mediaType === "avatar") {
    const client = new AvatarClient(proxyUrl, deviceId);
    switch (command) {
      case "create":
        return client.createAvatar(
          flags["image-url"] || flags.image,
          flags["audio-url"] || flags.audio,
          { prompt: flags.prompt, outputDir: flags["output-dir"] },
        );
      default:
        throw new Error(`Unknown avatar command: ${command}`);
    }
  }

  if (mediaType === "workflow") {
    // WorkflowClient talks directly to muapi.ai (not via CF Worker proxy),
    // so it needs the actual MUAPI_API_KEY, not proxyUrl/deviceId.
    const apiKey = process.env.MUAPI_API_KEY;
    if (!apiKey) {
      throw new Error(
        "MUAPI_API_KEY not set -- workflow commands require muapi API key",
      );
    }
    const client = new WorkflowClient(apiKey);
    switch (command) {
      case "list-templates":
        return client.listTemplates();
      case "list-published":
        return client.listPublished();
      case "list-mine":
        return client.listUserWorkflows();
      case "get":
        return client.getWorkflow(flags.id || flags.input);
      case "create":
        return client.createWorkflow(flags.name || flags.input);
      case "delete":
        return client.deleteWorkflow(flags.id || flags.input);
      default:
        throw new Error(`Unknown workflow command: ${command}`);
    }
  }

  if (mediaType === "agent") {
    const apiKey = process.env.MUAPI_API_KEY;
    if (!apiKey) {
      throw new Error(
        "MUAPI_API_KEY not set -- agent commands require muapi API key",
      );
    }
    const client = new AgentClient(apiKey);
    switch (command) {
      case "create":
        return client.createAgent(flags.name, flags["system-prompt"], {
          description: flags.description,
          welcomeMessage: flags["welcome-message"],
          theme: flags.theme,
          dailyCreditLimit: flags["daily-credit-limit"]
            ? Number(flags["daily-credit-limit"])
            : undefined,
        });
      case "get":
        return client.getAgent(flags.id || flags.input);
      case "update":
        return client.updateAgent(flags.id || flags.input, {
          name: flags.name,
          systemPrompt: flags["system-prompt"],
          description: flags.description,
          theme: flags.theme,
        });
      case "delete":
        return client.deleteAgent(flags.id || flags.input);
      case "chat":
        return client.chatAndWait(
          flags.id || flags.input,
          flags.message || flags.prompt,
        );
      default:
        throw new Error(`Unknown agent command: ${command}`);
    }
  }

  throw new Error(`Unknown media type: ${mediaType}`);
}

// =============================================================================
// USAGE REPORTING
// =============================================================================

/**
 * Extract a usage report from an in-process result object.
 * Replaces extractMediaReportFromStdout() which parsed subprocess stdout text.
 *
 * @param {object} result - Client method return value
 * @param {string} mediaType - 'image' | 'video' | 'music' | 'enhance' | 'effects' | 'avatar'
 * @returns {{ mediaType: string, model?: string, mediaCount?: number, durationSeconds?: number, provider?: string } | null}
 */
function extractUsageReport(result, mediaType) {
  if (!result?.success) return null;

  const model = normalizeModelPrefix(
    result.model ||
      result.metadata?.model ||
      result.results?.[0]?.metadata?.model,
  );

  if (mediaType === "image") {
    const mediaCount = result.count_generated || result.images?.length || 1;
    const provider = result.metadata?.provider || "google";
    return { mediaType: "image", model, mediaCount, provider };
  }

  if (mediaType === "video") {
    const mediaCount = result.results?.length || 1;
    const durationSeconds = result.results
      ? result.results.reduce((sum, r) => sum + (r.metadata?.duration || 0), 0)
      : result.metadata?.duration;
    const provider = result.metadata?.provider || "google";
    return { mediaType: "video", model, mediaCount, durationSeconds, provider };
  }

  // muapi domain types: music, enhance, effects, avatar
  if (["music", "enhance", "effects", "avatar"].includes(mediaType)) {
    return {
      mediaType:
        mediaType === "music"
          ? "audio"
          : mediaType === "enhance"
            ? "enhancement"
            : mediaType,
      model: normalizeModelPrefix(result.model || result.metadata?.model),
      mediaCount: 1,
      provider: "muapi",
    };
  }

  // muapi agent chat inference
  if (mediaType === "agent") {
    return {
      mediaType: "inference",
      model: "muapi-agent-chat",
      mediaCount: 1,
      provider: "muapi",
    };
  }

  return null;
}

/**
 * Normalize model names by stripping the 'models/' prefix.
 * @param {string|undefined} model
 * @returns {string|undefined}
 */
function normalizeModelPrefix(model) {
  if (!model) return undefined;
  return model.replace(/^models\//, "");
}

/**
 * Optional self-hosted proxy usage reporting (no-op in local-first standalone mode).
 */
async function reportMediaUsageDirect(proxyUrl, deviceId, firebaseUid, report) {
  if (!proxyUrl || !deviceId) return;
  const url =
    proxyUrl.replace(/\/gemini$|\/veo$|\/muapi$/, "") + "/usage/report";
  try {
    await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${deviceId}`,
      },
      body: JSON.stringify({
        deviceId,
        firebaseUid: firebaseUid || null,
        requestId: `media-${crypto.randomUUID()}`,
        model: report.model || "unknown",
        provider: report.provider || "google",
        inputTokens: 0,
        outputTokens: 0,
        mediaType: report.mediaType,
        mediaCount: report.mediaCount || 1,
        durationSeconds: report.durationSeconds || null,
      }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    /* fire-and-forget */
  }
}
