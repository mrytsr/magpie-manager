/**
 * Unit tests for backend/parse.mjs — samples are real captured output
 * from magpie v0.1.5807 on this machine.
 *
 * Run: node --test magpie-manager/test/parse.test.mjs
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLs, parseModels, parseProfiles, parseProviders, parsePresets, parseAgentIds, collectProvidersFromConfig, suggestPreset, parseJsonc, maskSecrets } from "../backend/parse.mjs";

const LS_SAMPLE = `  Claude Code       deepseek-v4-flash  ·  effort —                    ~/.claude/settings.json
  Codex             minimax-m3  ·  effort —                           ~/.codex/config.toml
  Gemini CLI        auth —  ·  —                                      ~/.gemini/settings.json
  Antigravity CLI   —  ·  effort —                                    ~/.gemini/antigravity-cli/settings.json
  OpenCode          —  ·  small —  ·  effort —                        ~/.config/opencode/opencode.jsonc
  Pi                magpie/workbuddy/glm-5.3-flash  ·  thinking high  ~/.pi/agent/settings.json
  Cursor CLI        —                                                 ~/.cursor/cli-config.json
  DeepSeek Harness  —  ·  thinking —                                  ~/.dsh/profiles/web/cordis.patch.yml
  Kimi Code         ark/glm-5.3-flash  ·  thinking high               ~/.kimi-code/config.toml
  Cline             CLI not found                                     ~/.cline/data/settings/providers.json
  ZCode             provider —                                        ~/.zcode/v2/config.json
  OpenClaw          codeg-arkrj2-4c5a2ae8305ab8bb/glm-5.3-flash       ~/.openclaw/openclaw.json
  MiniMax Code      minimax/MiniMax-M3                                ~/.minimax/config.yaml
2026/12/10 02:02:24 plugin: host starts with no proxy NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt`;

test("parseLs: parses all agent rows and skips log lines", () => {
  const { ok, agents, raw } = parseLs(LS_SAMPLE);
  assert.equal(ok, true);
  assert.equal(raw, undefined);
  assert.equal(agents.length, 13);
  assert.equal(agents[0].name, "Claude Code");
  assert.equal(agents[0].model, "deepseek-v4-flash");
  assert.equal(agents[0].effort, null);
  assert.equal(agents[0].configPath, "~/.claude/settings.json");
  assert.equal(agents[0].connected, false); // model does not contain "magpie/"
});

test("parseLs: null-model agents are not connected", () => {
  const { agents } = parseLs(LS_SAMPLE);
  const gemini = agents.find((a) => a.name === "Gemini CLI");
  assert.equal(gemini.model, null);
  assert.equal(gemini.connected, false);
  const cursor = agents.find((a) => a.name === "Cursor CLI");
  assert.equal(cursor.model, null);
  assert.equal(cursor.connected, false);
});

test("parseLs: CLI-not-found and thinking segments", () => {
  const { agents } = parseLs(LS_SAMPLE);
  const cline = agents.find((a) => a.name === "Cline");
  assert.equal(cline.connected, false);
  assert.equal(/CLI not found/i.test(cline.statusText), true);

  const pi = agents.find((a) => a.name === "Pi");
  assert.equal(pi.model, "magpie/workbuddy/glm-5.3-flash");
  assert.equal(pi.thinking, "high");
  assert.equal(pi.id, "pi");

  const kimi = agents.find((a) => a.name === "Kimi Code");
  assert.equal(kimi.id, "kimi");
  assert.equal(kimi.thinking, "high");

  const opencode = agents.find((a) => a.name === "OpenCode");
  assert.equal(opencode.model, null); // "small —" segment must not become the model
});

test("parseLs: garbage input degrades to raw without throwing", () => {
  const r = parseLs("magpie: unknown command\nsomething else");
  assert.equal(r.ok, false);
  assert.equal(r.agents.length, 0);
  assert.ok(Array.isArray(r.raw));
});

const MODELS_SAMPLE = `  WorkBuddy
  workbuddy/glm-5.3-flash  GLM-5.3-Flash  low/high/max
  pi is shown every provider's models · magpie visible pi <family>,… narrows it
  WorkBuddy: 17 more models in its list, not exposed (not picked): auto, hy4std, hy4flash-free, hy4flash, minimax-m4, deepseek-v4.1-flash … 11 more
    magpie provider models workbuddy +<model> exposes one
  http://127.0.0.1:3425/v1`;

test("parseModels: extracts model ids, names and efforts", () => {
  const { ok, models } = parseModels(MODELS_SAMPLE);
  assert.equal(ok, true);
  assert.equal(models.length, 1);
  assert.equal(models[0].id, "workbuddy/glm-5.3-flash");
  assert.equal(models[0].name, "GLM-5.3-Flash");
  assert.deepEqual(models[0].efforts, ["low", "high", "max"]);
  assert.equal(models[0].provider, "WorkBuddy");
});

test("parseModels: commentary lines are not models", () => {
  const { ok, models } = parseModels(MODELS_SAMPLE);
  assert.equal(ok, true);
  assert.equal(models.some((m) => /magpie visible/.test(m.id || "")), false);
  assert.equal(models.some((m) => (m.id || "").startsWith("http")), false);
});

test("parseProfiles: empty state", () => {
  const r = parseProfiles("no profiles yet · magpie save <name>");
  assert.equal(r.ok, true);
  assert.deepEqual(r.profiles, []);
});

test("parseProfiles: listed profile line (✓ name  detail)", () => {
  const r = parseProfiles(
    "✓ codexhost-e2e-test  claude deepseek-v4-flash · cline deepseek-v4-flash · pi magpie/workbuddy/glm-5.3-flash",
  );
  assert.equal(r.ok, true);
  assert.equal(r.profiles.length, 1);
  assert.equal(r.profiles[0].name, "codexhost-e2e-test");
  assert.match(r.profiles[0].detail, /pi magpie\/workbuddy/);
});

const PROVIDERS_SAMPLE = `  WorkBuddy  workbuddy  copilot.tencent.com  ● signed in as 唐小J  1 of 18 models · fetched 20m ago  ← Pi`;

test("parseProviders: full row with sign-in, models and users", () => {
  const { ok, providers } = parseProviders(PROVIDERS_SAMPLE);
  assert.equal(ok, true);
  assert.equal(providers.length, 1);
  const p = providers[0];
  assert.equal(p.name, "WorkBuddy");
  assert.equal(p.id, "workbuddy");
  assert.equal(p.host, "copilot.tencent.com");
  assert.equal(p.signedIn, true);
  assert.equal(p.user, "唐小J");
  assert.equal(p.modelsExposed, 1);
  assert.equal(p.modelsTotal, 18);
  assert.equal(p.fetchedAgo, "20m ago");
  assert.deepEqual(p.agents, ["Pi"]);
});

test("parseProviders: minimal row and not-signed-in state degrade safely", () => {
  const { ok, providers } = parseProviders("  Foo  foo  api.foo.com  ○");
  assert.equal(ok, true);
  assert.equal(providers[0].signedIn, false);
  assert.equal(providers[0].user, null);
  assert.equal(providers[0].modelsTotal, null);
  assert.deepEqual(providers[0].agents, []);

  const bad = parseProviders("total nonsense\nno columns here");
  assert.equal(bad.ok, false);
});

test("parseAgentIds: extracts the authoritative id list from the error text", () => {
  const ids = parseAgentIds(
    'magpie: unknown agent "__probe__" (try: agy, aionui, air, air-ide, claude, codex, pi, zed)',
  );
  assert.deepEqual(ids.slice(0, 4), ["agy", "aionui", "air", "air-ide"]);
  assert.ok(ids.includes("pi"));
  assert.deepEqual(parseAgentIds("nothing to see"), []);
});

test("maskSecrets: masks key=value, sk- keys and Bearer tokens", () => {
  const out = maskSecrets(
    [
      "provider add deepseek api_key=sk-abcdef1234567890xyz",
      "Authorization: Bearer eyJhbGciOi.abcdef",
      'gateway_key: "verysecretvalue123"',
      "normal line with token count 42", // word "token" but no assignment → untouched
    ].join("\n"),
  );
  assert.match(out, /api_key=\*\*\*/);
  assert.doesNotMatch(out, /sk-abcdef1234567890xyz/);
  assert.match(out, /Bearer \*\*\*/);
  assert.match(out, /gateway_key: "\*\*\*/);
  assert.match(out, /normal line with token count 42/);
});

test("parsePresets: rows and sections", () => {
  const r = parsePresets(
    "partners (sponsors)\n  WorkBuddy  workbuddy  magpie provider add workbuddy <key>\nvendors\n  DeepSeek  deepseek  magpie provider add deepseek <key>\n  Google Vertex AI  google-vertex  magpie provider add google-vertex project=<project id>"
  );
  assert.equal(r.ok, true);
  assert.equal(r.presets.length, 3);
  assert.equal(r.presets[0].id, "workbuddy");
  assert.equal(r.presets[0].section, "partners");
  assert.equal(r.presets[2].id, "google-vertex");
});

test("suggestPreset: known hosts", () => {
  assert.equal(suggestPreset("https://ark.cn-beijing.volces.com/api/plan/v3"), "volcengine");
  assert.equal(suggestPreset("https://api.deepseek.com/v1"), "deepseek");
  assert.equal(suggestPreset("https://example.com/v1"), null);
});

test("collectProvidersFromConfig: walks nested providers, skips magpie urls", () => {
  const cfg = {
    providers: {
      arkcj2: { baseUrl: "https://ark.cn-beijing.volces.com/api/plan/v3", apiKey: "ark-abcdef123456", models: [{ id: "glm-5.3-flash" }] },
      magpie: { baseUrl: "http://127.0.0.1:3425/v1", apiKey: "sk-local-magpie", models: ["glm-5.3-flash"] },
    },
    other: { url: "https://api.deepseek.com/v1", key: "sk-deepseek-9999" },
  };
  const found = collectProvidersFromConfig(cfg, "~/.pi/agent/models.json.before-magpie");
  assert.equal(found.length, 2);
  assert.equal(found[0].name, "arkcj2");
  assert.equal(found[0].models[0], "glm-5.3-flash");
  assert.equal(suggestPreset(found[0].url), "volcengine");
});

test("parseJsonc: strips comments", () => {
  assert.deepEqual(parseJsonc('{ /* x */ "a": 1 } // tail'), { a: 1 });
});
