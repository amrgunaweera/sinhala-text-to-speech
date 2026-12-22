import express from 'express';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

// Working directory for static assets
const currentDir = typeof __dirname !== 'undefined' ? __dirname : process.cwd();

// 1. Resolve .env from multiple search locations (current dir, next to .exe, or AppData)
function loadEnv() {
  const possiblePaths = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '.env.local'),
  ];

  if (process.execPath) {
    const exeDir = path.dirname(process.execPath);
    possiblePaths.push(path.resolve(exeDir, '.env'));
    possiblePaths.push(path.resolve(exeDir, '.env.local'));
  }

  for (const envPath of possiblePaths) {
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath });
      break;
    }
  }
}
loadEnv();

function getAppConfigDir(): string {
  const appData =
    process.env.APPDATA ||
    (process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Preferences')
      : path.join(os.homedir(), '.config'));
  const configDir = path.join(appData, 'SinhalaVoiceStudio');
  if (!fs.existsSync(configDir)) {
    try {
      fs.mkdirSync(configDir, { recursive: true });
    } catch {
      // ignore
    }
  }
  return configDir;
}

// User data config file for in-app saved settings
function getUserConfigPath(): string {
  return path.join(getAppConfigDir(), 'settings.json');
}

function getUsageFilePath(): string {
  return path.join(getAppConfigDir(), 'usage.json');
}

interface DailyUsageRecord {
  date: string;
  requestsToday: number;
  charsToday: number;
}

const minuteRequestTimestamps: number[] = [];

function getTodayDateKey(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function loadDailyUsage(): DailyUsageRecord {
  const today = getTodayDateKey();
  try {
    const filePath = getUsageFilePath();
    if (fs.existsSync(filePath)) {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (data && data.date === today) {
        return {
          date: today,
          requestsToday: Number(data.requestsToday) || 0,
          charsToday: Number(data.charsToday) || 0,
        };
      }
    }
  } catch {
    // ignore
  }
  return { date: today, requestsToday: 0, charsToday: 0 };
}

function recordApiUsage(chars: number) {
  const now = Date.now();
  minuteRequestTimestamps.push(now);
  while (minuteRequestTimestamps.length > 0 && now - minuteRequestTimestamps[0] > 60_000) {
    minuteRequestTimestamps.shift();
  }

  const current = loadDailyUsage();
  const updated: DailyUsageRecord = {
    date: current.date,
    requestsToday: current.requestsToday + 1,
    charsToday: current.charsToday + Math.max(0, chars),
  };

  try {
    fs.writeFileSync(getUsageFilePath(), JSON.stringify(updated, null, 2), 'utf8');
  } catch {
    // ignore persistence errors
  }
}

function getUsageSnapshot() {
  const now = Date.now();
  while (minuteRequestTimestamps.length > 0 && now - minuteRequestTimestamps[0] > 60_000) {
    minuteRequestTimestamps.shift();
  }
  const daily = loadDailyUsage();
  return {
    totalRequestsToday: daily.requestsToday,
    totalCharsToday: daily.charsToday,
    requestsThisMinute: minuteRequestTimestamps.length,
  };
}

let inMemoryApiKeys: string[] = [];
let activeWorkingKey: string | null = null;

type KeyHealthStatus = 'untested' | 'working' | 'quota_exceeded' | 'invalid';

interface KeyHealth {
  status: KeyHealthStatus;
  cooldownUntil?: number;
  lastError?: string;
  updatedAt: number;
}

const keyHealthMap = new Map<string, KeyHealth>();

function normalizeKeyList(keys: unknown): string[] {
  if (!Array.isArray(keys)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of keys) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        result.push(trimmed);
      }
    }
  }
  return result;
}

function getEnvApiKeys(): string[] {
  const raw = process.env.GEMINI_API_KEY || '';
  return raw
    .split(/[\r\n,]+/)
    .map((k) => k.trim())
    .filter(Boolean);
}

function loadSavedApiKeys(): string[] {
  try {
    const configPath = getUserConfigPath();
    if (fs.existsSync(configPath)) {
      const data = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (data && Array.isArray(data.apiKeys)) {
        return normalizeKeyList(data.apiKeys);
      }
      if (data && typeof data.apiKey === 'string' && data.apiKey.trim()) {
        return [data.apiKey.trim()];
      }
    }
  } catch {
    // ignore
  }
  return [];
}

function saveCustomApiKeys(keys: string[]) {
  inMemoryApiKeys = normalizeKeyList(keys);
  if (activeWorkingKey && !inMemoryApiKeys.includes(activeWorkingKey)) {
    activeWorkingKey = null;
  }
  try {
    const configPath = getUserConfigPath();
    fs.writeFileSync(
      configPath,
      JSON.stringify(
        {
          apiKeys: inMemoryApiKeys,
          apiKey: inMemoryApiKeys[0] || null,
          updatedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      'utf8'
    );
  } catch (err) {
    console.error('Failed to persist user settings:', err);
  }
}

inMemoryApiKeys = loadSavedApiKeys();

export function getCandidateApiKeys(customKeys?: string[] | null, customSingleKey?: string | null): string[] {
  const combined: string[] = [];
  if (customSingleKey && customSingleKey.trim()) {
    combined.push(customSingleKey.trim());
  }
  if (customKeys && customKeys.length > 0) {
    combined.push(...customKeys);
  } else if (inMemoryApiKeys.length > 0) {
    combined.push(...inMemoryApiKeys);
  }
  combined.push(...getEnvApiKeys());
  return normalizeKeyList(combined);
}

export function getActiveApiKey(customKey?: string | null): string | null {
  const candidates = getCandidateApiKeys(null, customKey);
  if (activeWorkingKey && candidates.includes(activeWorkingKey)) {
    return activeWorkingKey;
  }
  return candidates[0] || null;
}

export function getApiKeySource(): 'header' | 'in-app' | 'env' | 'none' {
  if (inMemoryApiKeys.length > 0) return 'in-app';
  if (getEnvApiKeys().length > 0) return 'env';
  return 'none';
}

export function getMaskedApiKey(key?: string | null): string {
  const active = key || getActiveApiKey();
  if (!active) return '';
  if (active.length <= 8) return '****';
  return `${active.substring(0, 4)}...${active.substring(active.length - 4)}`;
}

function parseHeaderApiKeys(req: express.Request): { keys: string[]; singleKey: string | null } {
  let keys: string[] = [];
  const headerList = req.headers['x-gemini-api-keys'];
  if (typeof headerList === 'string' && headerList.trim()) {
    try {
      const parsed = JSON.parse(headerList);
      keys = normalizeKeyList(parsed);
    } catch {
      keys = normalizeKeyList(headerList.split(','));
    }
  } else if (Array.isArray(req.body?.apiKeys)) {
    keys = normalizeKeyList(req.body.apiKeys);
  }

  const singleHeader = req.headers['x-gemini-api-key'];
  const singleKey =
    (typeof singleHeader === 'string' && singleHeader.trim()) ||
    (typeof req.body?.apiKey === 'string' && req.body.apiKey.trim()) ||
    null;

  return { keys, singleKey };
}

function orderKeysByHealth(keys: string[]): string[] {
  const now = Date.now();
  const ready: string[] = [];
  const cooling: { key: string; until: number }[] = [];
  const invalid: string[] = [];

  for (const key of keys) {
    const health = keyHealthMap.get(key);
    if (!health || health.status === 'working' || health.status === 'untested') {
      ready.push(key);
    } else if (health.status === 'quota_exceeded') {
      if (!health.cooldownUntil || health.cooldownUntil <= now) {
        ready.push(key);
      } else {
        cooling.push({ key, until: health.cooldownUntil });
      }
    } else if (health.status === 'invalid') {
      invalid.push(key);
    }
  }

  if (activeWorkingKey) {
    const idx = ready.indexOf(activeWorkingKey);
    if (idx > 0) {
      ready.splice(idx, 1);
      ready.unshift(activeWorkingKey);
    }
  }

  cooling.sort((a, b) => a.until - b.until);
  return [...ready, ...cooling.map((c) => c.key), ...invalid];
}

async function executeWithKeyFailover<T>(
  candidateKeys: string[],
  fallbackErrorMessage: string,
  task: (apiKey: string) => Promise<T>
): Promise<{ result: T; usedKey: string; attempts: number }> {
  const orderedKeys = orderKeysByHealth(candidateKeys);
  let lastFriendly: FriendlyError | null = null;
  let attempts = 0;

  for (const key of orderedKeys) {
    attempts++;
    try {
      const result = await task(key);
      keyHealthMap.set(key, {
        status: 'working',
        updatedAt: Date.now(),
      });
      activeWorkingKey = key;
      return { result, usedKey: key, attempts };
    } catch (err: any) {
      const friendly = formatGeminiError(err, fallbackErrorMessage);
      lastFriendly = friendly;

      if (friendly.code === 'QUOTA_EXCEEDED') {
        const retrySecs = friendly.usageInfo?.retryAfterSeconds || 60;
        keyHealthMap.set(key, {
          status: 'quota_exceeded',
          cooldownUntil: Date.now() + retrySecs * 1000,
          lastError: friendly.message,
          updatedAt: Date.now(),
        });
        if (activeWorkingKey === key) activeWorkingKey = null;
        console.warn(
          `API key ${getMaskedApiKey(key)} hit quota limit; trying next key if available.`
        );
        continue;
      }

      if (friendly.code === 'AUTH_ERROR') {
        keyHealthMap.set(key, {
          status: 'invalid',
          lastError: friendly.message,
          updatedAt: Date.now(),
        });
        if (activeWorkingKey === key) activeWorkingKey = null;
        console.warn(
          `API key ${getMaskedApiKey(key)} failed auth; trying next key if available.`
        );
        continue;
      }

      // Non-key errors (invalid input, network error, etc.) should not cycle keys
      throw Object.assign(new Error(friendly.message), { friendly });
    }
  }

  if (lastFriendly) {
    const finalFriendly: FriendlyError =
      orderedKeys.length > 1
        ? {
            ...lastFriendly,
            message: `${lastFriendly.message} (Tried all ${orderedKeys.length} configured API keys.)`,
          }
        : lastFriendly;
    throw Object.assign(new Error(finalFriendly.message), { friendly: finalFriendly });
  }

  throw new Error(fallbackErrorMessage);
}

export function createGenAIClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      // Gemini TTS models and audio output are served from the v1beta API.
      // Pin this so an SDK default change cannot route requests to v1.
      apiVersion: 'v1beta',
      headers: {
        'User-Agent': 'sinhala-voice-studio-desktop',
      },
    },
  });
}

interface UsageErrorInfo {
  totalRequestsToday: number;
  totalCharsToday: number;
  requestsThisMinute: number;
  quotaLimit?: number;
  quotaPeriod?: 'minute' | 'day' | 'unknown';
  retryAfterSeconds?: number;
  refreshAtIso?: string;
  refreshLabel?: string;
}

interface FriendlyError {
  status: number;
  title: string;
  message: string;
  code: 'QUOTA_EXCEEDED' | 'AUTH_ERROR' | 'INVALID_INPUT' | 'SERVICE_UNAVAILABLE' | 'NETWORK_ERROR' | 'UNKNOWN';
  usageInfo?: UsageErrorInfo;
}

function getNextPacificMidnight(): Date {
  try {
    const now = new Date();
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(now);

    const getNum = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);
    const hour = getNum('hour') % 24;
    const minute = getNum('minute');
    const second = getNum('second');
    const msSinceMidnight = ((hour * 60 + minute) * 60 + second) * 1000;
    const msUntilMidnight = 24 * 60 * 60 * 1000 - msSinceMidnight;
    return new Date(now.getTime() + msUntilMidnight);
  } catch {
    return new Date(Date.now() + 24 * 60 * 60 * 1000);
  }
}

function formatDurationShort(totalSeconds: number): string {
  const secs = Math.max(1, Math.ceil(totalSeconds));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  if (mins < 60) return remSecs > 0 ? `${mins}m ${remSecs}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}

function extractRawErrorDetails(error: any): {
  status?: number;
  message: string;
  apiStatus?: string;
  retryAfterSeconds?: number;
  quotaLimit?: number;
  quotaPeriod: 'minute' | 'day' | 'unknown';
} {
  const rawMessage = typeof error?.message === 'string' ? error.message : String(error || '');
  let status: number | undefined =
    typeof error?.status === 'number'
      ? error.status
      : typeof error?.code === 'number'
        ? error.code
        : undefined;
  let message = rawMessage;
  let apiStatus: string | undefined = typeof error?.status === 'string' ? error.status : undefined;
  let retryAfterSeconds: number | undefined;
  let quotaLimit: number | undefined;
  let quotaText = rawMessage;

  // @google/genai often embeds a JSON payload inside error.message
  const jsonStart = rawMessage.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(rawMessage.slice(jsonStart));
      const inner = parsed?.error ?? parsed;
      if (typeof inner?.code === 'number' && !status) status = inner.code;
      if (typeof inner?.status === 'string') apiStatus = inner.status;
      if (typeof inner?.message === 'string' && inner.message.trim()) {
        message = inner.message.trim();
      }
      if (Array.isArray(inner?.details)) {
        for (const detail of inner.details) {
          if (typeof detail?.retryDelay === 'string') {
            const match = detail.retryDelay.match(/([\d.]+)\s*s/i);
            if (match) retryAfterSeconds = Math.ceil(Number(match[1]));
          }
          if (Array.isArray(detail?.violations)) {
            for (const v of detail.violations) {
              quotaText += ` ${v?.quotaId || ''} ${v?.quotaMetric || ''}`;
              if (v?.quotaValue !== undefined && !Number.isNaN(Number(v.quotaValue))) {
                quotaLimit = Number(v.quotaValue);
              }
            }
          }
        }
      }
    } catch {
      // Ignore JSON parse failures and fall back to rawMessage
    }
  }

  if (retryAfterSeconds === undefined) {
    const retryMatch =
      message.match(/retry in\s+([\d.]+)\s*s/i) ||
      rawMessage.match(/"retryDelay"\s*:\s*"([\d.]+)s"/i);
    if (retryMatch) retryAfterSeconds = Math.ceil(Number(retryMatch[1]));
  }

  if (quotaLimit === undefined) {
    const limitMatch = message.match(/limit:\s*(\d+)/i);
    if (limitMatch) quotaLimit = Number(limitMatch[1]);
  }

  const qLower = quotaText.toLowerCase();
  let quotaPeriod: 'minute' | 'day' | 'unknown' = 'unknown';
  if (qLower.includes('perday') || qLower.includes('per_day') || qLower.includes('per day') || qLower.includes('rpd')) {
    quotaPeriod = 'day';
  } else if (
    qLower.includes('perminute') ||
    qLower.includes('per_minute') ||
    qLower.includes('per minute') ||
    qLower.includes('rpm') ||
    qLower.includes('tpm')
  ) {
    quotaPeriod = 'minute';
  }

  return { status, message, apiStatus, retryAfterSeconds, quotaLimit, quotaPeriod };
}

function formatGeminiError(error: any, fallbackMessage: string): FriendlyError {
  const { status, message, apiStatus, retryAfterSeconds, quotaLimit, quotaPeriod } =
    extractRawErrorDetails(error);
  const lower = message.toLowerCase();

  // 1. Quota / Rate Limit (429)
  if (
    status === 429 ||
    apiStatus === 'RESOURCE_EXHAUSTED' ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('resource_exhausted') ||
    lower.includes('too many requests')
  ) {
    const snapshot = getUsageSnapshot();
    let effectiveRetrySecs = retryAfterSeconds;
    let refreshDate: Date | undefined;
    let refreshLabel: string | undefined;

    if (effectiveRetrySecs && effectiveRetrySecs > 0) {
      refreshDate = new Date(Date.now() + effectiveRetrySecs * 1000);
      const timeStr = refreshDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      refreshLabel = `In ${formatDurationShort(effectiveRetrySecs)} (at ${timeStr})`;
    } else if (quotaPeriod === 'minute') {
      effectiveRetrySecs = 60;
      refreshDate = new Date(Date.now() + 60_000);
      const timeStr = refreshDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      refreshLabel = `In ~1m (around ${timeStr})`;
    } else if (quotaPeriod === 'day') {
      refreshDate = getNextPacificMidnight();
      effectiveRetrySecs = Math.max(1, Math.ceil((refreshDate.getTime() - Date.now()) / 1000));
      const timeStr = refreshDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      refreshLabel = `Daily reset in ${formatDurationShort(effectiveRetrySecs)} (at ${timeStr})`;
    } else {
      refreshLabel = 'Check Google AI Studio for reset time';
    }

    const usageInfo: UsageErrorInfo = {
      ...snapshot,
      ...(quotaLimit !== undefined ? { quotaLimit } : {}),
      quotaPeriod,
      ...(effectiveRetrySecs !== undefined ? { retryAfterSeconds: effectiveRetrySecs } : {}),
      ...(refreshDate ? { refreshAtIso: refreshDate.toISOString() } : {}),
      refreshLabel,
    };

    if (lower.includes('billing') || lower.includes('free_tier') || quotaLimit === 0) {
      return {
        status: 429,
        title: 'Usage Limit Reached',
        message:
          'Your Gemini API quota is exhausted or not enabled for this model. Check your plan and usage limits in Google AI Studio, or try again after the reset.',
        code: 'QUOTA_EXCEEDED',
        usageInfo,
      };
    }

    const waitHint =
      effectiveRetrySecs && effectiveRetrySecs > 0
        ? `It will refresh ${refreshLabel?.toLowerCase()}.`
        : 'Please wait a moment and try again, or check your usage limits in Google AI Studio.';

    return {
      status: 429,
      title: 'Usage Limit Reached',
      message: `You've hit the Gemini API usage limit. ${waitHint}`,
      code: 'QUOTA_EXCEEDED',
      usageInfo,
    };
  }

  // 2. Authentication / API Key / Permission (401, 403)
  if (
    status === 401 ||
    status === 403 ||
    apiStatus === 'UNAUTHENTICATED' ||
    apiStatus === 'PERMISSION_DENIED' ||
    lower.includes('api key') ||
    lower.includes('api_key_invalid') ||
    lower.includes('permission denied') ||
    lower.includes('unauthenticated')
  ) {
    if (lower.includes('expired') || lower.includes('invalid') || lower.includes('not valid') || status === 401) {
      return {
        status: 401,
        title: 'Invalid API Key',
        message: 'Your Gemini API key appears to be invalid or expired. Please update your API key in Settings.',
        code: 'AUTH_ERROR',
      };
    }
    return {
      status: 403,
      title: 'Access Denied',
      message:
        'Your Gemini API key does not have permission to use this model. Please check your API key settings in Google AI Studio.',
      code: 'AUTH_ERROR',
    };
  }

  // 3. Input / Content / Safety (400)
  if (
    status === 400 ||
    apiStatus === 'INVALID_ARGUMENT' ||
    lower.includes('token') ||
    lower.includes('too long') ||
    lower.includes('safety') ||
    lower.includes('blocked')
  ) {
    if (lower.includes('safety') || lower.includes('blocked') || lower.includes('prohibited')) {
      return {
        status: 400,
        title: 'Content Not Allowed',
        message: 'This text could not be processed because it triggered a safety filter. Try rephrasing it.',
        code: 'INVALID_INPUT',
      };
    }
    if (lower.includes('token') || lower.includes('too long') || lower.includes('exceeds')) {
      return {
        status: 400,
        title: 'Text Too Long',
        message: 'Your text is too long to synthesize at once. Try splitting it into shorter paragraphs.',
        code: 'INVALID_INPUT',
      };
    }
    return {
      status: 400,
      title: 'Invalid Request',
      message: 'The request could not be processed. Please check your text and voice settings and try again.',
      code: 'INVALID_INPUT',
    };
  }

  // A 404 usually means the model or API endpoint is unavailable to this key.
  // Keep the provider detail visible instead of reporting a temporary outage.
  if (status === 404) {
    return {
      status: 404,
      title: 'Gemini Model Not Available',
      message: `Gemini could not find or grant access to the speech model. ${message}`,
      code: 'MODEL_NOT_FOUND',
    };
  }

  // 4. Service Unavailable / Overloaded (500, 502, 503, 504)
  if (
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    apiStatus === 'UNAVAILABLE' ||
    apiStatus === 'DEADLINE_EXCEEDED' ||
    lower.includes('overloaded') ||
    lower.includes('unavailable') ||
    lower.includes('timeout') ||
    lower.includes('deadline')
  ) {
    return {
      status: status && status >= 500 ? status : 503,
      title: 'Service Temporarily Busy',
      message: 'The Gemini speech service is temporarily busy or unavailable. Please wait a few seconds and try again.',
      code: 'SERVICE_UNAVAILABLE',
    };
  }

  // 5. Network / Connectivity
  if (
    lower.includes('enotfound') ||
    lower.includes('econnrefused') ||
    lower.includes('etimedout') ||
    lower.includes('fetch failed') ||
    lower.includes('network')
  ) {
    return {
      status: 503,
      title: 'Connection Error',
      message: 'Could not reach Google Gemini servers. Please check your internet connection and try again.',
      code: 'NETWORK_ERROR',
    };
  }

  return {
    status: 500,
    title: 'Something Went Wrong',
    message: fallbackMessage,
    code: 'UNKNOWN',
  };
}

export function createApp() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  // Settings APIs
  app.get('/api/settings/status', (_req, res) => {
    const envKeys = getEnvApiKeys();
    const activeKey = getActiveApiKey();
    res.json({
      hasApiKey: !!activeKey,
      hasEnvKey: envKeys.length > 0,
      source: getApiKeySource(),
      maskedKey: getMaskedApiKey(activeKey),
      apiKeysCount: inMemoryApiKeys.length,
      maskedKeys: inMemoryApiKeys.map((k) => ({
        masked: getMaskedApiKey(k),
        status: keyHealthMap.get(k)?.status || 'untested',
        isActive: activeWorkingKey === k,
      })),
    });
  });

  app.post('/api/settings/save', (req, res) => {
    const { apiKey, apiKeys } = req.body;
    if (Array.isArray(apiKeys)) {
      saveCustomApiKeys(apiKeys);
    } else {
      saveCustomApiKeys(typeof apiKey === 'string' && apiKey.trim() ? [apiKey] : []);
    }
    const envKeys = getEnvApiKeys();
    const activeKey = getActiveApiKey();
    res.json({
      success: true,
      hasApiKey: !!activeKey,
      hasEnvKey: envKeys.length > 0,
      source: getApiKeySource(),
      maskedKey: getMaskedApiKey(activeKey),
      apiKeysCount: inMemoryApiKeys.length,
    });
  });

  app.post('/api/settings/test', async (req, res) => {
    try {
      const customKey =
        (req.headers['x-gemini-api-key'] as string) || req.body?.apiKey || null;
      const apiKey = customKey?.trim() || getActiveApiKey();

      if (!apiKey) {
        return res.status(400).json({
          success: false,
          error: 'No Gemini API key provided to test.',
        });
      }

      const client = createGenAIClient(apiKey);
      const response = await client.models.generateContent({
        model: 'gemini-3.8-flash-lite-tts',
        contents: 'Say OK.',
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Kore' },
            },
          },
        },
      });

      keyHealthMap.set(apiKey, {
        status: 'working',
        updatedAt: Date.now(),
      });

      if (response?.candidates?.[0]?.content?.parts?.some((part) => part.inlineData?.data)) {
        return res.json({ success: true, message: 'API key is valid and connected!' });
      }
      return res.status(502).json({
        success: false,
        error: 'Gemini accepted the request but returned no audio. Please try again.',
      });
    } catch (err: any) {
      console.error('API key test error:', err);
      const friendly = formatGeminiError(
        err,
        'Authentication failed. Please check your Gemini API key and try again.'
      );
      const testedKey =
        ((req.headers['x-gemini-api-key'] as string) || req.body?.apiKey || '').trim();
      if (testedKey) {
        if (friendly.code === 'QUOTA_EXCEEDED') {
          keyHealthMap.set(testedKey, {
            status: 'quota_exceeded',
            cooldownUntil: Date.now() + (friendly.usageInfo?.retryAfterSeconds || 60) * 1000,
            lastError: friendly.message,
            updatedAt: Date.now(),
          });
        } else if (friendly.code === 'AUTH_ERROR') {
          keyHealthMap.set(testedKey, {
            status: 'invalid',
            lastError: friendly.message,
            updatedAt: Date.now(),
          });
        }
      }
      res.status(friendly.status).json({
        success: false,
        // The friendly category can hide the cause (for example, model access
        // restrictions reported as a generic 503). Include Google's detail so
        // the Settings test can tell the user what actually failed.
        error: `${friendly.message} Gemini response: ${extractRawErrorDetails(err).message}`,
        errorTitle: friendly.title,
        errorCode: friendly.code,
        ...(friendly.usageInfo ? { usageInfo: friendly.usageInfo } : {}),
      });
    }
  });

  // TTS Generation API
  app.post('/api/tts/generate', async (req, res) => {
    try {
      const { text, voiceName = 'Kore', style = '' } = req.body;
      const { keys, singleKey } = parseHeaderApiKeys(req);
      const candidateKeys = getCandidateApiKeys(keys, singleKey);

      if (!text || typeof text !== 'string' || !text.trim()) {
        return res.status(400).json({ error: 'Text prompt is required.' });
      }

      if (candidateKeys.length === 0) {
        return res.status(401).json({
          error:
            'Gemini API key is missing. Please click "Set API Key" in the top bar or provide GEMINI_API_KEY.',
        });
      }

      const promptText = text.trim();
      const contents: any[] = [
        {
          role: 'user',
          parts: [
            {
              text: promptText,
              ...(style ? { speechMetadata: { style } } : {}),
            },
          ],
        },
      ];

      const { result: response, usedKey } = await executeWithKeyFailover(
        candidateKeys,
        'Could not generate speech right now. Please try again in a moment.',
        async (apiKey) => {
          const ai = createGenAIClient(apiKey);
          return ai.models.generateContent({
            model: 'gemini-3.8-flash-lite-tts',
            contents,
            config: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: voiceName || 'Kore' },
                },
              },
            },
          });
        }
      );

      recordApiUsage(promptText.length);

      const base64Audio =
        response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!base64Audio) {
        return res.status(502).json({
          error: 'No audio was returned for this text. Please try again or adjust your text.',
          errorTitle: 'No Audio Generated',
          errorCode: 'SERVICE_UNAVAILABLE',
        });
      }

      res.json({
        audio: base64Audio,
        mimeType: 'audio/wav',
        usedKeyMasked: getMaskedApiKey(usedKey),
      });
    } catch (error: any) {
      console.error('Error generating Sinhala audio:', error);
      const friendly: FriendlyError =
        error?.friendly ||
        formatGeminiError(
          error,
          'Could not generate speech right now. Please try again in a moment.'
        );
      res.status(friendly.status).json({
        error: friendly.message,
        errorTitle: friendly.title,
        errorCode: friendly.code,
        ...(friendly.usageInfo ? { usageInfo: friendly.usageInfo } : {}),
      });
    }
  });

  // AI Singlish to Sinhala transliteration & text enhancer
  app.post('/api/tts/singlish-to-sinhala', async (req, res) => {
    try {
      const { text } = req.body;
      const { keys, singleKey } = parseHeaderApiKeys(req);
      const candidateKeys = getCandidateApiKeys(keys, singleKey);

      if (!text || typeof text !== 'string' || !text.trim()) {
        return res.status(400).json({ error: 'Text is required.' });
      }

      if (candidateKeys.length === 0) {
        return res.status(401).json({
          error:
            'Gemini API key is missing. Please configure your key in Settings or in a .env file.',
        });
      }

      const trimmedText = text.trim();
      const { result: response } = await executeWithKeyFailover(
        candidateKeys,
        'Could not transliterate text right now. Please try again.',
        async (apiKey) => {
          const ai = createGenAIClient(apiKey);
          return ai.models.generateContent({
            model: 'gemini-3.8-flash',
            contents: `You are an expert Sinhala linguist and transliteration engine.
Convert the following romanized Singlish text into natural, accurate Sinhala script (Unicode).
Rules:
- Output ONLY the converted Sinhala text.
- Do NOT wrap in quotes, do not output explanations, markdown bolding, or headers.
- Maintain punctuation and formatting.
- If the text contains English technical terms, keep them phonetically natural in Sinhala or preserved as appropriate.

Text to convert:
${trimmedText}`,
          });
        }
      );

      recordApiUsage(trimmedText.length);

      const converted = response.text?.trim() || text;
      res.json({ convertedText: converted });
    } catch (error: any) {
      console.error('Transliteration error:', error);
      const friendly: FriendlyError =
        error?.friendly ||
        formatGeminiError(
          error,
          'Could not transliterate text right now. Please try again.'
        );
      res.status(friendly.status).json({
        error: friendly.message,
        errorTitle: friendly.title,
        errorCode: friendly.code,
        ...(friendly.usageInfo ? { usageInfo: friendly.usageInfo } : {}),
      });
    }
  });

  return app;
}

export async function startServer(port = Number(process.env.PORT) || 3000) {
  const app = createApp();

  if (process.env.NODE_ENV !== 'production' && !process.env.ELECTRON_PROD) {
    const viteModule = 'vite';
    const { createServer } = await import(/* @vite-ignore */ viteModule);
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    // In production or Electron app, look for dist
    const candidates = [
      path.resolve(currentDir, '../dist'),
      path.resolve(currentDir, 'dist'),
      path.resolve(process.cwd(), 'dist'),
    ];
    let distPath = candidates.find((c) => fs.existsSync(c)) || candidates[0];

    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  return new Promise<{ server: any; port: number }>((resolve, reject) => {
    const server = app.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      console.log(`Sinhala Voice Studio server listening on http://127.0.0.1:${actualPort}`);
      resolve({ server, port: actualPort });
    });
    server.on('error', reject);
  });
}

// Auto start if executed directly
if (process.argv[1] && process.argv[1].endsWith('server.ts')) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
