import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { getProviderVariant, abbreviateModelName } from '@/lib/model-display'

export interface ModelBadgeProps {
  provider: string
  modelId: string
  modelName?: string
  className?: string
}

export function ModelBadge({ provider, modelId, modelName, className }: ModelBadgeProps) {
  const variant = getProviderVariant(provider)
  const shortName = modelName
    ? (modelName.length > 16 ? modelName.slice(0, 14) + '.' : modelName)
    : abbreviateModelName(modelId)

  return (
    <Badge
      variant={variant}
      size="sm"
      title={`${provider}/${modelId}`}
      aria-label={`Active model: ${provider}/${modelId}`}
      className={cn('uppercase tracking-tight whitespace-nowrap', className)}
    >
      {shortName}
    </Badge>
  )
}
