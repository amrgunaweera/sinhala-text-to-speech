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

let inMemoryApiKey: string | null = null;

function loadSavedApiKey(): string | null {
  try {
    const configPath = getUserConfigPath();
    if (fs.existsSync(configPath)) {
      const data = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (data && typeof data.apiKey === 'string') {
        return data.apiKey.trim();
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function saveCustomApiKey(key: string) {
  inMemoryApiKey = key.trim() || null;
  try {
    const configPath = getUserConfigPath();
    fs.writeFileSync(
      configPath,
      JSON.stringify({ apiKey: inMemoryApiKey, updatedAt: new Date().toISOString() }, null, 2),
      'utf8'
    );
  } catch (err) {
    console.error('Failed to persist user settings:', err);
  }
}

inMemoryApiKey = loadSavedApiKey();

export function getActiveApiKey(customKey?: string | null): string | null {
  if (customKey && customKey.trim()) return customKey.trim();
  if (inMemoryApiKey && inMemoryApiKey.trim()) return inMemoryApiKey.trim();
  if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim()) {
    return process.env.GEMINI_API_KEY.trim();
  }
  return null;
}

export function getApiKeySource(): 'header' | 'in-app' | 'env' | 'none' {
  if (inMemoryApiKey && inMemoryApiKey.trim()) return 'in-app';
  if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim()) return 'env';
  return 'none';
}

export function getMaskedApiKey(key?: string | null): string {
  const active = key || getActiveApiKey();
  if (!active) return '';
  if (active.length <= 8) return '****';
  return `${active.substring(0, 4)}...${active.substring(active.length - 4)}`;
}

export function createGenAIClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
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

  // 4. Service Unavailable / Overloaded / Model Not Found (404, 500, 502, 503, 504)
  if (
    status === 404 ||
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
    const activeKey = getActiveApiKey();
    res.json({
      hasApiKey: !!activeKey,
      source: getApiKeySource(),
      maskedKey: getMaskedApiKey(activeKey),
    });
  });

  app.post('/api/settings/save', (req, res) => {
    const { apiKey } = req.body;
    saveCustomApiKey(typeof apiKey === 'string' ? apiKey : '');
    res.json({
      success: true,
      hasApiKey: !!getActiveApiKey(),
      source: getApiKeySource(),
      maskedKey: getMaskedApiKey(),
    });
  });

  app.post('/api/settings/test', async (req, res) => {
    try {
      const customKey =
        (req.headers['x-gemini-api-key'] as string) || req.body?.apiKey || null;
      const apiKey = getActiveApiKey(customKey);

      if (!apiKey) {
        return res.status(400).json({
          success: false,
          error: 'No Gemini API key provided to test.',
        });
      }

      const client = createGenAIClient(apiKey);
      // Quick test with gemini-2.5-flash or gemini-3.8-flash
      const response = await client.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: 'Reply with the word "OK"',
      });

      if (response && response.text) {
        return res.json({ success: true, message: 'API key is valid and connected!' });
      }
      res.json({ success: true, message: 'Connected successfully.' });
    } catch (err: any) {
      console.error('API key test error:', err);
      const friendly = formatGeminiError(
        err,
        'Authentication failed. Please check your Gemini API key and try again.'
      );
      res.status(friendly.status).json({
        success: false,
        error: friendly.message,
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
      const customKey = (req.headers['x-gemini-api-key'] as string) || req.body?.apiKey;
      const apiKey = getActiveApiKey(customKey);

      if (!text || typeof text !== 'string' || !text.trim()) {
        return res.status(400).json({ error: 'Text prompt is required.' });
      }

      if (!apiKey) {
        return res.status(401).json({
          error:
            'Gemini API key is missing. Please click "Set API Key" in the top bar or provide GEMINI_API_KEY.',
        });
      }

      const ai = createGenAIClient(apiKey);
      const promptText = text.trim();
      recordApiUsage(promptText.length);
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

      const response = await ai.models.generateContent({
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
      });
    } catch (error: any) {
      console.error('Error generating Sinhala audio:', error);
      const friendly = formatGeminiError(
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
      const customKey = (req.headers['x-gemini-api-key'] as string) || req.body?.apiKey;
      const apiKey = getActiveApiKey(customKey);

      if (!text || typeof text !== 'string' || !text.trim()) {
        return res.status(400).json({ error: 'Text is required.' });
      }

      if (!apiKey) {
        return res.status(401).json({
          error:
            'Gemini API key is missing. Please configure your key in Settings or in a .env file.',
        });
      }

      const ai = createGenAIClient(apiKey);
      recordApiUsage(text.trim().length);
      const response = await ai.models.generateContent({
        model: 'gemini-3.8-flash',
        contents: `You are an expert Sinhala linguist and transliteration engine.
Convert the following romanized Singlish text into natural, accurate Sinhala script (Unicode).
Rules:
- Output ONLY the converted Sinhala text.
- Do NOT wrap in quotes, do not output explanations, markdown bolding, or headers.
- Maintain punctuation and formatting.
- If the text contains English technical terms, keep them phonetically natural in Sinhala or preserved as appropriate.

Text to convert:
${text.trim()}`,
      });

      const converted = response.text?.trim() || text;
      res.json({ convertedText: converted });
    } catch (error: any) {
      console.error('Transliteration error:', error);
      const friendly = formatGeminiError(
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