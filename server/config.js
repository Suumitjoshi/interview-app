export function loadConfig(env = process.env) {
  return {
    host: env.HOST || '127.0.0.1',
    port: Number(env.PORT) || 3000,
    google: {
      apiKey: env.GOOGLE_API_KEY?.trim() || '',
      model: env.GOOGLE_MODEL || 'gemini-3.5-flash',
      // Asked in turn when the one before is slow or refuses. Comma separated. Set GOOGLE_BACKUP_MODEL empty to switch off.
      backupModel: env.GOOGLE_BACKUP_MODEL ?? 'gemini-3.6-flash,gemini-3.5-flash-lite',
      hedgeMs: Number(env.GOOGLE_HEDGE_MS) || 1500,
      thinkingLevel: env.GOOGLE_THINKING_LEVEL ?? 'minimal',
      baseUrl: env.GOOGLE_BASE_URL || 'https://generativelanguage.googleapis.com'
    },
    anthropic: {
      apiKey: env.ANTHROPIC_API_KEY?.trim() || '',
      model: env.ANTHROPIC_MODEL || 'claude-haiku-5-5',
      fastFields: env.ANTHROPIC_FAST_MODE_FIELDS !== '0',
      baseUrl: env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com'
    },
    // Longest silence allowed once a model has started answering.
    stallMs: Number(env.STALL_TIMEOUT_MS) || 8000
  };
}
