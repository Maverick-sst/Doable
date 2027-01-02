// @ts-check
import { saveSettings } from "./config.mjs";
import { CliError } from "./ui.mjs";

/** @typedef {import("./config.mjs").Settings} Settings */
/** @typedef {{ provider: string, model: string }} Selection */
/** @typedef {{ name: string, bytes: number, memoryGb: number }} LocalModel */

const LIST_TIMEOUT_MS = 8000;
const TEST_TIMEOUT_MS = 120_000;
const TEST_TOKENS = 16;
const SUGGESTIONS = 8;
const TESTED = "DOABLE_TESTED_MODEL";

const HOSTED = /** @type {Record<string, { title: string, key: string, base: (s: Settings) => string, suggested?: string, keys: string }>} */ ({
  openrouter: {
    title: "OpenRouter",
    key: "OPENROUTER_API_KEY",
    base: () => "https://openrouter.ai/api/v1",
    keys: "https://openrouter.ai/keys",
  },
  runanywhere: {
    title: "RunAnywhere",
    key: "RUNANYWHERE_API_KEY",
    base: (settings) => (settings.RUNANYWHERE_BASE_URL || "https://inference.runanywhere.ai/v1").replace(/\/+$/, ""),
    suggested: "glm-5.3-flash",
    keys: "https://runanywhere.ai",
  },
});

/** Local models that can call tools, largest first. Sizes are of the download. @type {LocalModel[]} */
const LOCAL_MODELS = [
  { name: "qwen3-coder:30b", bytes: 19e9, memoryGb: 32 },
  { name: "gpt-oss:20b", bytes: 14e9, memoryGb: 24 },
  { name: "qwen3:8b", bytes: 5.2e9, memoryGb: 12 },
  { name: "qwen3:4b", bytes: 2.5e9, memoryGb: 6 },
];

/** The largest suggested model that leaves memory for everything else. @param {number} memoryGb */
export function suggestLocalModel(memoryGb) {
  return LOCAL_MODELS.find((model) => memoryGb >= model.memoryGb) ?? null;
}

/** @param {Settings} settings */
const ollamaUrl = (settings) =>
  (settings.OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");

/** What is set now, or null when something is missing. @param {Settings} settings @returns {Selection | null} */
export function currentSelection(settings) {
  const provider = settings.MODEL_PROVIDER;
  if (provider === "ollama") {
    const model = settings.OLLAMA_MODEL || settings.MODEL;
    return model ? { provider, model } : null;
  }
  const hosted = HOSTED[provider];
  return hosted && settings[hosted.key] && settings.MODEL ? { provider, model: settings.MODEL } : null;
}

/** @param {Selection} selection @returns {Settings} */
export function settingsFor({ provider, model }) {
  return provider === "ollama"
    ? { MODEL_PROVIDER: provider, MODEL: model, OLLAMA_MODEL: model }
    : { MODEL_PROVIDER: provider, MODEL: model };
}

/** A provider may repeat the key in its answer. @param {string} text @param {string | undefined} key */
export function withoutKey(text, key) {
  return key ? text.replaceAll(key, "[key]") : text;
}

/**
 * @param {string} url
 * @param {{ body?: unknown, key?: string, timeoutMs: number }} options
 * @returns {Promise<any>}
 */
async function request(url, { body, key, timeoutMs }) {
  let response;
  try {
    response = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const slow = error instanceof Error && error.name === "TimeoutError";
    throw new CliError(`${new URL(url).host} ${slow ? "did not answer in time" : "cannot be reached"}.`);
  }
  const text = await response.text();
  /** @type {any} */
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    // Reported below.
  }
  if (!response.ok || !data || data.error) {
    const reason = data?.error?.message ?? data?.error ?? `HTTP ${response.status}`;
    throw new CliError(withoutKey(`${new URL(url).host} refused: ${String(reason).slice(0, 300)}`, key));
  }
  return data;
}

/** @param {Settings} settings @returns {Promise<string[] | null>} null when Ollama is not running */
export async function ollamaModels(settings) {
  try {
    const data = await request(`${ollamaUrl(settings)}/api/tags`, { timeoutMs: LIST_TIMEOUT_MS });
    const names = (data.models ?? []).map((/** @type {{ name: string }} */ model) => model.name);
    return names.filter((/** @type {string} */ name) => !/embed/i.test(name));
  } catch {
    return null;
  }
}

/** Agents work through tools. Older Ollama versions do not say who can. @param {Settings} settings @param {string} model */
async function canUseTools(settings, model) {
  const data = await request(`${ollamaUrl(settings)}/api/show`, {
    body: { model },
    timeoutMs: LIST_TIMEOUT_MS,
  });
  return !Array.isArray(data.capabilities) || data.capabilities.includes("tools");
}

/** `name` and `name:latest` are the same model. @param {string[]} names @param {string} model */
export function hasModel(names, model) {
  return names.includes(model) || names.includes(`${model}:latest`);
}

/** @param {Settings} settings @param {string} model @param {import("./ui.mjs").Ui} ui */
async function pullModel(settings, model, ui) {
  await ui.step(`Model download`, async (progress) => {
    const response = await fetch(`${ollamaUrl(settings)}/api/pull`, {
      method: "POST",
      body: JSON.stringify({ model }),
    });
    if (!response.ok || !response.body) throw new CliError(`Ollama could not download ${model}.`);
    const decoder = new TextDecoder();
    let rest = "";
    for await (const chunk of /** @type {any} */ (response.body)) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines.filter(Boolean)) {
        const event = JSON.parse(line);
        if (event.error) throw new CliError(`Ollama could not download ${model}: ${event.error}`);
        if (event.total) {
          progress(`${((event.completed ?? 0) / 1e9).toFixed(1)} of ${(event.total / 1e9).toFixed(1)} GB`);
        }
      }
    }
  }, () => model);
}

/**
 * One tiny request, so that a wrong key or model shows now and not in the
 * middle of a build.
 * @param {Settings} settings @param {Selection} selection
 */
export async function testModel(settings, { provider, model }) {
  const messages = [{ role: "user", content: "Reply with: OK" }];
  if (provider === "ollama") {
    await request(`${ollamaUrl(settings)}/api/chat`, {
      body: { model, messages, stream: false, options: { num_predict: TEST_TOKENS } },
      timeoutMs: TEST_TIMEOUT_MS,
    });
    return;
  }
  const hosted = HOSTED[provider];
  const answer = await request(`${hosted.base(settings)}/chat/completions`, {
    body: { model, messages, max_tokens: TEST_TOKENS },
    key: settings[hosted.key],
    timeoutMs: TEST_TIMEOUT_MS,
  });
  if (!Array.isArray(answer.choices)) throw new CliError(`${hosted.title} gave no answer.`);
}

/**
 * @param {Settings} settings
 * @param {{ model?: string, memoryGb: number, ui: import("./ui.mjs").Ui, yes: boolean }} options
 */
async function chooseLocal(settings, { model, memoryGb, ui, yes }) {
  const names = await ollamaModels(settings);
  if (!names) {
    throw new CliError(
      `Ollama is not answering on ${ollamaUrl(settings)}.`,
      "Install it from https://ollama.com and start it, or use a hosted model with --provider.",
    );
  }
  const ask = ui.interactive && !yes;
  const suggestion = suggestLocalModel(memoryGb);
  let chosen = model;
  if (!chosen && names.length === 1) chosen = names[0];
  else if (!chosen && names.length > 0) {
    chosen = ask
      ? await ui.choose("Which local model?", names.map((name) => ({ label: name, value: name })))
      : names[0];
  }
  if (!chosen && suggestion && ask) {
    ui.print(`\n  Ollama has no model yet. For ${Math.round(memoryGb)} GB of memory, ${suggestion.name} fits.`);
    if (await ui.confirm(`Download it, ${(suggestion.bytes / 1e9).toFixed(1)} GB?`)) chosen = suggestion.name;
  }
  if (!chosen) {
    throw new CliError(
      "Ollama has no model yet.",
      suggestion
        ? `Download one: ollama pull ${suggestion.name} (${(suggestion.bytes / 1e9).toFixed(1)} GB)`
        : "This machine is small for a local model. Use a hosted one with --provider.",
    );
  }
  // Naming a model is asking for it; otherwise nothing is downloaded unasked.
  if (!hasModel(names, chosen)) await pullModel(settings, chosen, ui);
  if (!(await canUseTools(settings, chosen))) {
    throw new CliError(
      `${chosen} cannot use tools, and the agents need them to write files.`,
      suggestion ? `Choose another with --model, for example ${suggestion.name}.` : "Choose another with --model.",
    );
  }
  return chosen;
}

/**
 * @param {string} provider
 * @param {Settings} settings
 * @param {{ model?: string, ui: import("./ui.mjs").Ui, yes: boolean }} options
 * @returns {Promise<{ model: string, key: string }>}
 */
async function chooseHosted(provider, settings, { model, ui, yes }) {
  const hosted = HOSTED[provider];
  const ask = ui.interactive && !yes;
  let key = settings[hosted.key];
  if (!key) {
    if (!ask) {
      throw new CliError(`${hosted.title} needs a key.`, `Set ${hosted.key} and run this again. Keys: ${hosted.keys}`);
    }
    ui.print(`\n  Your key from ${hosted.keys}. It is saved on this machine only.`);
    key = await ui.ask(`${hosted.title} key:`, { hidden: true });
    if (!key) throw new CliError("No key was given.");
    if (/[\s"]/.test(key)) throw new CliError("That does not look like a key.");
  }
  let chosen = model || (settings.MODEL_PROVIDER === provider ? settings.MODEL : "") || "";
  if (!chosen && ask) {
    const data = await request(`${hosted.base(settings)}/models`, { key, timeoutMs: LIST_TIMEOUT_MS }).catch(() => null);
    /** @type {string[]} */
    const names = (data?.data ?? [])
      .filter((/** @type {any} */ entry) => !entry.supported_parameters || entry.supported_parameters.includes("tools"))
      .map((/** @type {any} */ entry) => entry.id);
    ui.print("\n  Which model? Type its name, or a part of it to search.");
    while (!chosen) {
      const answer = (await ui.ask(hosted.suggested ? `Model, or Enter for ${hosted.suggested}:` : "Model:")) || hosted.suggested || "";
      const found = names.filter((name) => name.toLowerCase().includes(answer.toLowerCase()));
      if (names.length === 0 || names.includes(answer)) chosen = answer;
      else if (answer && found.length === 0) ui.print("  Nothing matches that.");
      else for (const name of found.slice(0, SUGGESTIONS)) ui.print(`    ${name}`);
    }
  }
  chosen ||= hosted.suggested ?? "";
  if (!chosen) throw new CliError(`Which ${hosted.title} model?`, "Name one with --model.");
  return { model: chosen, key };
}

/**
 * Makes sure there is a model that answers. Asks only for what is missing.
 * @param {import("./config.mjs").Config} config
 * @param {{ provider?: string, model?: string, yes: boolean, memoryGb: number, ui: import("./ui.mjs").Ui }} options
 * @returns {Promise<Selection>}
 */
export async function ensureModel(config, options) {
  const { ui, yes } = options;
  const current = currentSelection(config.settings);
  const unchanged =
    current &&
    (options.provider ?? current.provider) === current.provider &&
    (options.model ?? current.model) === current.model;
  const id = (/** @type {Selection} */ selection) => `${selection.provider}:${selection.model}`;

  if (unchanged) {
    if (current.provider === "ollama") {
      await chooseLocal(config.settings, { ...options, model: current.model });
    }
    if (config.saved[TESTED] === id(current)) {
      ui.line("ok", "Model", `${current.model}, ${current.provider}`);
      return current;
    }
  }

  const local = await ollamaModels(config.settings);
  let provider = options.provider ?? (unchanged || options.model ? config.settings.MODEL_PROVIDER : undefined);
  if (!provider && ui.interactive && !yes) {
    provider = await ui.choose("Which model should the agents use?", [
      {
        label: "On this machine",
        detail: local ? `Ollama, ${local.length} model${local.length === 1 ? "" : "s"}` : "needs Ollama, which is not running",
        value: "ollama",
      },
      { label: "OpenRouter", detail: "your own key; many models", value: "openrouter" },
      { label: "RunAnywhere", detail: "your own key; open models", value: "runanywhere" },
    ]);
    ui.print();
  }
  if (!provider) {
    const withKey = Object.keys(HOSTED).find((name) => config.settings[HOSTED[name].key]);
    provider = local?.length ? "ollama" : (withKey ?? "ollama");
  }

  /** @type {Selection} */
  let selection;
  /** @type {Settings} */
  const changes = {};
  if (provider === "ollama") {
    const model = options.model ?? (unchanged ? current.model : undefined);
    selection = { provider, model: await chooseLocal(config.settings, { ...options, model }) };
  } else {
    const answer = await chooseHosted(provider, config.settings, options);
    selection = { provider, model: answer.model };
    // A key from the shell or from .env stays where the user put it.
    if (!config.fixed.has(HOSTED[provider].key)) changes[HOSTED[provider].key] = answer.key;
  }
  Object.assign(changes, settingsFor(selection));

  const used = { ...config.settings, ...changes };
  await ui.step(
    "Model",
    async (progress) => {
      progress(`asking ${selection.model} for one word`);
      await testModel(used, selection);
    },
    () => `${selection.model}, ${selection.provider}, answers`,
  );
  saveSettings(config, { ...changes, [TESTED]: id(selection) });
  return selection;
}
