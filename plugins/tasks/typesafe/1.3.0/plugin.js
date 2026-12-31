// TypeSafe System One API: https://docs.typesafe.ai/api
// Upgraded from official TypeSafe task plugin 1.2.0 to 1.3.0:
// preserves all 1.2.0 task capabilities and adds generic upstream channelConfig
// plus provider relay converter hooks so type=61 channels can use New API native
// channel_test / passive_recovery across TypeSafe, Cloudflare Workers AI, and
// custom System One-compatible upstreams.
//
// Jev accepts 64Ki input tokens per request, or 256Ki with the long-context
// header (https://docs.typesafe.ai/models#context-length). TypeSafe bills a
// 256-token request prefix that this limit leaves out, so a request reports at
// most 65,792 or 262,400 input tokens (measured on jev-1.13.0 and jev-1.14.0).
// Reserve that maximum without guessing the proprietary tokenizer; completion
// replaces it with upstream usage.input_tokens.
const MAX_INPUT_TOKENS = 65792;
const LONG_CONTEXT_INPUT_TOKENS = 262400;
const LONG_CONTEXT_HEADER = "TypeSafe-Danger-Zone-Long-Context";
const MODELS = ["jev-1.14.0", "jev-1.13.0", "jev-latest", "jev-preview"];
// TypeSafe rejects any other top-level request member.
const REQUEST_FIELDS = ["model", "state", "questions", "assets"];
const DEFAULT_ENDPOINT_PATH = "/v1/systemone";
const MAX_ERROR_MESSAGE_LEN = 1024;
const API_STYLES = ["auto", "systemone", "cloudflare_ai_run", "custom"];

export const meta = {
  apiVersion: 1,
  key: "typesafe",
  name: "TypeSafe",
  sortPriority: 90,
  version: "1.3.0",
  icon: "text:TS",
  author: { name: "QuantumNous", url: "https://github.com/QuantumNous" },
  website: "https://typesafe.ai",
  description: {
    en: "Typed decisions with TypeSafe Jev, input priced per million tokens and output free",
    zh: "TypeSafe Jev 结构化判断，输入按每百万 token 定价，输出免费",
  },
  baseUrl: "https://api.typesafe.ai",
  auth: "api_key",
  models: MODELS,
  upstreams: ["vendor", "new_api"],
  // Jev reads the state object as written, so member order changes its
  // answers; the host keeps the client's order only for plugins that ask.
  requiredCapabilities: ["json-order@1"],
  fetchMode: "per_task",
  routes: [
    {
      method: "POST",
      path: "/typesafe/v1/systemone",
      type: "submit",
      decode: "decodeSystemOne",
      render: "renderSystemOne",
      retainResult: false,
    },
    // The vendor path, so SDK clients can use the gateway root as base URL.
    {
      method: "POST",
      path: "/v1/systemone",
      type: "submit",
      decode: "decodeSystemOne",
      render: "renderSystemOne",
      retainResult: false,
    },
  ],
  relay: [
    {
      incoming_path: "/v1/chat/completions",
      upstream_path: "/v1/systemone",
      converter: "plugin",
    },
  ],
  channelConfig: {
    type: "object",
    properties: {
      api_style: {
        type: "string",
        title: { en: "API style", zh: "上游协议风格" },
        description: {
          en: "Auto-detect or select the System One upstream style",
          zh: "自动识别或指定上游 System One 协议风格",
        },
        enum: API_STYLES,
        default: "auto",
      },
      endpoint_path: {
        type: "string",
        title: { en: "Endpoint path", zh: "接口路径模板" },
        description: {
          en: "Relative endpoint path template supporting {model}",
          zh: "相对接口路径模板，支持 {model} 占位符",
        },
        default: DEFAULT_ENDPOINT_PATH,
      },
      path_prefix: {
        type: "string",
        title: { en: "Path prefix", zh: "路径前缀" },
        description: {
          en: "Optional path prefix such as /typesafe",
          zh: "可选路径前缀，例如 /typesafe",
        },
        default: "",
      },
    },
  },
  usageSchema: {
    input_tokens: {
      type: "number",
      unit: "token",
      description: { en: "Input token unit price", zh: "输入 token 单价" },
    },
  },
  usageExamples: [{ label: "Jev", facts: { input_tokens: 1000 } }],
};

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Instructions, Choice option descriptions and Noul outcomes may be null; the
// state and Score levels may not (https://api.typesafe.ai/openapi.json).
function isEntry(value) {
  return value === null || typeof value === "string" || typeof value === "object";
}

function truncateText(text, maxLen) {
  const limit = maxLen || MAX_ERROR_MESSAGE_LEN;
  const str = typeof text === "string" ? text : String(text == null ? "" : text);
  if (str.length <= limit) return str;
  return str.slice(0, limit);
}

function mapCloudflareClef(model) {
  if (typeof model !== "string" || !model.trim()) return null;
  const trimmed = model.trim();
  const cfModels = {
    "clef-2": { path: "@cf/cloudflare/clef-2", selector: "clef-2" },
    "@cf/cloudflare/clef-2": { path: "@cf/cloudflare/clef-2", selector: "clef-2" },
    "clef-flash": { path: "@cf/cloudflare/clef-flash", selector: "clef-flash" },
    "@cf/cloudflare/clef-flash": { path: "@cf/cloudflare/clef-flash", selector: "clef-flash" },
    "clef-omni": { path: "@cf/cloudflare/clef-omni", selector: "clef-omni" },
    "@cf/cloudflare/clef-omni": { path: "@cf/cloudflare/clef-omni", selector: "clef-omni" },
    clef: { path: "@cf/cloudflare/clef", selector: "clef" },
    "@cf/cloudflare/clef": { path: "@cf/cloudflare/clef", selector: "clef" },
  };
  if (Object.prototype.hasOwnProperty.call(cfModels, trimmed)) {
    return cfModels[trimmed];
  }
  if (trimmed.startsWith("@cf/") && trimmed.length > 4 && trimmed.indexOf("..") === -1) {
    const parts = trimmed.split("/");
    const last = parts[parts.length - 1];
    return { path: trimmed, selector: last || trimmed };
  }
  return null;
}

function normalizePathPrefix(prefix) {
  if (typeof prefix !== "string") return "";
  let cleaned = prefix.trim();
  if (!cleaned) return "";
  if (!cleaned.startsWith("/")) cleaned = "/" + cleaned;
  cleaned = cleaned.replace(/\/+$/, "");
  return cleaned;
}

function normalizeEndpointPath(endpointPath) {
  let cleaned =
    typeof endpointPath === "string" && endpointPath.trim()
      ? endpointPath.trim()
      : DEFAULT_ENDPOINT_PATH;
  if (!cleaned.startsWith("/")) cleaned = "/" + cleaned;
  return cleaned;
}

function assertValidRelativePath(path) {
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.indexOf("#") !== -1 ||
    /(^|\/)\.\.(\/|$)/.test(path)
  ) {
    throw new Error("Invalid upstream path: " + path);
  }
  return path;
}

function readChannelConfig(ctx) {
  const raw = isObject(ctx && ctx.config) ? ctx.config : {};
  const rawStyle =
    typeof raw.api_style === "string" && raw.api_style.trim()
      ? raw.api_style.trim()
      : "auto";
  if (!API_STYLES.includes(rawStyle)) {
    throw new Error("Unsupported api_style: " + rawStyle);
  }
  const endpointPath = normalizeEndpointPath(raw.endpoint_path);
  const pathPrefix = normalizePathPrefix(raw.path_prefix);
  return { apiStyle: rawStyle, endpointPath: endpointPath, pathPrefix: pathPrefix };
}

function resolveBaseUrl(ctx) {
  const raw = ctx && typeof ctx.baseUrl === "string" ? ctx.baseUrl.trim() : "";
  return raw.replace(/\/+$/, "");
}

function resolveApiStyle(ctx, cfg) {
  const config = cfg || readChannelConfig(ctx);
  if (config.apiStyle !== "auto") return config.apiStyle;
  const baseUrl = resolveBaseUrl(ctx);
  if (baseUrl.indexOf("/client/v4/accounts/") !== -1) {
    return "cloudflare_ai_run";
  }
  return "systemone";
}

// Resolves upstream URL, origin-relative path (for convertRequest), and body model.
// Never silently rewrites non-Cloudflare model names (use channel model_mapping).
function resolveUpstreamTarget(ctx, rawModel) {
  const cfg = readChannelConfig(ctx);
  const baseUrl = resolveBaseUrl(ctx);
  const style = resolveApiStyle(ctx, cfg);

  if (style === "cloudflare_ai_run") {
    let acctBase = baseUrl;
    const baseHasAiRun = acctBase.endsWith("/ai/run");
    if (baseHasAiRun) acctBase = acctBase.slice(0, -7).replace(/\/+$/, "");
    const cf = mapCloudflareClef(rawModel);
    if (!cf) {
      throw new Error("Unsupported Cloudflare Workers AI decision model: " + rawModel);
    }
    const path = assertValidRelativePath(
      baseHasAiRun ? "/" + cf.path : "/ai/run/" + cf.path
    );
    return {
      apiStyle: style,
      url: acctBase + "/ai/run/" + cf.path,
      path: path,
      useAbsoluteUrl: false,
      bodyModel: cf.selector,
    };
  }

  if (style === "custom") {
    const renderedEndpoint = cfg.endpointPath.split("{model}").join(rawModel);
    const fullPath = assertValidRelativePath(cfg.pathPrefix + renderedEndpoint);
    const baseHasV1 = baseUrl.endsWith("/v1");
    const rootBase = baseHasV1 ? baseUrl.slice(0, -3).replace(/\/+$/, "") : baseUrl;
    const shouldStripV1ForUrl =
      baseHasV1 &&
      (cfg.pathPrefix !== "" || renderedEndpoint === "/v1" || renderedEndpoint.startsWith("/v1/"));
    const url = (shouldStripV1ForUrl ? rootBase : baseUrl) + fullPath;

    let path = fullPath;
    let useAbsoluteUrl = false;
    if (baseHasV1) {
      if (cfg.pathPrefix === "" && renderedEndpoint.startsWith("/v1/")) {
        path = assertValidRelativePath(renderedEndpoint.slice(3));
      } else if (cfg.pathPrefix === "" && renderedEndpoint === "/v1") {
        path = "/";
      } else if (cfg.pathPrefix !== "") {
        // New API joins relative path onto channel baseUrl without stripping /v1.
        useAbsoluteUrl = true;
      }
    }
    return {
      apiStyle: style,
      url: url,
      path: path,
      useAbsoluteUrl: useAbsoluteUrl,
      bodyModel: rawModel,
    };
  }

  // style === "systemone"
  const effectivePrefix =
    cfg.pathPrefix !== ""
      ? cfg.pathPrefix
      : ctx && ctx.upstream && ctx.upstream.kind === "new_api"
        ? "/typesafe"
        : "";
  const fullPath = assertValidRelativePath(effectivePrefix + cfg.endpointPath);
  const baseHasV1 = baseUrl.endsWith("/v1");
  const rootBase = baseHasV1 ? baseUrl.slice(0, -3).replace(/\/+$/, "") : baseUrl;
  const url = rootBase + fullPath;

  let path = fullPath;
  let useAbsoluteUrl = false;
  if (baseHasV1) {
    if (effectivePrefix === "" && cfg.endpointPath.startsWith("/v1/")) {
      path = assertValidRelativePath(cfg.endpointPath.slice(3));
    } else if (effectivePrefix === "" && cfg.endpointPath === "/v1") {
      path = "/";
    } else {
      // New API joins relative path onto channel baseUrl without stripping /v1.
      useAbsoluteUrl = true;
    }
  }
  return {
    apiStyle: style,
    url: url,
    path: path,
    useAbsoluteUrl: useAbsoluteUrl,
    bodyModel: rawModel,
  };
}

function validateRequest(body) {
  if (!isObject(body)) throw new Error("Request body must be a JSON object");
  for (const field of Object.keys(body)) {
    if (!REQUEST_FIELDS.includes(field)) throw new Error("TypeSafe System One does not accept the request field " + field);
  }
  if (typeof body.model !== "string" || !body.model.trim()) throw new Error("model is required");
  if (body.state === null || !isEntry(body.state)) throw new Error("state must be text, an object, or an array");
  if (!isObject(body.questions) || Object.keys(body.questions).length === 0) throw new Error("questions must be a nonempty object");

  for (const id of Object.keys(body.questions)) {
    const question = body.questions[id];
    if (!isObject(question) || !["choice", "score", "noul", "box"].includes(question.type))
      throw new Error("Each question must have type choice, score, noul, or box");
    if (question.instructions !== undefined && !isEntry(question.instructions))
      throw new Error("Question instructions must be text, an object, an array, or null");

    // Box questions take no criteria, and TypeSafe ignores any sent.
    const criteria = question.criteria;
    if (question.type === "choice") {
      if (!isObject(criteria) || Object.keys(criteria).length === 0 || Object.keys(criteria).length > 255)
        throw new Error("Choice criteria must contain between 1 and 255 options");
      if (
        Object.values(criteria).some(function (value) {
          return !isEntry(value);
        })
      )
        throw new Error("Choice option descriptions must be text, objects, arrays, or null");
    } else if (question.type === "score") {
      if (!Array.isArray(criteria) || criteria.length < 1 || criteria.length > 10) throw new Error("Score criteria must contain between 1 and 10 levels");
      if (
        criteria.some(function (value) {
          return value === null || !isEntry(value);
        })
      )
        throw new Error("Score levels must be text, objects, or arrays");
    } else if (question.type === "noul" && criteria != null) {
      // TypeSafe reads true and false and ignores other members.
      if (
        !isObject(criteria) ||
        [criteria.true, criteria.false].some(function (value) {
          return value !== undefined && !isEntry(value);
        })
      )
        throw new Error("Noul criteria must describe true and false with text, objects, arrays, or null");
    }
  }
  return body;
}

// The body TypeSafe receives. Images travel in assets, keyed by the reference
// written where each image belongs, as base64 or as a multipart part name.
function systemOneBody(body, model) {
  const request = { model: model, state: body.state, questions: body.questions };
  if (body.assets !== undefined) request.assets = body.assets;
  return request;
}

function isAllowedTaskModel(model, ctx) {
  if (MODELS.includes(model)) return true;
  try {
    if (resolveApiStyle(ctx) === "cloudflare_ai_run" && mapCloudflareClef(model) !== null) {
      return true;
    }
  } catch (_) {
    return false;
  }
  return false;
}

function systemOneRequest(ctx) {
  const body = validateRequest(ctx.requestBody);
  const model = ctx.upstreamModel || ctx.model;
  if (!isAllowedTaskModel(model, ctx))
    throw new Error("Unsupported TypeSafe model; use a declared Jev model or map an alias to it");
  return systemOneBody(body, model);
}

// Header names arrive in canonical form, so they are compared case-insensitively.
function longContext(ctx) {
  const headers = ctx.requestHeaders || {};
  return Object.keys(headers).some(function (name) {
    return name.toLowerCase() === LONG_CONTEXT_HEADER.toLowerCase() && String(headers[name]).trim().toLowerCase() === "true";
  });
}

export function buildSubmitRequest(ctx) {
  const body = systemOneRequest(ctx);
  const rawModel = ctx.upstreamModel || ctx.model;
  const target = resolveUpstreamTarget(ctx, rawModel);
  const headers = { Authorization: "Bearer " + ctx.apiKey, Accept: "application/json" };

  const submitBody =
    target.apiStyle === "cloudflare_ai_run"
      ? { model: target.bodyModel, state: body.state, questions: body.questions }
      : systemOneBody(body, target.bodyModel);

  // TypeSafe answers images and Box questions only with this header set.
  const images =
    submitBody.assets !== undefined ||
    Object.keys(submitBody.questions).some(function (id) {
      return submitBody.questions[id].type === "box";
    });
  if (images) headers["TypeSafe-Danger-Zone-Images"] = "true";
  if (longContext(ctx)) headers[LONG_CONTEXT_HEADER] = "true";
  const request = { url: target.url, method: "POST", headers: headers };

  const files = ctx.files || [];
  if (files.length === 0) {
    headers["Content-Type"] = "application/json";
    request.body = submitBody;
    return request;
  }
  // The SDKs upload images as file parts that assets name by part. TypeSafe
  // reads the JSON from the first part, named request, then the files as sent.
  request.bodyType = "multipart";
  request.parts = [{ name: "request", value: JSON.stringify(submitBody) }].concat(
    files.map(function (file) {
      return { name: file.field, fileRef: file.ref, filename: file.filename };
    }),
  );
  return request;
}

export function parseSubmitResponse(ctx, response) {
  if (response.statusCode < 200 || response.statusCode >= 300) throw new Error("TypeSafe returned HTTP " + response.statusCode);
  if (isObject(response.body) && response.body.success === false) {
    throw new Error("Cloudflare Workers AI request failed");
  }
  const body =
    isObject(response.body) && response.body.success === true && isObject(response.body.result)
      ? response.body.result
      : response.body;
  if (!isObject(body) || typeof body.model !== "string" || !body.model || !isObject(body.answers))
    throw new Error("TypeSafe response is missing model or answers");
  for (const id of Object.keys(ctx.requestBody.questions)) {
    const answer = Object.prototype.hasOwnProperty.call(body.answers, id) ? body.answers[id] : null;
    if (!isObject(answer) || answer.type !== ctx.requestBody.questions[id].type)
      throw new Error("TypeSafe response is missing a matching answer for a question");
  }
  if (!ctx.publicTaskId) throw new Error("Missing gateway request ID");
  return {
    taskId: ctx.publicTaskId,
    taskData: body,
    immediate: { status: "SUCCESS", progress: "100%" },
  };
}

export function extractUsage(ctx) {
  systemOneRequest(ctx);
  if (ctx.usagePurpose === "billing_ratios") return null;
  return { input_tokens: longContext(ctx) ? LONG_CONTEXT_INPUT_TOKENS : MAX_INPUT_TOKENS };
}

export function extractUsageOnComplete(ctx, result, body) {
  const payload =
    isObject(body) && !isObject(body.usage) && isObject(body.result) ? body.result : body;
  const tokens = payload && payload.usage && payload.usage.input_tokens;
  // Throwing preserves the reservation and makes the host log invalid usage.
  // Never coerce a missing/invalid value to zero or bill free output tokens.
  // Completion cannot see the request headers, so the bound is the larger
  // long-context budget; TypeSafe enforces each request's own limit.
  if (!Number.isInteger(tokens) || tokens < 0 || tokens > LONG_CONTEXT_INPUT_TOKENS)
    throw new Error("TypeSafe input token usage is missing or outside the supported context budget");
  return { input_tokens: tokens };
}

// API v1 requires polling hooks, but System One always completes synchronously.
export function buildQueryRequest() {
  throw new Error("TypeSafe System One has no task retrieval endpoint");
}

export function parseTaskResult() {
  return { status: "UNKNOWN", reason: "TypeSafe System One has no asynchronous tasks" };
}

export const native = {
  decodeSystemOne: function (ctx) {
    let value;
    if (ctx.body && ctx.body.kind === "json") {
      value = ctx.body.value;
    } else if (ctx.body && ctx.body.kind === "multipart") {
      // The SDKs send requests with images as multipart: the JSON in a field
      // named request, each image in a file part that assets name.
      const fields = ctx.body.fields.request;
      if (!fields || fields.length !== 1) throw new Error("A multipart request needs one request field with the JSON request");
      try {
        value = JSON.parse(fields[0]);
      } catch (error) {
        throw new Error("The request field must hold the JSON request");
      }
    } else {
      throw new Error("JSON or multipart body required");
    }
    const body = validateRequest(value);
    return {
      kind: "submit",
      model: body.model,
      action: "systemone",
      requestBody: systemOneBody(body, body.model),
    };
  },
  renderSystemOne: function (ctx, task) {
    return task.data;
  },
  error: function (ctx, error) {
    // An error from TypeSafe reaches the client in TypeSafe's own shape.
    try {
      const body = JSON.parse(error.message);
      if (isObject(body) && body.detail !== undefined) return body;
    } catch (parseError) {
      // Gateway errors are sentences, not TypeSafe JSON.
    }
    return { detail: error.message };
  },
};

// ---------------- Provider Relay Converters (apiVersion 1) ----------------

function extractMessageText(content) {
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    const parts = [];
    for (let i = 0; i < content.length; i++) {
      const part = content[i];
      if (typeof part === "string" && part.trim()) {
        parts.push(part.trim());
      } else if (
        isObject(part) &&
        part.type === "text" &&
        typeof part.text === "string" &&
        part.text.trim()
      ) {
        parts.push(part.text.trim());
      }
    }
    return parts.join("\n").trim();
  }
  return "";
}

function extractLastUserState(reqBody) {
  if (!isObject(reqBody) || !Array.isArray(reqBody.messages)) {
    return "health check";
  }
  for (let i = reqBody.messages.length - 1; i >= 0; i--) {
    const msg = reqBody.messages[i];
    if (isObject(msg) && msg.role === "user") {
      const text = extractMessageText(msg.content);
      if (text) return text;
    }
  }
  return "health check";
}

function resolveConvertModel(ctx, req) {
  if (req && typeof req.model === "string" && req.model.trim()) return req.model.trim();
  if (req && isObject(req.body) && typeof req.body.model === "string" && req.body.model.trim())
    return req.body.model.trim();
  if (ctx && typeof ctx.upstreamModel === "string" && ctx.upstreamModel.trim())
    return ctx.upstreamModel.trim();
  if (ctx && typeof ctx.model === "string" && ctx.model.trim()) return ctx.model.trim();
  if (ctx && typeof ctx.upstream === "string" && ctx.upstream.trim()) return ctx.upstream.trim();
  return "";
}

function parseJsonSafe(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) return { ok: false, value: null };
  try {
    return { ok: true, value: JSON.parse(rawText) };
  } catch (_) {
    return { ok: false, value: null };
  }
}

function extractErrorMessage(rawText, parsed, fallback) {
  if (isObject(parsed)) {
    if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
      const msgs = [];
      for (let i = 0; i < parsed.errors.length; i++) {
        const e = parsed.errors[i];
        if (isObject(e) && typeof e.message === "string" && e.message.trim()) {
          msgs.push(e.message.trim());
        } else if (typeof e === "string" && e.trim()) {
          msgs.push(e.trim());
        }
      }
      if (msgs.length > 0) return truncateText(msgs.join("; "));
    }
    if (isObject(parsed.error) && typeof parsed.error.message === "string" && parsed.error.message.trim()) {
      return truncateText(parsed.error.message.trim());
    }
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      return truncateText(parsed.error.trim());
    }
    if (typeof parsed.detail === "string" && parsed.detail.trim()) {
      return truncateText(parsed.detail.trim());
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return truncateText(parsed.message.trim());
    }
  }
  if (typeof rawText === "string" && rawText.trim()) {
    return truncateText(rawText.trim());
  }
  return truncateText(fallback || "Upstream request failed");
}

function toValidErrorStatus(status) {
  if (Number.isInteger(status) && status >= 400 && status <= 599) return status;
  return 502;
}

export function convertRequest(ctx, req) {
  const model = resolveConvertModel(ctx, req);
  if (!model) {
    return { error: { status: 400, message: "model is required" } };
  }
  const state = extractLastUserState(req && req.body);
  let target;
  try {
    target = resolveUpstreamTarget(ctx, model);
  } catch (err) {
    return { error: { status: 400, message: truncateText(err && err.message ? err.message : String(err)) } };
  }
  const result = {
    body: {
      model: target.bodyModel,
      state: state,
      questions: {
        ok: {
          type: "noul",
          instructions: "Reply true if the upstream service is healthy.",
        },
      },
    },
    contentType: "application/json",
    state: { model: model, apiStyle: target.apiStyle },
  };
  if (target.useAbsoluteUrl) {
    result.url = target.url;
  } else {
    result.path = target.path;
  }
  return result;
}

export function convertResponse(ctx, res) {
  if (!res || typeof res.status !== "number") {
    return { error: { status: 502, message: "Invalid upstream response" } };
  }
  const rawText =
    typeof res.body === "string"
      ? res.body
      : res.body !== undefined && res.body !== null
        ? JSON.stringify(res.body)
        : "";
  const parsedResult = parseJsonSafe(rawText);
  const parsed = parsedResult.ok ? parsedResult.value : null;

  if (res.status < 200 || res.status >= 300) {
    return {
      error: {
        status: toValidErrorStatus(res.status),
        message: extractErrorMessage(
          rawText,
          parsed,
          "Upstream returned HTTP " + res.status
        ),
      },
    };
  }

  if (!parsedResult.ok || !isObject(parsed)) {
    return {
      error: {
        status: 502,
        message: truncateText(
          rawText.trim()
            ? "Invalid JSON response from upstream: " + rawText.trim()
            : "Empty response from upstream"
        ),
      },
    };
  }

  if (parsed.success === false) {
    return {
      error: {
        status: 502,
        message: extractErrorMessage(
          rawText,
          parsed,
          "Cloudflare Workers AI request failed"
        ),
      },
    };
  }

  const payload =
    parsed.success === true && isObject(parsed.result) ? parsed.result : parsed;

  if (!isObject(payload) || !isObject(payload.answers)) {
    return {
      error: {
        status: 502,
        message: "System One response is missing answers",
      },
    };
  }

  const responseModel =
    typeof payload.model === "string" && payload.model.trim()
      ? payload.model.trim()
      : ctx && isObject(ctx.state) && typeof ctx.state.model === "string" && ctx.state.model.trim()
        ? ctx.state.model.trim()
        : "";

  const rawTokens =
    payload.usage && payload.usage.input_tokens !== undefined
      ? payload.usage.input_tokens
      : parsed.usage && parsed.usage.input_tokens !== undefined
        ? parsed.usage.input_tokens
        : 0;
  const inputTokens =
    Number.isInteger(rawTokens) && rawTokens >= 0 ? rawTokens : 0;

  const content = JSON.stringify(payload.answers);
  return {
    body: {
      id: "chatcmpl-typesafe-probe",
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: responseModel,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: content,
          },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: inputTokens,
        completion_tokens: 0,
        total_tokens: inputTokens,
      },
    },
  };
}

// Required by New API pluginkit v1 when any non-/v1/models relay route uses converter: "plugin".
export function convertStreamEvent(ctx, input) {
  if (!input || input.done) {
    return { events: [{ data: "[DONE]" }] };
  }
  if (typeof input.data === "string" && input.data.trim()) {
    const parsedResult = parseJsonSafe(input.data);
    if (parsedResult.ok && isObject(parsedResult.value)) {
      const parsed = parsedResult.value;
      if (parsed.success === false) {
        return {
          error: {
            status: 502,
            message: extractErrorMessage(
              input.data,
              parsed,
              "Cloudflare Workers AI stream error"
            ),
          },
        };
      }
      const payload =
        parsed.success === true && isObject(parsed.result)
          ? parsed.result
          : parsed;
      if (isObject(payload) && isObject(payload.answers)) {
        const chunk = {
          id: "chatcmpl-typesafe-probe",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model:
            typeof payload.model === "string" && payload.model.trim()
              ? payload.model.trim()
              : ctx && isObject(ctx.state) && typeof ctx.state.model === "string"
                ? ctx.state.model
                : "",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                content: JSON.stringify(payload.answers),
              },
              finish_reason: "stop",
            },
          ],
        };
        return { events: [{ data: JSON.stringify(chunk) }] };
      }
    }
  }
  return { events: [] };
}
