const PROVIDER_VARIANTS: Record<string, 'gold' | 'info' | 'muted' | 'outline'> = {
  anthropic: 'gold',
  google: 'info',
  openai: 'muted',
  openrouter: 'outline',
  groq: 'muted',
  cerebras: 'muted',
  mistral: 'info',
  xai: 'muted',
  deepseek: 'info',
  minimax: 'muted',
  'z-ai': 'info',
  qwen: 'info',
  'meta-llama': 'muted',
  ollama: 'outline',
}

export function getProviderVariant(provider: string): 'gold' | 'info' | 'muted' | 'outline' {
  return PROVIDER_VARIANTS[provider] ?? 'outline'
}

export function abbreviateModelName(modelId: string): string {
  let name = modelId
    .replace(/-\d{4}-\d{2}-\d{2}$/, '')
    .replace(/-\d{8}$/, '')
    .replace(/-latest$/, '')
    .replace(/-preview$/, '')

  name = name
    .split('-')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')

  if (name.length > 16) {
    name = name.slice(0, 14) + '.'
  }

  return name
}

export function inferProvider(modelId: string): string {
  // Handle 'openrouter/provider/model' format — extract the actual provider
  if (modelId.startsWith('openrouter/')) {
    const rest = modelId.slice('openrouter/'.length)
    const slash = rest.indexOf('/')
    return slash > 0 ? rest.slice(0, slash) : 'openrouter'
  }
  // Handle 'provider/model' format
  const slash = modelId.indexOf('/')
  if (slash > 0) {
    const provider = modelId.slice(0, slash)
    if (['google', 'openai', 'xai', 'deepseek', 'mistral', 'groq', 'cerebras', 'meta-llama', 'z-ai', 'qwen', 'ollama'].includes(provider)) {
      return provider
    }
  }
  // Legacy bare model IDs
  if (modelId.startsWith('claude')) return 'anthropic'
  if (modelId.startsWith('gpt-') || modelId.startsWith('o1') || modelId.startsWith('o3') || modelId.startsWith('o4')) return 'openai'
  if (modelId.startsWith('gemini')) return 'google'
  if (modelId.startsWith('deepseek')) return 'deepseek'
  if (modelId.startsWith('mistral') || modelId.startsWith('codestral') || modelId.startsWith('devstral')) return 'mistral'
  if (modelId.startsWith('grok')) return 'xai'
  if (modelId.startsWith('glm')) return 'z-ai'
  if (modelId.startsWith('qwen') || modelId.startsWith('qwq')) return 'qwen'
  if (modelId.startsWith('llama')) return 'meta-llama'
  return 'unknown'
}
