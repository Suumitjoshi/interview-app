import { keepAliveFetch } from '../http.js';
import { ProviderError } from './error.js';

export function anthropicProvider(cfg) {
  // The library is loaded only when there is a key and it is first needed, so it costs nothing otherwise.
  let loading = null;
  const getClient = () => (loading ??= import('@anthropic-ai/sdk').then(({ default: Anthropic }) =>
    // No SDK retries: the model chain is the retry.
    new Anthropic({ apiKey: cfg.apiKey, baseURL: cfg.baseUrl, fetch: keepAliveFetch, maxRetries: 0 })));

  return {
    id: 'claude',
    name: 'Claude Haiku',
    model: cfg.model,
    ready: Boolean(cfg.apiKey),
    async *stream({ system, user, maxTokens = 900, signal }) {
      if (!cfg.apiKey) throw new ProviderError('no key');
      const client = await getClient();
      const stream = client.messages.stream(
        {
          model: cfg.model,
          max_tokens: maxTokens,
          system,
          messages: [{ role: 'user', content: user }],
          // Thinking is off so the first words arrive as early as possible.
          ...(cfg.fastFields ? { thinking: { type: 'disabled' }, output_config: { effort: 'low' } } : {})
        },
        { signal }
      );
      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          yield event.delta.text;
        } else if (event.type === 'message_delta' && event.delta.stop_reason === 'refusal') {
          throw new ProviderError('declined');
        }
      }
    }
  };
}
